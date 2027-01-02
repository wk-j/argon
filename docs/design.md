# Argon design

Argon is a REST client that coding agents drive. The agent sends every request from the command line; Argon
records each request and response in SQLite; a person watches, searches and compares them in a browser. The record is
kept on a server that all of the person's machines share, or on one machine.

## Goals

- Every request sent through Argon is recorded, including ones that time out, fail or are blocked.
- The person can see what was sent, what came back and why the agent sent it, live.
- Secret values never reach the database, the browser or the agent's output.
- Requests and their checks can be kept as [Hurl](https://hurl.dev) files.

## Non-goals

- Composing or sending requests from the browser. There is no Send button.
- Asking a person to approve requests. Agents send without waiting, production included.
- Capturing traffic Argon did not send (it is not a proxy).
- Containing a hostile agent. See [Threat model](#threat-model).
- Sending requests from the server. They leave from the machine the agent works on.
- WebSocket and gRPC.

## Overview

One Go program is the CLI, the server and the page, a React app embedded in it.

```mermaid
flowchart LR
  A[Coding agent] -->|argon send, run, replay| C[Argon CLI]
  C -->|2. send| S[API]
  S -->|3. response| C
  C -->|1. begin, 4. finish, redacted| T[Tailscale Serve]
  B[Browser] --> T
  T -->|names the person| W[argon serve]
  W --> D[(SQLite)]
```

`argon connect URL` makes the CLI keep the history on a server. After `argon connect local` it writes to a database on
its own machine instead, and `argon serve` shows that one. The runner does not know the difference: both are a
`store.History`.

| Package | Role |
|---|---|
| `cmd/argon` | Commands, output for agents, connect, skill, update |
| `internal/config` | `argon.toml`, host rules, limits |
| `internal/hurl` | Reads, evaluates and writes the Hurl format; never touches the network |
| `internal/runner` | Sends entries and records them; the only code that sends |
| `internal/redact` | Removes secret values |
| `internal/store` | SQLite, and the `History` interface |
| `internal/remote` | The same history on a server |
| `internal/compare` | Diff of two exchanges, for the CLI and the browser |
| `internal/server` | API for the CLI and the browser, the page, and the CLI's downloads |
| `web` | React app |

## Life of a request

1. Read `argon.toml`, resolve `{{names}}`, and build the final request.
2. Record the exchange, redacted, before sending it. If that fails, for example because the server cannot be reached,
   nothing is sent. Argon already connects to the API meanwhile, but writes nothing to the connection.
3. If the host does not belong to the environment, mark it `blocked` and stop.
4. Send, and read the response.
5. Run captures and checks on the real response, redact it, and record the result. When a server does not take it after
   four tries, Argon tells the agent that the request was sent and which status came back, so it is not sent twice.
6. Print the redacted result.

States: `sending`, then `done`, `failed` (DNS, TLS, timeout) or `interrupted` (Argon stopped); or `blocked`. A request
whose Argon was killed is marked `interrupted` once the time it was allowed has passed, or at once when its process
was on the same machine as the database. A late result still counts.

`--location` follows redirects; without it a redirect is just a response, as in Hurl and curl. Argon follows them
itself: each hop is an exchange of its own, linked to the one before, and passes the host rule again.
Credentials are dropped when the origin changes.

### Speed

An agent waits for every `argon send`, so it should take little longer than the API itself. `make bench` measures whole
Argon processes for every type of request: with the history on this machine, on a server next to it, and on a server as
far away as one on a tailnet.

- On a tailnet nearly all of the time is the network: about 40 ms to connect to the Argon server, and 10 ms for each
  request to it. A send takes two, to begin and to finish; what it prints it knows already.
- Connecting to the API and recording the request happen at the same time. The time that the connection then waits
  counts neither as the API's nor for `--timeout`. One that waited for more than a second is made anew, since the API may
  have closed it.
- Records of 12 KB and more are packed with gzip, unless the server is on this machine. An older server answers that it
  cannot read them, and gets them again as they are.
- Bodies are searched for secrets by the token, without allocating, and only once.

## Hurl

One request is one Hurl entry everywhere. `argon send` builds an entry from its flags, `argon run` reads entries
from files, and each exchange stores its entry as Hurl text, which `replay` sends again and `export` prints. So
`--expect` and `--capture` use Hurl's own syntax.

Argon reads the format but does not run the `hurl` program, because each request, retry and redirect must be
recorded and checked against the host rule before it is sent.

- The comment above an entry is its reason, shown to the person like `--why`.
- The entries of a file share cookies, and a run stops at the first failure.
- **Supported:** every request and response section; JSON, XML, GraphQL, multiline, base64, hex and file
  bodies; captures with `redact`; all predicates; most filters; RFC 9535 JSONPath; the options `location`,
  `max-redirs`, `max-time`, `delay`, `retry`, `retry-interval`, `insecure`, `skip`, `variable`, `header`, `user`.
- **Not supported:** XPath, certificate and IP queries, date formats other than `%+`, and the remaining options.
  They are errors with a line number, raised before the first request of the run.
- An environment variable is available as `{{NAME}}` and always treated as a secret. In Hurl, pass it with
  `--secret NAME=...`.

## Command line

`argon help` is the reference. Points that matter to the design:

- `--why` and `--session` are required. They are what makes the history readable to a person.
- Output holds at most 8 KB of a body and says how to get the rest, so a large response does not fill the
  agent's context.
- Exit status: 0 every check passed (a 4xx or 5xx is still 0 unless a check rejects it), 1 a check failed,
  2 wrong usage or configuration, or the history could not be written, 3 no response, 4 blocked.
- `argon skill` has the commands and flags of `rex skill`. It installs a stub that sends the agent to
  `argon skill show`, so updating Argon updates what agents are told.

## Project configuration

`argon.toml` sits at the repository root and is committed. It never holds a secret value.

```toml
project = "shop-api"
redact = ["$.user.national_id"]

[env.dev]
hosts = ["localhost:8080", "dev.shop.example"]
vars = { base = "http://localhost:8080" }

[env.prod]
hosts = ["api.shop.example"]
vars = { base = "https://api.shop.example" }
```

- A request may go only to the hosts of its environment. `--env` is required when there are several, so
  production is never the default by accident.
- A host may appear in one environment only; Argon rejects the file otherwise.
- A host without a port means ports 80 and 443.

## Data

SQLite in WAL mode, `argon.db`, mode 0600, shared by all projects. The server keeps it in its `/data` volume; a machine
of its own keeps it in `argon` in the user's configuration directory (`~/Library/Application Support` on macOS).
`ARGON_HOME` moves it. The schema is in `internal/store/store.go`: `sessions`, `exchanges`, `checks`, and `bodies`,
which stores equal bodies once.

- A project is its name in `argon.toml`, so worktrees and machines share its history.
- A session belongs to a title in one directory on one machine, so two agents with the same idea for a name do not mix.

- Bodies are stored decompressed, up to 10 MB each. The real size and the cut stay visible.
- Exchanges older than 30 days are deleted, except in pinned sessions.
- `config.toml` in the same directory changes both: `max_body_mb` where requests are sent, `keep_days` where the
  history is.

## Secrets

An agent refers to a secret by name: `--bearer NAME` or `{{NAME}}`. The CLI replaces, with `[REDACTED:NAME]`, before
anything leaves the machine for the server:

1. The value of every environment variable the request used, and every value captured with `redact`, wherever it
   occurs in a URL, header, body, check or error. Raw, URL-encoded, JSON-escaped and Base64 forms are matched.
2. The values of `Authorization`, `Proxy-Authorization`, `Cookie`, `Set-Cookie` and `X-Api-Key`.
3. The JSON paths under `redact`, and fields named like `access_token`, `refresh_token`, `id_token`, `password`
   and `client_secret` at any depth. Form fields and query parameters also hide `token`, `api_key` and `secret`.

Values found by 2 and 3 are then hidden everywhere else in the same exchange. A body is redacted before it is cut,
so a secret on the edge is not left in half. A secret in any other field is not recognised unless it is listed
under `redact`.

`ta run` from [tantalum](https://github.com/wk-j/tantalum) supplies the environment variables. It redacts only what
a command prints, not files it writes, which is why Argon redacts for itself.

A request that held a secret typed as text keeps only the mark, so it cannot be replayed; Argon says so.

Captured values must outlive one command. They are kept for 24 hours in `captures.json`, mode 0600, on the machine that
captured them. They are never sent to the server.

## Web UI

A page is about one project and never mixes in another: its sessions, its search results, its counts. There are two
exceptions. `/` names every project, each on a card with no more than its totals; with a single project, `/` is that
project. `/live` shows the requests of all projects as they happen, because what goes wrong now does not wait for the
right page to be open.

- **Session**, in three views. A **project** has the same three, of all its sessions together.
  - **Story**: the session as one line. What is not answered as expected leaves the line and comes back when it is; what
    never came back runs down to the button that copies it for the agent. Requests that passed in between are one item,
    so thousands fit on a page. It answers what a person asks first: is anything still broken?
  - **Timeline**: every resource on one clock, so what broke together stands in one column. Time in which nothing was
    sent is left out. One button, or the arrow keys, goes from failure to failure, and the hand of the clock can be
    dragged through all of it. From an endpoint, it opens with the requests to that endpoint alone.
  - **Endpoints**: a method and a path with `{id}` for numbers, UUIDs and keys, how each did over time, and its requests,
    newest first, starting with those that failed. The path is worked out when it is asked for (`store.Route`), not
    stored. Search results are shown here.
- **Report** and **Blind spots**, of a project only: see [below](#report).
- **Turning point**: one question through all its tries, and the last try that worked next to the first that did not, or
  the other way round. It says in a sentence what changed: the request, the check, the server's version, or none of
  these, which leaves the server's code or data.
- **Request**: headers, bodies, checks, timing, and the request as Hurl.
- **Compare**: every try of the same request, and what changed between two of them.
- **Live**: each project that sent something in the last hour, as a line that runs to now. What passed is a bead on it. A
  request that waits climbs away from the line, faster at first, and beside it are how long it has waited, how long this
  endpoint usually takes (the median of the last 50 that passed) and when Argon gives up. What is not answered as expected
  hangs below the line until it is, also when it broke before the page was opened, and runs to the button that hands it to
  the agent. Questions not asked for an hour are left to the pages of their project. One that is answered within two
  seconds has no words of its own: they would only make the page restless. For the same reason what is said stands still,
  rows slide to their place, and the browser's compositor moves the past. Pause stops the page, not the requests. When
  the connection is lost the page stands still, since a request may have been answered unseen.

### Questions

That something is fixed can only be said when Argon knows which requests ask the same. `store/question.go` decides it
when it is asked for: the same endpoint and environment, and either the same reason, or the same request with the same
checks, or a replay. The URL alone would not do: `GET /me` is asked with a token and without one, and one passing says
nothing about the other. A question is open when its last try did not pass, in whichever session that was. When a try
passes only because its check was changed, the page says so instead of "Fixed".

### Report

The other pages show what happened; the report says what of it matters. It covers seven days and compares them with the
seven before. Argon has no AI, so each finding is a fixed rule over the requests (`store/report.go`), carries a link to
the requests that prove it, and claims no more than they show. The server returns the facts, the page words them.

- **Breaks again**: a question that broke, was fixed, and broke again. When the server called itself something else by
  then, in a header such as `X-Version`, the page names that version. When every fix took less than half a minute, nobody
  fixed anything, and the page says that it comes and goes.
- **Takes longer**: an endpoint whose answers became at least twice as slow, and by 300 ms or more, at one moment, and
  stayed so for three requests or more. The moment is the one that divides its times best, so one slow answer is none.
- **Broke together**: at least three resources that broke within a minute of each other. The page calls one reason
  probable, not certain.
- **Still open**: what is left when the findings above are told.
- **Nobody asked**: the number of gaps on the page of blind spots. It is about all of the history, so only the current
  week has it.
- **What held**: resources that never broke in these days, or passed five times or more since, and that need no work.

What needs work comes first, and its lines lead to the button that hands all of it to the agent.

**Blind spots** sorts every request by the status it expected: that it works, wrong input, not allowed, not there, or
conflict. A kind that nobody expected of a resource is a gap, but only where it makes sense: a resource that was only
read cannot have a conflict, one without an ID in its path cannot be missing, and "not allowed" needs a sign that the API
knows who asks. Each gap is a button that copies the task to try it.

### Components

The page is made with [Helium](https://github.com/wk-j/helium), a library of components that began as part of Argon. It
has the top bar, lists, buttons, menus, creatures, lines, surfaces, themes and fonts. Its
[gallery](https://wk-j.github.io/helium/) shows each one with its code, so look there first.

Argon uses Helium as it is packed in `web/vendor`, so a build needs nothing from elsewhere. To take a newer one, in
Helium and then here:

```sh
npm pack --pack-destination ../argon/web/vendor
cd ../argon/web && npm install ./vendor/wk-j-helium-0.1.0.tgz
```

`web/src` has four layers, and each imports only from those before it:

1. `lib/`: data, words and measures, without any markup.
2. `components/`: what only Argon needs, such as how a check or a hidden secret is shown. A component knows no page, and
   gets all it shows from its props.
3. `pages/`: one file for each page, and more where a part of it is large. A page never imports another page.
4. `shell/`: what stays while pages change: what is in the top bar, the sessions at the side, and the menus.

The styles of a component are in a file of the same name beside it. CSS layers have the same order (`base`, `components`,
`pages`, `shell`), and those of Helium come before them. So a page can place a component without a stronger selector.
What belongs to Helium has names that begin with `he-`, as do the variables for its surfaces: `--he-sheet`, `--he-opened`,
`--he-well`. The outcome is an attribute, `data-tone` (`pass`, `fail`, `quiet`, `blocked`, `running`), that sets
`--he-text`, `--he-bg` and `--he-line` for all that is in it, so no component lists the outcomes.

These are Argon's own:

| For | Components |
| --- | --- |
| Handing it to an agent | `CopyForAgent` |
| Naming a request | `Why`, `RequestLine`, `Safe`, `QuestionHead` |
| What became of it | `Verdict`, `Change`, `HowOpen`, `OpenLine` |
| What was sent and received | `ExchangeDetails`, `CheckSummary`, `Proof`, `HeaderList`, `BodyText`, `SafeCode`, `Differences` |
| The foot of a page with lines | `RailFoot` |
| An error | `Failure` |

A page with a drawing that fills the sheet, such as Story, has the class `bleed`.

### Style

The page has no boxes. It has three surfaces, each lighter than the one it lies on: the desk, a sheet, and what was
opened on the sheet. A chosen row has a bold name and the colour of the surface it opened, and runs into it, so session,
endpoint and requests read as one shape. The top bar is the top of the sheet, not a strip above it. On its left is where
one can go from every page: the projects, and Live, whose dot also says whether the page is connected. On its right is
what one can do: search, and choose a theme. Between them is the name of the open session. Below it are the views, and at
their right a menu for what is known of the session, pinning and deleting. How to install the CLI is on the page of the
projects.

Each resource of a project has a creature, so it is found in any list without reading. Its face shows how the resource
did: awake, upset when the answer was wrong, asleep when there was none, looking up while it is waited for, looking away
when Argon did not send the request. The status or the result always stands beside it in words. A project keeps its
creatures as long as it keeps its requests; the ninth resource and later ones come in other colours.

Every line and shape says something: how long a coil is, how many requests passed; how many beads are on a line, how
often it was tried; how tall a mark on the timeline is, how long the answer took. Each page has one large button, and the
lines lead to it.

The fonts are Bai Jamjuree Taper and M PLUS Code Taper. They come with Helium and are served by Argon itself. Their
figures have equal widths, since a running timer would shake without them.

The style is H in [ui/](ui/) with the sheet of J, the chosen rows of M, and less text: the page says each thing once,
and in lists only what is out of the ordinary. The rest is in the title of a row and on the page of a request. No link is
underlined until it is pointed at: one that stands alone is bold and has an arrow, and one in a sentence is bold in the
accent colour. Those of an opened request are the last line of its block, as in X. Checks are those of Y: what was looked
at and its value, without the syntax of Hurl, which is in the title of the row.

A page appears when everything it shows has been loaded. Until then the page before it stays, and dims if that takes
long; then one fades into the other, and what is the same in both stands still. Answers are kept, so going back is
immediate, and each is asked for again when the history changes. New requests appear in place, without a fade. The
address and the scroll position change together with the page.

There are six themes, each for light and dark: Argon, Paper, Slate, Moss, Plum and Contrast. Argon applies until another
is chosen. The button beside the search chooses one, and light, dark or what the system says. The choice stays in the
browser. The themes come with Helium. A theme changes only colours, and no layout. What passed, failed or got no response
keeps its colour in all of them. Text needs a contrast of 4.5:1 on every surface, and 7:1 in Contrast.

The page can pin and delete sessions; it changes nothing else. Bodies are always shown as text, never HTML, under a
strict content security policy. The server polls `PRAGMA data_version`, which also sees what other processes write,
and tells the page to reload.

The designs are in [ui/](ui/): `session-1` to `session-3` are Story, Timeline and Turning point, D is the endpoints view, A
the request page and C the compare page. B was the first session page, which listed every request in order and did not
hold up with thousands. A to C show an approval bar, which was dropped. `live-lines` is the live page; its line of the
time a request may take came from another design, and its button moved to the bottom, where Story has it. `report-1` and
`report-3` are the report and the blind spots; what is still open was added, so that a failure is told that fits no other
finding.

## Who may use a server

**On a tailnet** (`argon serve --tailnet URL`) Tailscale Serve is the only way in. It names the person behind each
request in `Tailscale-User-Login`, and `--users` limits which people may use Argon. Any other container or port that
reached the server could claim to be anyone, so none may.

**On one machine** `argon serve` listens on loopback only, and each run has a new 256-bit token, carried in the URL
fragment.

In both cases a foreign `Host`, `Origin` or `Sec-Fetch-Site` header is rejected. On a tailnet that matters more, since
the person's browser is trusted without a token and any site it visits could otherwise use that.

## Installing and updating

The image holds the CLI for macOS and Linux on both architectures. The server offers them under `/cli/`, and
`/install.sh` with its own address filled in; the installer ends with `argon connect` to that address. `argon update`
installs whatever version the server has, newer or older, because the two speak one API. The version ends in a hash of
the sources, so each changed deploy is an update.

Both check the SHA-256, start the new program once, and only then rename it into place, so a failed update leaves the
old one working.

## Threat model

Protects against mistakes: a request to a host of another environment, and secrets leaking into history,
transcripts or the browser.

Does **not** protect against:

- A wrong request to the right host. Nothing asks before a `DELETE` in production.
- A hostile agent. It runs as the same user, so it can call `curl`, edit `argon.toml`, read the captures file, or call
  the server's API as that person.
- Someone with access to the server's host, who can read its database. It holds API data, though not the secrets Argon
  recognised.

The skill tells agents to use Argon for all HTTP calls. Denying `curl` and `wget` in the agent's own permission
rules makes that firmer; Argon cannot enforce it.

## Decisions

| Decision | Alternative | Reason |
|---|---|---|
| Argon sends HTTP itself | Run the `hurl` program | Each request, retry and redirect is recorded and checked before it is sent |
| Hurl as the format | A format of our own | Readable in git, already has checks and captures, other tools can run it |
| No approval step | Approve writes to production | The person wants agents to work without waiting |
| CLI | MCP server | Any agent with a shell can use it, and it composes with `ta run` |
| A shared server that only records | A server that sends | Agents test APIs on their own machine's `localhost` |
| Refuse to send when the server is down | Record locally, send later | One order of events and one set of IDs; the user can choose `argon connect local` |
| SQLite outside the repository | Files in each project | Search, parallel writers, live reading; cannot be committed by accident |
| Go without cgo | Rust | One image builds the program for every platform |
| Connect to the Argon server for each command | A process in the background that keeps the connection | It saves 45 ms when requests follow each other at once, but only 17 ms after a pause of a second, as agents make |

# Argon

`argon` sends HTTP requests and records each one with its response. The user follows your work in a
browser, so say clearly what each request is for.

## Rules

1. Use `argon`, not `curl`, `wget` or a script, for every request to an API. A request sent another way is
   missing from the user's history.
2. Give each task one `--session` name and use it for all of its requests.
3. Write `--why` for the user: the question this request answers, such as "negative quantity must be
   rejected". Do not describe the request itself.
4. State what you expect with `--expect`. Without it a 500 still exits 0.
5. Never write a secret in a command. Use its name: `--bearer API_TOKEN` or `{{API_TOKEN}}`, with the value
   in the environment, for example through `ta run -s API_TOKEN -- argon send ...`.
6. Use the environment the user named. If there are several and they named none, ask; never guess production.
   Requests that change data are sent at once, with no confirmation.
7. If Argon blocks a host (exit 4), do not add it to `argon.toml` yourself. Ask the user.
8. Never run `argon serve` or `argon connect`, and never call the Argon server's API. Where the history is kept
   is the user's choice. If Argon says its server cannot be reached, nothing was sent: tell the user.

## Sending

```sh
argon send POST '{{base}}/orders' --env dev --session "order validation" \
  --why "negative quantity must be rejected" \
  --body '{"product_id": 7, "quantity": -1}' \
  --expect 422 --expect 'jsonpath "$.error.code" == "invalid_quantity"'
```

- `--expect` takes a status or a Hurl assert: `header "Location" exists`, `jsonpath "$.items" count == 3`,
  `duration < 500`, `body contains "ok"`.
- `--capture 'TOKEN: jsonpath "$.access_token" redact'` keeps a value for later requests in the same session as
  `{{TOKEN}}`. End it with `redact` when it is a credential. Captures last 24 hours.
- `--body @file.json` sends a file as it is. `{{NAME}}` works in text given on the command line only.

Exit status: 0 every check passed, 1 a check failed, 2 wrong usage, 3 no response, 4 blocked.

## Looking back

```sh
argon list --failed                # what went wrong in this project
argon show 142                     # one request and its response; add --body for a long body
argon replay 138 --why "is the quantity check fixed?"
argon diff 138 142                 # what changed
```

After a fix, `replay` the failed request, or send it with the same `--why`: the user then sees that it is fixed. Until
one passes, it is shown as still open.

## Hurl files

`argon run checks.hurl` runs a [Hurl](https://hurl.dev) file. The comment above each request is its reason.
`argon export --session "order validation" > checks.hurl` turns a session into one. When Argon says something is
valid Hurl but not supported, rewrite that line; do not switch to another tool without telling the user.

## Project setup

`argon.toml` at the repository root lists where requests may go. A host belongs to one environment.

```toml
project = "shop-api"
redact = ["$.user.national_id"]   # extra JSON fields to hide; tokens and passwords always are

[env.dev]
hosts = ["localhost:8080"]
vars = { base = "http://localhost:8080" }
```

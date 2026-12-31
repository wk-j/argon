# argon

A REST client that coding agents drive and you watch. Agents send every request from the command line; argon
records each request and response, and shows them live in your browser.

![A session in argon as one line: what broke leaves it and comes back when it is fixed, and what is still open runs down to the button that hands it to the agent](docs/ui/story.webp)

## Set up a machine

Where your agents work, on macOS or Linux, with the address of your server:

```sh
curl -fsSL https://argon.example.ts.net/install.sh | sh
argon skill setup     # teach your coding agents to use it
```

The history then goes to that server, so every machine shares one. Open the same address in a browser to watch it.
`argon update` gets the version the server has.

Without a server, `argon connect local` keeps the history on the machine itself, and `argon serve --open` shows it.

## Use

Put an `argon.toml` at the root of your repository. It says where requests may go:

```toml
project = "shop-api"

[env.dev]
hosts = ["localhost:8080"]
vars = { base = "http://localhost:8080" }
```

Then ask your agent to test the API. It runs commands like these:

```sh
argon send POST '{{base}}/orders' --session "order validation" \
  --why "negative quantity must be rejected" \
  --body '{"product_id": 7, "quantity": -1}' --expect 422

argon replay 138              # send it again after a fix
argon diff 138 142            # see what changed
argon run checks.hurl         # run a Hurl file
argon export --session "order validation" > checks.hurl
```

`argon help` lists every command.

## Good to know

- **Requests leave from the agent's machine,** so `localhost` means what the agent expects. Only the record of them
  goes to the server.
- **Secrets** are used by name and replaced on the agent's machine, before anything is sent to the server, stored or
  printed. They come from environment variables; [tantalum](https://github.com/wk-j/tantalum) supplies them without
  the agent seeing the values: `ta run -s API_TOKEN -- argon send ... --bearer API_TOKEN`.
- **Nothing asks for confirmation.** A request to production is sent at once. What limits it: a host belongs to
  one environment, and the agent must name the environment when there are several.
- **If the server cannot be reached, argon sends nothing,** because the request would not be recorded.
- **Hurl** files are read by argon itself. XPath, certificate queries and some options are not supported; argon
  says so, with the line, before it sends anything.
- Only requests sent through argon are recorded. Deny `curl` in your agent's permissions if that matters.

## Run the server

The server is a container beside a Tailscale container that is its own machine on the tailnet; the compose file is in
`~/Containers/argon` on the host. From this repository on that host: `make deploy` rebuilds and redeploys, `make login`
signs the tailnet machine in the first time, and `make help` lists the rest.

How it works and why: [docs/design.md](docs/design.md).

## License

[MIT](LICENSE)

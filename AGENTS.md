# Working on argon

## Always deploy

A change is finished when it runs on the server. Do this without asking:

1. `make test`. If it fails, stop: do not commit or deploy, and tell the user what failed.
2. Commit.
3. `make deploy`. It works only on the machine that hosts the server, which has `~/Containers/argon`. On any other
   machine, tell the user that the change is not deployed.
4. `make status` must end with `ok`. For a change to the web UI, also open the page and look at it.

Push to GitHub only when the user asks.

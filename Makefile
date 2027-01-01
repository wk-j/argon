COMPOSE_FILE := $(HOME)/Containers/argon/docker-compose.yml
COMPOSE := docker compose -f $(COMPOSE_FILE)
# The address is private, so it is only in the compose file.
URL = $(shell sed -n 's/^ *- --tailnet=//p' $(COMPOSE_FILE))
VERSION = $(shell sed -n 's/^ARG VERSION=//p' Dockerfile)
WEB := $(shell find web/src web/public web/vendor web/index.html web/*.json web/vite.config.ts -type f)

# Provenance records would only slow the export of an image that stays here.
export BUILDX_NO_DEFAULT_ATTESTATIONS := 1

.PHONY: help build web cli test bench clean image base deploy login status logs restart stop

help: ## Show this help
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  %-10s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

build: web ## Build Argon for this machine
	go build -o argon ./cmd/argon

web: web/dist/index.html ## Build the web UI, if it changed

web/dist/index.html: $(WEB) | web/node_modules
	cd web && npm run build

web/node_modules: web/package-lock.json
	cd web && npm ci
	touch web/node_modules

cli: web ## Build the CLI for every system, into dist/
	scripts/build-cli.sh $(VERSION) dist

test: web/node_modules ## Check and test everything
	cd web && npm run typecheck
	go vet ./...
	go test ./...

# make bench BASE=/path/to/an/older/argon compares with it.
bench: ## Measure argon send for every type of request (3 minutes)
	ARGON_BENCH_BASE=$(BASE) go test ./cmd/argon -run '^$$' -bench Send -benchtime 20x -timeout 30m

clean: ## Remove what the targets above built
	rm -rf argon dist
	find web/dist -mindepth 1 ! -name .gitkeep -delete

# The commands below run on the machine that hosts the server.

image: ## Build the server's image without deploying it
	$(COMPOSE) build argon

base: ## Pin the newest base images in the Dockerfile
	@for image in $$(sed -n 's/^FROM \([^@ ]*\)@.*/\1/p' Dockerfile); do \
		digest=$$(docker buildx imagetools inspect "$$image" --format '{{.Manifest.Digest}}') || exit 1; \
		sed -i.bak "s|^FROM $$image@[^ ]*|FROM $$image@$$digest|" Dockerfile && rm Dockerfile.bak || exit 1; \
	done
	@grep '^FROM' Dockerfile

# The old server answers until the new image is built. Untested: `make test deploy` tests first.
deploy: ## Rebuild and redeploy the server on the tailnet
	$(COMPOSE) up -d --build --wait --no-deps argon

login: ## Sign the tailnet machine in (first deploy only); open the link it prints
	$(COMPOSE) stop tailscale
	$(COMPOSE) run --rm --no-deps --entrypoint sh tailscale -c 'tailscaled --socket=/tmp/tailscaled.sock --statedir=/var/lib/tailscale --tun=userspace-networking >/dev/null 2>&1 & sleep 3; tailscale --socket=/tmp/tailscaled.sock up --accept-dns=false --hostname=argon'
	$(COMPOSE) up -d --no-deps tailscale

status: ## Show the containers and check the tailnet address
	@$(COMPOSE) ps
	@curl -sS -m 10 $(URL)/healthz

logs: ## Follow the server's log
	$(COMPOSE) logs -f --tail 100 argon

restart: ## Restart the server without rebuilding
	$(COMPOSE) restart argon

stop: ## Remove both containers; data and the tailnet login are kept
	$(COMPOSE) down

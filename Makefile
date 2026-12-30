COMPOSE := docker compose -f $(HOME)/Containers/argon/docker-compose.yml
URL := https://argon.example.ts.net

.PHONY: help build web test deploy login status logs restart stop

help: ## Show this help
	@awk -F ':.*## ' '/^[a-z-]+:.*## / { printf "  %-10s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

build: web ## Build argon for this machine
	go build -o argon ./cmd/argon

web: web/node_modules
	cd web && npm run build

web/node_modules: web/package-lock.json
	cd web && npm ci
	touch web/node_modules

test: ## Check and test everything
	cd web && npm run typecheck
	go vet ./...
	go test ./...

# The commands below run on the machine that hosts the server.

deploy: ## Rebuild and redeploy the server on the tailnet
	BUILDX_NO_DEFAULT_ATTESTATIONS=1 $(COMPOSE) up -d --build --wait --no-deps argon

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

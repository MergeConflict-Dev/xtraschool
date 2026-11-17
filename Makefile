.DEFAULT_GOAL := help
COMPOSE := docker compose -f infra/docker-compose.yml --env-file .env

.PHONY: help setup install env up down restart reset logs ps \
        db-shell seed dev-check storage-check api api-client \
        lint format typecheck test check clean

help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

# ----------------------------------------------------------------- setup
setup: env install ## Install everything, start the stack, wire up git hooks
	uv run pre-commit install
	$(MAKE) up
	$(MAKE) dev-check

env: ## Create .env from the example if it does not exist
	@test -f .env || (cp .env.example .env && echo "Created .env — review it before going further")

install: ## Install Python and Node dependencies
	uv sync
	pnpm install

# ----------------------------------------------------------------- local stack
up: env ## Start Postgres and wait until it is healthy
	$(COMPOSE) up -d --wait

down: ## Stop the stack, keep the data
	$(COMPOSE) down

restart: down up ## Stop and start again

reset: ## Destroy the stack AND its data, then start fresh
	$(COMPOSE) down -v
	$(MAKE) up

logs: ## Follow container logs
	$(COMPOSE) logs -f

ps: ## Show container status
	$(COMPOSE) ps

db-shell: ## Open psql against the development database
	$(COMPOSE) exec postgres psql -U $${POSTGRES_USER:-extraschool} -d $${POSTGRES_DB:-extraschool}

seed: ## Create the local admin from SEED_ADMIN_* in .env
	uv run python infra/scripts/seed.py

dev-check: ## Verify the local stack is actually usable
	@uv run python infra/scripts/dev_check.py

storage-check: ## Round-trip a file through the real bucket (SH-017)
	@uv run python infra/scripts/storage_check.py

api: ## Run the API with reload on http://127.0.0.1:8000
	# --reload is not only for convenience. On Windows uvicorn picks a
	# ProactorEventLoop unless it is in a subprocess mode, and psycopg cannot
	# run async on one -- every query would fail. --reload is a subprocess mode.
	uv run uvicorn extraschool_api.main:create_app --factory --reload --port 8000

api-client: ## Regenerate the TypeScript client from the API's OpenAPI schema
	pnpm run generate:api-client

# ----------------------------------------------------------------- quality
lint: ## Lint Python and TypeScript
	uv run ruff check .
	pnpm run lint

format: ## Format everything in place
	uv run ruff format .
	pnpm run format

typecheck: ## Type-check the TypeScript projects
	pnpm run typecheck

test: ## Run the Python test suite
	uv run pytest

test-web: ## Run the frontend test suite
	pnpm run test

check: ## Everything CI runs
	uv run ruff check .
	uv run ruff format --check .
	uv run pytest
	pnpm run lint
	pnpm run format:check
	pnpm run typecheck
	pnpm run test

clean: ## Remove build output and caches
	rm -rf node_modules .venv **/dist **/node_modules .ruff_cache .pytest_cache **/*.tsbuildinfo

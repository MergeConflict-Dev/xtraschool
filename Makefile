.DEFAULT_GOAL := help
.PHONY: help setup install lint format typecheck test check clean

help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-12s\033[0m %s\n", $$1, $$2}'

setup: install ## Install everything and wire up git hooks
	uv run pre-commit install

install: ## Install Python and Node dependencies
	uv sync
	pnpm install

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

check: lint typecheck test ## Everything CI runs
	uv run ruff format --check .
	pnpm run format:check

clean: ## Remove build output and caches
	rm -rf node_modules .venv **/dist **/node_modules .ruff_cache .pytest_cache **/*.tsbuildinfo

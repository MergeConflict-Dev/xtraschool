#!/usr/bin/env python3
"""Write the API's OpenAPI document to packages/api-client/openapi.json.

    uv run python infra/scripts/dump_openapi.py

Called by `pnpm run generate:api-client`, which then runs the TypeScript
generator over the file. Run on its own to see a contract change without
regenerating the client.

The schema is committed. OpenAPI is the contract (DEVELOPMENT.md 3.1), and a
committed document makes a contract change show up in the pull request diff
instead of only in generated code that reviewers skim.

No database is touched. `create_app` builds routes; it is `lifespan` that
opens the pool, and that only runs when a server starts. So this works with
Postgres down, which is what lets the CI drift check skip the service
container.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "apps" / "api" / "src"))

from extraschool_api.main import create_app  # noqa: E402
from extraschool_api.settings import Settings  # noqa: E402

OUTPUT = REPO_ROOT / "packages" / "api-client" / "openapi.json"

# Settings this app would read from .env, pinned instead.
#
# `_env_file=None` is the point of the exercise: the committed schema has to
# be a function of the code alone. API_PREFIX is a setting, and it prefixes
# every route, so a developer with API_PREFIX=/v2 in their .env would
# otherwise regenerate the whole client under a different path and the drift
# check would fail for everyone else. The two required fields are dummies --
# nothing here connects, signs or sends.
SCHEMA_SETTINGS = {
    "environment": "local",
    "secret_key": "openapi-dump-not-a-secret-and-never-used",
    "database_url": "postgresql://openapi:openapi@127.0.0.1:5432/openapi",
    "api_prefix": "/api",
}


HTTP_METHODS = frozenset({"get", "post", "put", "patch", "delete", "head", "options"})


def build_schema() -> dict[str, object]:
    settings = Settings(_env_file=None, **SCHEMA_SETTINGS)  # type: ignore[arg-type]
    return create_app(settings).openapi()


def refuse_duplicate_operation_ids(schema: dict[str, object]) -> None:
    """Stop before writing a client where one endpoint has eaten another.

    `main.operation_id` names an operation after its handler, which is what
    makes the generated methods readable. Two handlers with the same name in
    different routers collide, and the generator does not complain: it emits
    one method and silently drops the other, so a call that compiles reaches
    the wrong endpoint. FastAPI only warns, and a warning in a generation
    step nobody watches is a warning nobody reads.
    """
    seen: dict[str, str] = {}
    duplicates: list[str] = []
    paths: dict[str, dict[str, dict[str, object]]] = schema.get("paths", {})  # type: ignore[assignment]
    for path, operations in paths.items():
        for method, operation in operations.items():
            if method.lower() not in HTTP_METHODS:
                continue
            name = str(operation.get("operationId", ""))
            where = f"{method.upper()} {path}"
            if name in seen:
                duplicates.append(f"  {name}: {seen[name]} and {where}")
            else:
                seen[name] = where

    if duplicates:
        raise SystemExit(
            "Two endpoints share an operation id, so the generated client "
            "would silently lose one:\n"
            + "\n".join(duplicates)
            + "\nRename one of the route handlers."
        )


def main() -> int:
    schema = build_schema()
    refuse_duplicate_operation_ids(schema)

    # sort_keys because the diff is the deliverable: without it, a reordered
    # router or a renamed model shuffles unrelated blocks and the review
    # cannot see what actually changed in the contract.
    document = json.dumps(schema, indent=2, sort_keys=True) + "\n"

    previous = OUTPUT.read_text(encoding="utf-8") if OUTPUT.exists() else None
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    OUTPUT.write_text(document, encoding="utf-8", newline="\n")

    relative = OUTPUT.relative_to(REPO_ROOT).as_posix()
    if previous == document:
        print(f"{relative} is unchanged")
    else:
        print(f"{relative} written ({len(document):,} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

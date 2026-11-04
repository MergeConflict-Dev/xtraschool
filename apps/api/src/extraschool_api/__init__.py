"""ExtraSchool API.

The import side effect below is deliberate and has to happen here.

On Windows, asyncio defaults to ProactorEventLoop, and psycopg3 refuses to run
in async mode on it:

    psycopg.InterfaceError: Psycopg cannot use the 'ProactorEventLoop' to run
    in async mode.

Every database call then fails at connect, which surfaces as a readiness probe
reporting "database down" against a database that is plainly up. The policy
must be set before any event loop exists, so it cannot live in create_app or
in a lifespan — by then the loop is already running. Putting it in the
package's __init__ covers every entry point that imports us first: pytest,
Alembic, `make seed` and a bare `python -c`.

It does NOT cover uvicorn, which passes asyncio an explicit loop factory
instead of consulting the policy, and builds that loop before importing the
application. `make api` passes --reload, which puts uvicorn into a subprocess
mode where it picks a selector loop itself; create_app's lifespan refuses to
start on a Proactor loop, so the mistake is a startup error with instructions
rather than a 500 from every query.

This changes nothing in production. Cloud Run is Linux, the branch is skipped,
and SelectorEventLoop's Windows-only limits (no subprocesses, ~512 sockets)
never apply there.
"""

from __future__ import annotations

import asyncio
import sys

if sys.platform == "win32":  # pragma: no cover - the CI runners are Linux
    asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())

__all__: list[str] = []

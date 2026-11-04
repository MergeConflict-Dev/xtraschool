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
package's __init__ means every entry point gets it: uvicorn, pytest, Alembic
and a bare `python -c`.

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

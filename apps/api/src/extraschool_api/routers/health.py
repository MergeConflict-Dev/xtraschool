"""Liveness and readiness. Two endpoints, two different questions.

`/health` asks "is this process running?" — no dependencies, no database. If
it needed Postgres, a database blip would make Cloud Run kill and restart
every healthy container at once, turning a recoverable fault into an outage.

`/ready` asks "can this instance serve traffic?" and does touch the database.
It is what a deploy smoke-tests before shifting traffic.

Neither is logged, by the access-log filter in middleware.py — they run every
few seconds and would otherwise be most of the log volume, which is billed.
"""

from __future__ import annotations

from typing import Literal

import structlog
from fastapi import APIRouter, Request, Response, status
from pydantic import BaseModel
from sqlalchemy import text

from extraschool_api.api.envelope import Envelope, envelope
from extraschool_api.db import SessionDep, SettingsDep

router = APIRouter(tags=["health"])
log = structlog.get_logger()


class Health(BaseModel):
    status: Literal["ok"]
    environment: str


class Readiness(BaseModel):
    status: Literal["ready", "degraded"]
    database: Literal["up", "down"]


@router.get("/health", summary="Liveness", response_model=Envelope[Health])
async def health(request: Request, settings: SettingsDep) -> Envelope[Health]:
    return envelope(
        Health(status="ok", environment=settings.environment),
        getattr(request.state, "request_id", None),
    )


@router.get("/ready", summary="Readiness", response_model=Envelope[Readiness])
async def ready(request: Request, response: Response, session: SessionDep) -> Envelope[Readiness]:
    try:
        await session.execute(text("SELECT 1"))
        database: Literal["up", "down"] = "up"
    except Exception:
        # Deliberately broad: any failure to reach the database means this
        # instance cannot serve, whatever the driver chose to raise. But it
        # is logged with the traceback -- a readiness probe that reports
        # "down" without saying why is a probe you cannot debug, and this
        # runs during a deploy when nobody is watching a terminal.
        log.exception("readiness_database_check_failed")
        database = "down"
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE

    return envelope(
        Readiness(status="ready" if database == "up" else "degraded", database=database),
        getattr(request.state, "request_id", None),
    )

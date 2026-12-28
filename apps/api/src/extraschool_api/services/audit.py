"""Writing and reading the audit log (SH-015, PT-036).

Two scopes share the one table. A contest's lines carry its id; the
platform's -- users, roles, examiners' devices, the word bank -- carry none,
and `evaluation_id=None` is how the readers below ask for them.

`note()` adds a line to the session, to be committed with the change it
describes -- never in a transaction of its own, so a change cannot happen
without its line or a line be written for a change that rolled back.

Who did it comes from the session, not from every caller: `require()` puts
the signed-in person on `session.info` when it lets a request through, and
a task with no person behind it is written as "System". So a service that
changes something says what it did, and nothing else.
"""

from __future__ import annotations

import csv
import io
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import Select, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.audit import AuditLine
from extraschool_api.models.intake import Entry
from extraschool_api.models.student import Student

ACTOR_KEY = "audit_actor"
REQUEST_KEY = "audit_request_id"

SYSTEM = "System"

#: Every action written inside a contest, with the words the contest's audit
#: screen filters by. Kept here so the screen offers exactly what can appear,
#: in a sensible order.
CONTEST_ACTIONS: dict[str, str] = {
    "contest.created": "Contest created",
    "contest.edited": "Contest edited",
    "contest.finalised": "Contest finalised",
    "contest.archived": "Contest archived",
    "contest.reopened": "Contest reopened",
    "contest.deleted": "Contest deleted",
    "master.uploaded": "Student master uploaded",
    "students.removed": "Students removed from the master",
    "folder.added": "Folder added",
    "folder.renamed": "Folder renamed",
    "folder.removed": "Folder removed",
    "paper.added": "Paper added",
    "paper.changed": "Paper changed",
    "paper.removed": "Paper removed",
    "paper.standard_loaded": "Standard papers loaded",
    "labels.printed": "QR labels printed",
    "bundle.uploaded": "Scanned bundle uploaded",
    "file.uploaded": "Student's file uploaded",
    "sheets.uploaded": "Student's sheets uploaded",
    "sheets.assigned_against_label": "Sheets assigned against the label",
    "submission.removed": "Submission removed",
    "submission.kept": "Duplicate resolved",
    "page.assigned": "Page assigned",
    "file.assigned": "Unmatched file assigned",
    "page.removed": "Page removed",
    "run.started": "Marking started",
    "run.stopped": "Marking stopped",
    "marks.removed": "Marks removed",
    "marks.revaluated": "Marks re-evaluated strictly",
    "check_rule.changed": "Human check rule changed",
    "mark.accepted": "Mark accepted",
    "mark.changed": "Mark changed",
    "mark.flagged": "Mark flagged",
    "marks.accepted_in_bulk": "Marks accepted in bulk",
    "marks.confirmed_in_bulk": "Remaining marks confirmed",
    "export.students": "Students downloaded",
    "export.results": "Results downloaded",
    "export.result": "A student's result downloaded",
    "export.report": "Merged report downloaded",
    "spellbee.scopes_changed": "Spell Bee scopes changed",
}

#: Actions outside any contest: who may use the platform, and the Spell Bee
#: word bank. Written with `evaluation_id=None` and read by the platform's
#: own audit screen, never a contest's.
PLATFORM_ACTIONS: dict[str, str] = {
    "user.created": "User added",
    "user.edited": "User edited",
    "user.disabled": "User disabled",
    "user.enabled": "User enabled",
    "user.removed": "User removed",
    "roles.changed": "Roles changed",
    "examiner.signed_up": "Examiner signed up",
    "device.revoked": "Examiner's device revoked",
    "word.added": "Word added",
    "word.edited": "Word edited",
    "word.withdrawn": "Word withdrawn",
    "words.imported": "Words imported",
}

ACTIONS: dict[str, str] = {**CONTEST_ACTIONS, **PLATFORM_ACTIONS}


def bind(db: AsyncSession, *, user_id: uuid.UUID, name: str, request_id: str | None) -> None:
    """Who the lines this request writes are by. Called by `require()`."""
    db.info[ACTOR_KEY] = (user_id, name)
    db.info[REQUEST_KEY] = request_id


def note(
    db: AsyncSession,
    action: str,
    *,
    evaluation_id: uuid.UUID | None,
    target: str | None = None,
    **detail: Any,
) -> None:
    """One line, added to the session; the caller's commit writes it."""
    assert action in ACTIONS, f"unknown audit action {action!r}"
    actor = db.info.get(ACTOR_KEY)
    db.add(
        AuditLine(
            actor_id=actor[0] if actor else None,
            actor_name=(actor[1] if actor else SYSTEM)[:200],
            evaluation_id=evaluation_id,
            action=action,
            target=target[:300] if target else None,
            detail={key: _plain(value) for key, value in detail.items() if value is not None},
            request_id=db.info.get(REQUEST_KEY),
        )
    )


async def student_of(db: AsyncSession, entry_id: uuid.UUID) -> str | None:
    """ "NILA S (ADW1002)", the person a submission belongs to, for `target`."""
    row = (
        await db.execute(
            select(Student.name, Student.reg_no)
            .join(Entry, Entry.student_id == Student.id)
            .where(Entry.id == entry_id)
        )
    ).first()
    return f"{row[0]} ({row[1]})" if row else None


def _plain(value: Any) -> Any:
    """JSON-safe: ids and decimals as text, sets as sorted lists."""
    if isinstance(value, dict):
        return {str(k): _plain(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [_plain(v) for v in value]
    if isinstance(value, set | frozenset):
        return sorted(_plain(v) for v in value)
    if isinstance(value, bool | int | float | str) or value is None:
        return value
    return str(value)


# ------------------------------------------------------------------ reading

DEFAULT_PAGE_SIZE = 50
MAX_PAGE_SIZE = 200
#: One CSV, one sitting; a season of one contest is far below this.
CSV_LIMIT = 50_000


@dataclass(frozen=True)
class AuditFilter:
    actor_id: uuid.UUID | None = None
    action: str | None = None
    since: date | None = None
    until: date | None = None
    q: str = ""


def _like(q: str) -> str:
    escaped = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return f"%{escaped}%"


def _scope(evaluation_id: uuid.UUID | None) -> Any:
    """One contest's lines, or with None the platform's: those of no contest."""
    if evaluation_id is None:
        return AuditLine.evaluation_id.is_(None)
    return AuditLine.evaluation_id == evaluation_id


def _lines(evaluation_id: uuid.UUID | None, chosen: AuditFilter) -> Select[tuple[AuditLine]]:
    stmt = select(AuditLine).where(_scope(evaluation_id))
    if chosen.actor_id is not None:
        stmt = stmt.where(AuditLine.actor_id == chosen.actor_id)
    if chosen.action:
        # "mark" finds every mark action; "mark.changed" just the one.
        stmt = stmt.where(
            or_(AuditLine.action == chosen.action, AuditLine.action.like(f"{chosen.action}.%"))
        )
    if chosen.since is not None:
        stmt = stmt.where(AuditLine.at >= datetime.combine(chosen.since, datetime.min.time()))
    if chosen.until is not None:
        end = datetime.combine(chosen.until + timedelta(days=1), datetime.min.time())
        stmt = stmt.where(AuditLine.at < end)
    if chosen.q.strip():
        pattern = _like(chosen.q.strip())
        stmt = stmt.where(
            or_(
                AuditLine.target.ilike(pattern, escape="\\"),
                AuditLine.actor_name.ilike(pattern, escape="\\"),
            )
        )
    return stmt


async def lines(
    db: AsyncSession,
    evaluation_id: uuid.UUID | None,
    chosen: AuditFilter,
    *,
    page: int = 1,
    page_size: int = DEFAULT_PAGE_SIZE,
) -> tuple[list[AuditLine], int]:
    """Newest first."""
    stmt = _lines(evaluation_id, chosen)
    total = int((await db.execute(select(func.count()).select_from(stmt.subquery()))).scalar_one())
    rows = await db.execute(
        stmt.order_by(AuditLine.at.desc(), AuditLine.id.desc())
        .offset((page - 1) * page_size)
        .limit(page_size)
    )
    return list(rows.scalars()), total


async def actors(db: AsyncSession, evaluation_id: uuid.UUID | None) -> list[tuple[uuid.UUID, str]]:
    """Everyone with a line in this contest (or the platform), for "who"."""
    rows = await db.execute(
        select(AuditLine.actor_id, func.max(AuditLine.actor_name))
        .where(_scope(evaluation_id), AuditLine.actor_id.is_not(None))
        .group_by(AuditLine.actor_id)
        .order_by(func.max(AuditLine.actor_name))
    )
    return [(actor_id, name) for actor_id, name in rows.all() if actor_id is not None]


def describe(line: AuditLine) -> str:
    return ACTIONS.get(line.action, line.action)


def _cell(value: object) -> str:
    """A CSV cell a spreadsheet will not run as a formula."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


async def lines_csv(
    db: AsyncSession, evaluation_id: uuid.UUID | None, chosen: AuditFilter
) -> bytes:
    rows = await db.execute(
        _lines(evaluation_id, chosen)
        .order_by(AuditLine.at.desc(), AuditLine.id.desc())
        .limit(CSV_LIMIT)
    )
    out = io.StringIO()
    writer = csv.writer(out)
    writer.writerow(["When (UTC)", "Who", "What", "Action", "About", "Details", "Request"])
    for line in rows.scalars():
        writer.writerow(
            [
                _cell(line.at.strftime("%Y-%m-%d %H:%M:%S")),
                _cell(line.actor_name),
                _cell(describe(line)),
                _cell(line.action),
                _cell(line.target),
                _cell("; ".join(f"{k}: {v}" for k, v in line.detail.items())),
                _cell(line.request_id),
            ]
        )
    # A BOM, so Excel opens the names in Tamil or Hindi as written.
    return ("﻿" + out.getvalue()).encode("utf-8")


__all__ = [
    "ACTIONS",
    "CONTEST_ACTIONS",
    "PLATFORM_ACTIONS",
    "AuditFilter",
    "actors",
    "bind",
    "describe",
    "lines",
    "lines_csv",
    "note",
    "student_of",
]

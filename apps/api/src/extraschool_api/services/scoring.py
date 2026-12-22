"""Marking one submission (PT-019, the unit PT-022's runs are made of).

Three steps, so a run can overlap the slow one:

* `prepare` -- finds the paper the student's class sits, and reads the
  sheet's pages and the paper's criteria. Database and storage.
* asking the scorer -- `scorer.score(...)`, in a thread. Seconds per sheet
  with a real model, and nothing to do with the database, so a run asks
  for several sheets at once.
* `record` -- checks the reply and records the marks against the paper's
  current version. Database.

`score_entry` does all three for one submission, for "Evaluate now".

It is safe to call twice: a submission already marked on that version comes
back as it is, so a re-run or a retried task never marks a sheet twice --
the unique key on (entry, version) is the backstop if two calls race.

Marks are kept to three places, rounded half up, in Decimal (the same rule as
extraschool_core), so a total in the results, the export and the PDF agree.

A scorer may add a ``_meta`` object to its reply -- the model's exact
version, the tokens it used, what the sheet cost. It is kept with the raw
reply and taken off before the reply is checked.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from typing import Any

import structlog
from sqlalchemy import delete, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.intake import Entry, Sheet
from extraschool_api.models.rubric import AiResult, RubricVersion
from extraschool_api.models.student import Student
from extraschool_api.services import rubrics
from extraschool_api.services.scorer import (
    CriterionAsk,
    PageImage,
    ScoreContext,
    ScorerProvider,
    check_reply,
)
from extraschool_api.services.storage import ObjectStore
from extraschool_core.handwriting import round3, total

log = structlog.get_logger(__name__)


class CannotScore(Exception):
    """Something a person has to put right first, said in their words."""


@dataclass
class Scored:
    result: AiResult
    #: False when the submission was already marked on this version.
    new: bool
    #: What marking it cost, when the scorer could say; None means "use the
    #: estimate". Always None when nothing new was marked.
    cost: Decimal | None = None


@dataclass
class Prepared:
    entry_id: uuid.UUID
    evaluation_id: uuid.UUID
    version: RubricVersion
    pages: list[PageImage]
    criteria: list[CriterionAsk]
    context: ScoreContext


async def prepare(
    db: AsyncSession, store: ObjectStore, entry_id: uuid.UUID, *, strict: bool = False
) -> Prepared | Scored:
    """What the scorer needs, or the marks already there on this version.

    `strict` is a re-evaluation: the sheet is asked about again even though
    it has marks, under the strict instructions. The old marks stay until
    `record(..., replace=True)` puts the new ones in their place.
    """
    entry = await db.get(Entry, entry_id)
    if entry is None:
        raise CannotScore("That submission no longer exists.")
    student = await db.get(Student, entry.student_id)
    evaluation = await db.get(Evaluation, entry.evaluation_id)
    assert student is not None and evaluation is not None

    found = await rubrics.for_class(db, evaluation.id, student.grade)
    if found is None:
        raise CannotScore(f"No paper is set for {student.class_label}. Add it to a paper in Setup.")
    rubric, version = found

    if not strict:
        existing = await _existing(db, entry.id, version.id)
        if existing is not None:
            return Scored(existing, new=False)

    sheets = (
        await db.scalars(
            select(Sheet).where(Sheet.entry_id == entry.id).order_by(Sheet.page_number)
        )
    ).all()
    if not sheets:
        raise CannotScore(f"{student.name}'s submission has no pages.")
    data = await asyncio.gather(*(run_in_threadpool(store.read, s.image_key) for s in sheets))
    return Prepared(
        entry_id=entry.id,
        evaluation_id=evaluation.id,
        version=version,
        pages=[PageImage(d, "image/jpeg") for d in data],
        criteria=[
            CriterionAsk(c["key"], c["name"], int(c["max"]), c.get("guide", ""))
            for c in version.criteria
        ],
        context=ScoreContext(
            module=evaluation.module,
            paper=rubric.name,
            class_label=student.class_label,
            theme=evaluation.theme,
            strict=strict,
        ),
    )


async def ask(scorer: ScorerProvider, prepared: Prepared) -> dict[str, Any]:
    """The scorer's raw reply, asked in a thread: it is slow and not async."""
    return await run_in_threadpool(
        scorer.score, prepared.pages, prepared.criteria, prepared.context
    )


async def record(
    db: AsyncSession,
    scorer: ScorerProvider,
    prepared: Prepared,
    raw: dict[str, Any],
    *,
    replace: bool = False,
) -> Scored:
    """Checks the reply and keeps the marks. Raises ScorerReplyInvalid.

    `replace` is a re-evaluation: the submission's earlier marks, on any
    version, go in the same transaction the new ones arrive in -- so a reply
    that cannot be used leaves the old marks as they were.
    """
    reply_only = {k: v for k, v in raw.items() if k != "_meta"}
    meta = raw.get("_meta") if isinstance(raw.get("_meta"), dict) else {}
    reply = check_reply(reply_only, prepared.criteria)
    if replace:
        await db.execute(delete(AiResult).where(AiResult.entry_id == prepared.entry_id))

    marks = {
        m.key: {"mark": str(round3(Decimal(str(m.mark)))), "reason": m.reason} for m in reply.marks
    }
    result = AiResult(
        evaluation_id=prepared.evaluation_id,
        entry_id=prepared.entry_id,
        rubric_version_id=prepared.version.id,
        provider=scorer.name,
        model=scorer.model,
        marks=marks,
        total=total([Decimal(m["mark"]) for m in marks.values()]),
        flags=list(dict.fromkeys(reply.flags)),
        note=reply.note or None,
        raw_reply=raw,
    )
    try:
        async with db.begin_nested():
            db.add(result)
    except IntegrityError:
        # Another call marked it between our check and our insert.
        raced = await _existing(db, prepared.entry_id, prepared.version.id)
        assert raced is not None
        return Scored(raced, new=False)
    log.info(
        "entry_scored",
        entry_id=str(prepared.entry_id),
        rubric_version=prepared.version.version,
        provider=scorer.name,
        total=str(result.total),
    )
    return Scored(result, new=True, cost=_cost(meta))


def _cost(meta: dict[str, Any]) -> Decimal | None:
    value = meta.get("cost_usd")
    if value is None:
        return None
    try:
        return Decimal(str(value))
    except InvalidOperation:
        return None


async def score_entry(
    db: AsyncSession,
    store: ObjectStore,
    scorer: ScorerProvider,
    entry_id: uuid.UUID,
    *,
    strict: bool = False,
) -> Scored:
    prepared = await prepare(db, store, entry_id, strict=strict)
    if isinstance(prepared, Scored):
        return prepared
    raw = await ask(scorer, prepared)
    return await record(db, scorer, prepared, raw, replace=strict)


async def _existing(
    db: AsyncSession, entry_id: uuid.UUID, version_id: uuid.UUID
) -> AiResult | None:
    return await db.scalar(
        select(AiResult).where(
            AiResult.entry_id == entry_id, AiResult.rubric_version_id == version_id
        )
    )

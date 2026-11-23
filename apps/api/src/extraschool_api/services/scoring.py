"""Marking one submission (PT-019, the unit PT-022's runs are made of).

`score_entry` finds the paper the student's class sits, reads the sheet's
pages, asks the scorer, checks the reply, and records the marks against the
paper's current version. It is safe to call twice: a submission already
marked on that version comes back as it is, so a re-run or a retried task
never marks a sheet twice -- the unique key on (entry, version) is the
backstop if two calls race.

Marks are kept to three places, rounded half up, in Decimal (the same rule as
extraschool_core), so a total in the results, the export and the PDF agree.
"""

from __future__ import annotations

import asyncio
import uuid
from dataclasses import dataclass
from decimal import Decimal

import structlog
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.concurrency import run_in_threadpool

from extraschool_api.models.evaluation import Evaluation
from extraschool_api.models.intake import Entry, Sheet
from extraschool_api.models.rubric import AiResult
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


async def score_entry(
    db: AsyncSession,
    store: ObjectStore,
    scorer: ScorerProvider,
    entry_id: uuid.UUID,
) -> Scored:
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
    pages = [PageImage(d, "image/jpeg") for d in data]

    criteria = [
        CriterionAsk(c["key"], c["name"], int(c["max"]), c.get("guide", ""))
        for c in version.criteria
    ]
    context = ScoreContext(
        module=evaluation.module,
        paper=rubric.name,
        class_label=student.class_label,
        theme=evaluation.theme,
    )
    raw = await run_in_threadpool(scorer.score, pages, criteria, context)
    reply = check_reply(raw, criteria)

    marks = {
        m.key: {"mark": str(round3(Decimal(str(m.mark)))), "reason": m.reason} for m in reply.marks
    }
    result = AiResult(
        evaluation_id=evaluation.id,
        entry_id=entry.id,
        rubric_version_id=version.id,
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
        raced = await _existing(db, entry.id, version.id)
        assert raced is not None
        return Scored(raced, new=False)
    log.info(
        "entry_scored",
        entry_id=str(entry.id),
        rubric_version=version.version,
        provider=scorer.name,
        total=str(result.total),
    )
    return Scored(result, new=True)


async def _existing(
    db: AsyncSession, entry_id: uuid.UUID, version_id: uuid.UUID
) -> AiResult | None:
    return await db.scalar(
        select(AiResult).where(
            AiResult.entry_id == entry_id, AiResult.rubric_version_id == version_id
        )
    )

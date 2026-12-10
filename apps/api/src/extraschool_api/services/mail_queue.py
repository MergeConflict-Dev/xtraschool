"""Sending email through the queue (SH-024).

Nothing in a request handler sends mail. A request enqueues a `send_email`
task and returns; Cloud Tasks delivers it, with retries and exponential
backoff that are queue configuration rather than code (ADR 0007). That
matters more than it sounds: SMTP to a consumer mail host is slow and
occasionally rate-limited, and an examiner waiting on a sign-in form while
the API waits on a mail server is the whole reason this is not done inline.

**The payload carries the template name and its context, not the rendered
message.** Smaller, and a wording fix applies to mail already queued. It
does mean a sign-in code sits briefly in a Cloud Tasks payload -- Google
holds it encrypted and deletes it when the task completes, and the same code
is about to be in a mailbox, which is the weaker link by far. Worth knowing
rather than worth avoiding.

Two checks run before anything is sent, in this order:

1. **Suppression.** A hard bounce that is retried forever is how a sending
   domain's reputation gets burned, and the first anyone notices is that
   nobody's OTP arrives.
2. **Rate limit.** One message a minute to any one address
   (DEVELOPMENT.md 3.8). A backstop beneath each feature's own throttle,
   because the feature-level one lives next to the thing it protects and
   this one protects the sending domain.

Both are recorded as `skipped` rather than failing the task. A refusal is
the system working, and a 500 would have Cloud Tasks retry it five times to
reach the same conclusion.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import structlog
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.models.email import EmailLog, EmailStatus, EmailSuppression
from extraschool_api.services import mail_templates
from extraschool_api.services.mail import Email, get_mailer
from extraschool_api.services.tasks import TaskQueue, task
from extraschool_api.settings import Settings

log = structlog.get_logger()

TASK_NAME = "send_email"


def normalise(address: str) -> str:
    return address.strip().lower()


async def is_suppressed(session: AsyncSession, address: str) -> bool:
    found = await session.execute(
        select(EmailSuppression.id).where(EmailSuppression.address == normalise(address))
    )
    return found.scalar_one_or_none() is not None


async def suppress(session: AsyncSession, address: str, reason: str) -> None:
    """Adds an address to the list. Idempotent, so a repeated bounce
    notification is not an error."""
    if await is_suppressed(session, address):
        return
    session.add(EmailSuppression(address=normalise(address), reason=reason[:200]))
    await session.commit()


async def unsuppress(session: AsyncSession, address: str) -> None:
    """Takes an address off the list.

    Needed because the common reason an address bounces is that somebody
    typed it wrongly once, and the fix is a person saying so.
    """
    row = (
        await session.execute(
            select(EmailSuppression).where(EmailSuppression.address == normalise(address))
        )
    ).scalar_one_or_none()
    if row is None:
        return
    await session.delete(row)
    await session.commit()


async def sent_too_recently(session: AsyncSession, address: str, settings: Settings) -> bool:
    window = settings.email_rate_per_address_seconds
    if window <= 0:
        return False

    since = datetime.now(UTC) - timedelta(seconds=window)
    count = await session.execute(
        select(func.count())
        .select_from(EmailLog)
        .where(
            EmailLog.address == normalise(address),
            EmailLog.created_at >= since,
            # Only sends that happened or are in flight. A refusal must not
            # start the clock, or one throttled request would throttle the
            # next minute as well.
            EmailLog.status.in_([EmailStatus.QUEUED.value, EmailStatus.SENT.value]),
        )
    )
    return (count.scalar_one() or 0) > 0


async def _record(
    session: AsyncSession,
    address: str,
    template: str,
    status: EmailStatus,
    *,
    detail: str | None = None,
) -> EmailLog:
    row = EmailLog(
        address=normalise(address),
        template=template,
        status=status.value,
        sent_at=datetime.now(UTC) if status == EmailStatus.SENT else None,
        # Never the body. An OTP and a reset link are the two things that
        # must not sit in a table anyone can read long after they expired.
        detail=(detail or "")[:1000] or None,
    )
    session.add(row)
    await session.commit()
    return row


async def _settle(
    session: AsyncSession,
    log_id: str | None,
    address: str,
    template: str,
    status: EmailStatus,
    *,
    detail: str | None = None,
) -> None:
    """Moves an existing row to its final state, or writes one if there is none.

    One row per message, not one per state change. Two rows would both be
    counted by the rate limit -- the queued one and the sent one -- so a
    single message would look like two, and "did it go?" would have two
    answers that disagree about when.

    `log_id` is absent when something enqueued the task directly rather than
    through `queue_email`, which is legitimate; it gets a row of its own.
    """
    if log_id:
        result = await session.execute(
            update(EmailLog)
            .where(EmailLog.id == uuid.UUID(log_id))
            .values(
                status=status.value,
                sent_at=datetime.now(UTC) if status == EmailStatus.SENT else None,
                detail=(detail or "")[:1000] or None,
            )
        )
        await session.commit()
        if result.rowcount:
            return

    await _record(session, address, template, status, detail=detail)


async def queue_email(
    session: AsyncSession,
    queue: TaskQueue,
    *,
    to: str,
    template: str,
    context: dict[str, Any],
    key: str | None = None,
) -> bool:
    """Schedules a message. Returns False when it was refused.

    The checks run here, at enqueue time, as well as in the handler. Here so
    a throttled send never becomes a queued task at all, and there because
    this check and the delivery are seconds to minutes apart and the answer
    can change in between.
    """
    address = normalise(to)

    if await is_suppressed(session, address):
        await _record(session, address, template, EmailStatus.SKIPPED, detail="suppressed")
        log.info("email_suppressed", template=template)
        return False

    if await sent_too_recently(session, address, _settings_of(queue)):
        await _record(session, address, template, EmailStatus.SKIPPED, detail="rate limited")
        log.info("email_rate_limited", template=template)
        return False

    row = await _record(session, address, template, EmailStatus.QUEUED)
    await queue.enqueue(
        TASK_NAME,
        {"to": address, "template": template, "context": context, "log_id": str(row.id)},
        # One send per log row. A retry of the same delivery reuses the
        # claim; two separate requests get two rows and two keys, which is
        # what the rate limit is for rather than the idempotency key.
        key=key or f"{TASK_NAME}:{row.id}",
    )
    return True


def _settings_of(queue: TaskQueue) -> Settings:
    """The settings the queue was built with.

    A small accommodation for the inline case: `queue_email` needs the rate
    limit window before it has a handler's settings, and threading settings
    through every caller for one integer is worse than asking the queue it
    was already given.
    """
    found = getattr(queue, "settings", None)
    if found is None:  # pragma: no cover - CloudTasksQueue keeps _settings
        found = getattr(queue, "_settings", None)
    if found is None:
        raise RuntimeError("queue does not carry settings")
    return found


@task(TASK_NAME)
async def send_email(session: AsyncSession, payload: dict[str, Any], settings: Settings) -> None:
    """Renders and delivers one message.

    Raises on a delivery failure so the endpoint answers 500 and Cloud Tasks
    retries with backoff. A handler that swallowed it would be an email that
    silently never arrives, which for a sign-in code is indistinguishable
    from the account not working.
    """
    address = normalise(str(payload.get("to", "")))
    template = str(payload.get("template", ""))
    context = payload.get("context") or {}
    raw_log_id = payload.get("log_id")
    log_id = str(raw_log_id) if raw_log_id else None

    if not address or not template:
        # Nothing to retry: a malformed payload will still be malformed in
        # ten minutes. Recorded and dropped rather than raised.
        log.warning("email_payload_incomplete", template=template)
        return

    if await is_suppressed(session, address):
        await _settle(session, log_id, address, template, EmailStatus.SKIPPED, detail="suppressed")
        return

    try:
        rendered = mail_templates.render(template, dict(context))
    except (KeyError, TypeError) as exc:
        # A template that does not exist, or context that does not fit it.
        # Also permanent, so it is recorded rather than retried.
        log.warning("email_template_failed", template=template, error=str(exc))
        await _settle(session, log_id, address, template, EmailStatus.FAILED, detail=str(exc))
        return

    mailer = get_mailer(settings)
    try:
        await mailer.send(
            Email(to=address, subject=rendered.subject, text=rendered.text, html=rendered.html)
        )
    except Exception as exc:
        # Its own event, because the alert on failed sign-in mail (SH-005)
        # counts this name. The address stays out of the log; the email log
        # row has it, and the error, for whoever follows up.
        log.error("email_send_failed", template=template, error=type(exc).__name__)
        await _settle(session, log_id, address, template, EmailStatus.FAILED, detail=str(exc))
        raise

    await _settle(session, log_id, address, template, EmailStatus.SENT)


__all__ = [
    "TASK_NAME",
    "is_suppressed",
    "normalise",
    "queue_email",
    "send_email",
    "sent_too_recently",
    "suppress",
    "unsuppress",
]

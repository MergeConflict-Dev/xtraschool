"""Transactional email (SH-024).

Three things carry their weight here.

The templates get an escaping test, because there is no template engine
doing it for me -- `_esc` is applied by hand at every interpolation, and the
whole point of a rule applied by hand is that a test notices when somebody
stops applying it.

The rate limit gets a test that a *refused* send does not itself start the
clock. Counting skipped rows would mean one throttled request throttles the
next minute too, and the address locks itself out for as long as anybody
keeps pressing the button.

The suppression list gets a test that it is checked again in the handler.
Enqueue and delivery are seconds to minutes apart, and an address can be
suppressed in between -- which is exactly when it matters, because the
reason it was suppressed is that the last message bounced.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from datetime import UTC, datetime, timedelta

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from extraschool_api.db import get_engine
from extraschool_api.models.email import EmailLog, EmailStatus, EmailSuppression
from extraschool_api.models.user import User
from extraschool_api.services import mail_queue, mail_templates
from extraschool_api.services.mail import Email, SinkMailer, SmtpMailer
from extraschool_api.services.tasks import InlineQueue
from extraschool_api.settings import Settings

RESET_REQUEST = "/api/auth/reset/request"


@pytest_asyncio.fixture
async def db(app: FastAPI) -> AsyncIterator[AsyncSession]:
    maker = async_sessionmaker(get_engine(), expire_on_commit=False)
    async with maker() as session:
        yield session


@pytest.fixture
def queue(db: AsyncSession, settings: Settings) -> InlineQueue:
    return InlineQueue(session=db, settings=settings)


# ------------------------------------------------------------- the templates


class TestTemplates:
    def test_the_otp_states_the_code_and_its_life(self) -> None:
        rendered = mail_templates.examiner_otp(code="481920", name="Priya")
        assert "481920" in rendered.text
        assert "481920" in rendered.html
        assert "5 minutes" in rendered.text

    def test_the_otp_warns_about_being_asked_for_it(self) -> None:
        # The attack on a six-digit code is not cryptographic. It is a phone
        # call to a teacher saying "read me the number".
        rendered = mail_templates.examiner_otp(code="481920")
        assert "ever ask you for this code" in rendered.text
        assert "ever ask you for this" in rendered.html

    def test_the_reset_carries_the_link_in_both_parts(self) -> None:
        rendered = mail_templates.password_reset(link="https://portal/reset?token=abc")
        assert "https://portal/reset?token=abc" in rendered.text
        # In full as well as behind the button: a client that strips links
        # leaves a button that goes nowhere and a person locked out.
        assert rendered.html.count("https://portal/reset?token=abc") >= 2

    def test_lifetimes_come_from_the_caller(self) -> None:
        # A message that states a lifetime the server does not enforce is
        # worse than one that states none.
        assert "12 minutes" in mail_templates.password_reset(link="x", minutes=12).text
        assert "3 minutes" in mail_templates.examiner_otp(code="1", minutes=3).text

    def test_both_render_without_a_name(self) -> None:
        assert "Hello," in mail_templates.examiner_otp(code="1").text
        assert "Hello," in mail_templates.password_reset(link="x").text

    def test_a_hostile_name_cannot_break_out_of_the_markup(self) -> None:
        """There is no template engine escaping for me.

        `_esc` is applied by hand at every interpolation, and the point of a
        rule applied by hand is that a test notices when somebody stops.
        """
        rendered = mail_templates.examiner_otp(code="1", name="<script>alert(1)</script>")
        assert "<script>" not in rendered.html
        assert "&lt;script&gt;" in rendered.html

    def test_a_hostile_link_cannot_break_out_of_the_attribute(self) -> None:
        rendered = mail_templates.password_reset(link='https://x/"><script>alert(1)</script>')
        assert "<script>" not in rendered.html
        assert "&quot;" in rendered.html

    def test_an_unknown_template_is_an_error(self) -> None:
        with pytest.raises(KeyError):
            mail_templates.render("no-such-template", {})

    def test_render_dispatches_by_name(self) -> None:
        rendered = mail_templates.render("examiner_otp", {"code": "999111"})
        assert "999111" in rendered.text


# ------------------------------------------------------------- the adapters


class TestSmtpMailer:
    def test_refuses_to_start_without_credentials(self, settings: Settings) -> None:
        broken = settings.model_copy(
            update={"smtp_backend": "smtp", "smtp_host": "", "smtp_user": "", "smtp_password": ""}
        )
        with pytest.raises(RuntimeError, match="SMTP_BACKEND=smtp needs"):
            SmtpMailer(broken)

    def test_builds_a_multipart_message(self, settings: Settings) -> None:
        configured = settings.model_copy(
            update={
                "smtp_backend": "smtp",
                "smtp_host": "smtp.example",
                "smtp_user": "u",
                "smtp_password": "p",
            }
        )
        mailer = SmtpMailer(configured)
        # The message is built without connecting; only the send would.
        from extraschool_api.services.mail import _build

        msg = _build(
            Email(to="a@b.in", subject="S", text="plain", html="<p>rich</p>"),
            configured.smtp_from,
        )
        assert msg.is_multipart()
        assert msg["To"] == "a@b.in"
        assert mailer is not None


# ------------------------------------------------------------- suppression


class TestSuppression:
    async def test_adds_and_finds_an_address(self, db: AsyncSession) -> None:
        await mail_queue.suppress(db, "Bounced@Example.IN", "hard_bounce")
        assert await mail_queue.is_suppressed(db, "bounced@example.in") is True
        # Lowercased on the way in, so capitalisation cannot defeat it.
        assert await mail_queue.is_suppressed(db, "BOUNCED@EXAMPLE.IN") is True

    async def test_suppressing_twice_is_not_an_error(self, db: AsyncSession) -> None:
        # A repeated bounce notification is normal, not a fault.
        await mail_queue.suppress(db, "a@b.in", "hard_bounce")
        await mail_queue.suppress(db, "a@b.in", "hard_bounce")
        rows = (await db.execute(select(EmailSuppression))).scalars().all()
        assert len(rows) == 1

    async def test_can_be_taken_off_again(self, db: AsyncSession) -> None:
        # The common reason an address bounces is that somebody typed it
        # wrongly once, and the fix is a person saying so.
        await mail_queue.suppress(db, "a@b.in", "hard_bounce")
        await mail_queue.unsuppress(db, "a@b.in")
        assert await mail_queue.is_suppressed(db, "a@b.in") is False

    async def test_unsuppressing_an_unknown_address_is_fine(self, db: AsyncSession) -> None:
        await mail_queue.unsuppress(db, "never@seen.in")

    async def test_a_suppressed_address_is_not_queued(
        self, db: AsyncSession, queue: InlineQueue, sent_emails: Callable[[], list[str]]
    ) -> None:
        await mail_queue.suppress(db, "a@b.in", "hard_bounce")
        sent = await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        assert sent is False
        assert queue.enqueued == []
        assert sent_emails() == []

    async def test_the_refusal_is_recorded(self, db: AsyncSession, queue: InlineQueue) -> None:
        await mail_queue.suppress(db, "a@b.in", "hard_bounce")
        await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        row = (await db.execute(select(EmailLog))).scalar_one()
        assert row.status == EmailStatus.SKIPPED
        assert row.detail == "suppressed"

    async def test_is_checked_again_at_delivery(
        self, db: AsyncSession, settings: Settings, sent_emails: Callable[[], list[str]]
    ) -> None:
        """Enqueue and delivery are seconds to minutes apart.

        An address can be suppressed in between -- which is exactly when it
        matters, because the reason it was suppressed is that the last
        message bounced.
        """
        await mail_queue.suppress(db, "a@b.in", "hard_bounce")
        await mail_queue.send_email(
            db, {"to": "a@b.in", "template": "examiner_otp", "context": {"code": "1"}}, settings
        )
        assert sent_emails() == []


# ------------------------------------------------------------- rate limit


class TestRateLimit:
    async def test_a_second_message_within_the_minute_is_refused(
        self, db: AsyncSession, queue: InlineQueue, sent_emails: Callable[[], list[str]]
    ) -> None:
        first = await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        second = await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "2"}
        )
        assert first is True
        assert second is False
        assert len(sent_emails()) == 1

    async def test_another_address_is_unaffected(
        self, db: AsyncSession, queue: InlineQueue, sent_emails: Callable[[], list[str]]
    ) -> None:
        await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        sent = await mail_queue.queue_email(
            db, queue, to="c@d.in", template="examiner_otp", context={"code": "2"}
        )
        assert sent is True
        assert len(sent_emails()) == 2

    async def test_capitalisation_does_not_defeat_it(
        self, db: AsyncSession, queue: InlineQueue
    ) -> None:
        await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        second = await mail_queue.queue_email(
            db, queue, to="A@B.IN", template="examiner_otp", context={"code": "2"}
        )
        assert second is False

    async def test_a_refusal_does_not_start_the_clock(
        self, db: AsyncSession, queue: InlineQueue
    ) -> None:
        """Otherwise one throttled request throttles the next minute too.

        The address would lock itself out for as long as anybody kept
        pressing the button, which is exactly what they do when the first
        message has not arrived.
        """
        await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "2"}
        )

        # Age the one send that counted, leaving the refusal where it is.
        await db.execute(
            text("UPDATE email_log SET created_at = :then WHERE status IN ('queued','sent')"),
            {"then": datetime.now(UTC) - timedelta(minutes=5)},
        )
        await db.commit()

        assert await mail_queue.sent_too_recently(db, "a@b.in", queue.settings) is False

    async def test_the_window_can_be_turned_off(self, db: AsyncSession, settings: Settings) -> None:
        unlimited = settings.model_copy(update={"email_rate_per_address_seconds": 0})
        queue = InlineQueue(session=db, settings=unlimited)
        first = await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        second = await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "2"}
        )
        assert (first, second) == (True, True)


# ------------------------------------------------------------- the handler


class TestSendEmailTask:
    async def test_delivers_through_the_configured_mailer(
        self, db: AsyncSession, settings: Settings, sent_emails: Callable[[], list[str]]
    ) -> None:
        await mail_queue.send_email(
            db,
            {"to": "a@b.in", "template": "examiner_otp", "context": {"code": "481920"}},
            settings,
        )
        bodies = sent_emails()
        assert len(bodies) == 1
        assert "481920" in bodies[0]

    async def test_records_the_send(self, db: AsyncSession, settings: Settings) -> None:
        await mail_queue.send_email(
            db, {"to": "a@b.in", "template": "examiner_otp", "context": {"code": "1"}}, settings
        )
        row = (await db.execute(select(EmailLog))).scalar_one()
        assert row.status == EmailStatus.SENT
        assert row.sent_at is not None

    async def test_never_records_the_body(self, db: AsyncSession, settings: Settings) -> None:
        """An OTP must not sit in a table anyone can read after it expired."""
        await mail_queue.send_email(
            db,
            {"to": "a@b.in", "template": "examiner_otp", "context": {"code": "481920"}},
            settings,
        )
        row = (await db.execute(select(EmailLog))).scalar_one()
        assert "481920" not in (row.detail or "")

    async def test_an_unknown_template_is_recorded_not_retried(
        self, db: AsyncSession, settings: Settings
    ) -> None:
        # Permanent: it will still not exist in ten minutes, so raising
        # would buy five more identical failures.
        await mail_queue.send_email(
            db, {"to": "a@b.in", "template": "nope", "context": {}}, settings
        )
        row = (await db.execute(select(EmailLog))).scalar_one()
        assert row.status == EmailStatus.FAILED

    async def test_context_that_does_not_fit_the_template_is_recorded(
        self, db: AsyncSession, settings: Settings
    ) -> None:
        await mail_queue.send_email(
            db, {"to": "a@b.in", "template": "examiner_otp", "context": {"wrong": 1}}, settings
        )
        row = (await db.execute(select(EmailLog))).scalar_one()
        assert row.status == EmailStatus.FAILED

    async def test_an_incomplete_payload_is_dropped(
        self, db: AsyncSession, settings: Settings
    ) -> None:
        await mail_queue.send_email(db, {"template": "examiner_otp"}, settings)
        assert (await db.execute(select(EmailLog))).scalar_one_or_none() is None

    async def test_a_delivery_failure_is_recorded_and_re_raised(
        self, db: AsyncSession, settings: Settings, monkeypatch
    ) -> None:
        """Raising is what makes Cloud Tasks retry.

        Swallowing it would be an email that silently never arrives, which
        for a sign-in code is indistinguishable from the account not working.
        """

        class Broken:
            async def send(self, message: Email) -> None:
                raise OSError("connection refused")

        monkeypatch.setattr(mail_queue, "get_mailer", lambda _settings: Broken())

        with pytest.raises(OSError, match="connection refused"):
            await mail_queue.send_email(
                db,
                {"to": "a@b.in", "template": "examiner_otp", "context": {"code": "1"}},
                settings,
            )

        row = (await db.execute(select(EmailLog))).scalar_one()
        assert row.status == EmailStatus.FAILED
        assert "connection refused" in (row.detail or "")

    async def test_a_delivery_failure_is_logged_under_the_name_the_alert_counts(
        self, db: AsyncSession, settings: Settings, monkeypatch
    ) -> None:
        """The OTP-mail alert (SH-005) is a log-based metric on this event name.

        Renaming it silences the alert with nothing failing anywhere, so the
        name is pinned here. The address stays out of the log line.
        """

        class Broken:
            async def send(self, message: Email) -> None:
                raise OSError("connection refused for a@b.in")

        lines: list[tuple[str, dict[str, object]]] = []

        class Recorder:
            def error(self, event: str, **fields: object) -> None:
                lines.append((event, fields))

        monkeypatch.setattr(mail_queue, "get_mailer", lambda _settings: Broken())
        monkeypatch.setattr(mail_queue, "log", Recorder())

        with pytest.raises(OSError):
            await mail_queue.send_email(
                db,
                {"to": "a@b.in", "template": "examiner_otp", "context": {"code": "1"}},
                settings,
            )

        assert lines == [("email_send_failed", {"template": "examiner_otp", "error": "OSError"})]


# ------------------------------------------------------- end to end


class TestPasswordResetGoesThroughTheQueue:
    async def test_the_reset_email_still_arrives(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        sent_emails: Callable[[], list[str]],
    ) -> None:
        # Inline, so the handler really runs; in production this is a second
        # request from Cloud Tasks.
        user = make_user()
        await client.post(RESET_REQUEST, json={"email": user.email})
        bodies = sent_emails()
        assert len(bodies) == 1
        assert "/reset?token=" in bodies[0]

    async def test_it_is_recorded_in_the_log(
        self, client: AsyncClient, make_user: Callable[..., User], db: AsyncSession
    ) -> None:
        user = make_user()
        await client.post(RESET_REQUEST, json={"email": user.email})
        row = (await db.execute(select(EmailLog))).scalar_one()
        assert row.template == "password_reset"
        assert row.status == EmailStatus.SENT

    async def test_a_suppressed_user_gets_nothing_and_still_sees_202(
        self,
        client: AsyncClient,
        make_user: Callable[..., User],
        db: AsyncSession,
        sent_emails: Callable[[], list[str]],
    ) -> None:
        """The response must not change. Telling the caller they were
        suppressed tells them the address exists."""
        user = make_user()
        await mail_queue.suppress(db, user.email, "hard_bounce")

        response = await client.post(RESET_REQUEST, json={"email": user.email})
        assert response.status_code == 202
        assert sent_emails() == []


class TestSinkStaysTheLocalDefault:
    def test_local_settings_choose_the_sink(self, settings: Settings) -> None:
        from extraschool_api.services.mail import get_mailer

        # Development must not be able to email a real child's parent
        # because somebody typed a live address into a seed script.
        assert isinstance(get_mailer(settings), SinkMailer)


class TestOneRowPerMessage:
    async def test_queueing_then_sending_leaves_one_row(
        self, db: AsyncSession, queue: InlineQueue
    ) -> None:
        """Not one row per state change.

        Two rows would both be counted by the rate limit -- the queued one
        and the sent one -- so a single message would look like two and lock
        the address out of its own next send. Caught by a test that asked
        for exactly one row and got two.
        """
        await mail_queue.queue_email(
            db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
        )
        rows = (await db.execute(select(EmailLog))).scalars().all()
        assert len(rows) == 1
        assert rows[0].status == EmailStatus.SENT

    async def test_a_failure_settles_the_same_row(
        self, db: AsyncSession, queue: InlineQueue, monkeypatch
    ) -> None:
        class Broken:
            async def send(self, message: Email) -> None:
                raise OSError("refused")

        monkeypatch.setattr(mail_queue, "get_mailer", lambda _settings: Broken())

        with pytest.raises(OSError, match="refused"):
            await mail_queue.queue_email(
                db, queue, to="a@b.in", template="examiner_otp", context={"code": "1"}
            )

        rows = (await db.execute(select(EmailLog))).scalars().all()
        assert len(rows) == 1
        assert rows[0].status == EmailStatus.FAILED

    async def test_a_task_enqueued_directly_still_gets_a_row(
        self, db: AsyncSession, settings: Settings
    ) -> None:
        # Legitimate: something may enqueue send_email without going through
        # queue_email, and it must not vanish from the log for it.
        await mail_queue.send_email(
            db, {"to": "a@b.in", "template": "examiner_otp", "context": {"code": "1"}}, settings
        )
        rows = (await db.execute(select(EmailLog))).scalars().all()
        assert len(rows) == 1

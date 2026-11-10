"""The Mailer port, and the only adapter that exists yet.

SH-013 needs to send exactly one message -- a password-reset link -- and
SH-024 builds the real mailer: SMTP on 587, HTML and text templates, Cloud
Tasks for retry and backoff, a suppression list. Defining the port here and
the SMTP adapter there means auth code is written once and never edited when
delivery arrives.

The sink writes `.eml` files to disk instead of sending. That is the local
default on purpose: development must not be able to email a real child's
parent because someone typed a live address into a seed script.
"""

from __future__ import annotations

from dataclasses import dataclass
from email.message import EmailMessage
from email.policy import SMTP
from pathlib import Path
from typing import Protocol

import structlog

from extraschool_api.settings import Settings

log = structlog.get_logger()


@dataclass(frozen=True)
class Email:
    to: str
    subject: str
    text: str
    html: str | None = None


class Mailer(Protocol):
    """Implemented by SinkMailer here and by the SMTP adapter in SH-024."""

    async def send(self, message: Email) -> None: ...


class SinkMailer:
    """Writes each message to MAIL_SINK_DIR as a readable .eml file."""

    def __init__(self, directory: Path, sender: str) -> None:
        self._directory = directory
        self._sender = sender

    async def send(self, message: Email) -> None:
        self._directory.mkdir(parents=True, exist_ok=True)

        # The same builder the SMTP adapter uses, so what a developer reads
        # in the sink is what would have gone out.
        msg = _build(message, self._sender)

        # The address is in the filename so a developer can find the message
        # they just triggered; the counter keeps a second send from silently
        # replacing the first, which is how you lose the OTP you are testing.
        safe = "".join(c if c.isalnum() or c in "@.-_" else "_" for c in message.to)
        n = len(list(self._directory.glob("*.eml")))
        path = self._directory / f"{n:04d}-{safe}.eml"
        path.write_bytes(msg.as_bytes())
        log.info("email_written_to_sink", to=message.to, subject=message.subject, path=str(path))


class SmtpMailer:
    """SMTP on 587 with STARTTLS, or 465 with implicit TLS (SH-024).

    Never port 25: Cloud Run blocks outbound 25 entirely, so a mailer
    configured for it does not fail quickly -- it hangs until the connection
    times out, on every send. Settings refuses the value outright.

    `smtplib` is synchronous and there is no reason to add an async SMTP
    library for two messages: the send runs in a worker thread so it cannot
    block the event loop, and it happens inside a background task where
    nobody is waiting on the response anyway.

    Credentials come from settings, which in a deployed environment means
    Secret Manager. There is no fallback to an unauthenticated send: a host
    that rejects the password should fail loudly and be retried by the
    queue, not quietly deliver as nobody.
    """

    def __init__(self, settings: Settings) -> None:
        missing = [
            name
            for name, value in (
                ("SMTP_HOST", settings.smtp_host),
                ("SMTP_USER", settings.smtp_user),
                ("SMTP_PASSWORD", settings.smtp_password),
            )
            if not value
        ]
        if missing:
            # At construction, so a misconfigured deploy fails while somebody
            # is watching rather than on the first examiner who tries to sign
            # in.
            raise RuntimeError(f"SMTP_BACKEND=smtp needs: {', '.join(missing)}")
        self._settings = settings

    def _send_blocking(self, message: Email) -> None:
        import smtplib
        import ssl

        settings = self._settings
        msg = _build(message, settings.smtp_from)
        context = ssl.create_default_context()

        if settings.smtp_port == 465:
            with smtplib.SMTP_SSL(
                settings.smtp_host,
                settings.smtp_port,
                timeout=settings.smtp_timeout_seconds,
                context=context,
            ) as server:
                server.login(settings.smtp_user, settings.smtp_password)
                server.send_message(msg)
            return

        with smtplib.SMTP(
            settings.smtp_host, settings.smtp_port, timeout=settings.smtp_timeout_seconds
        ) as server:
            server.ehlo()
            # Not optional, and not "if the server offers it": an upgrade that
            # silently does not happen sends the password and the OTP in the
            # clear across whatever network Cloud Run is on.
            server.starttls(context=context)
            server.ehlo()
            server.login(settings.smtp_user, settings.smtp_password)
            server.send_message(msg)

    async def send(self, message: Email) -> None:
        import anyio

        await anyio.to_thread.run_sync(self._send_blocking, message)
        log.info("email_sent", to=message.to, subject=message.subject)


def _build(message: Email, sender: str) -> EmailMessage:
    msg = EmailMessage(policy=SMTP)
    msg["From"] = sender
    msg["To"] = message.to
    msg["Subject"] = message.subject
    msg.set_content(message.text)
    if message.html:
        msg.add_alternative(message.html, subtype="html")
    return msg


def get_mailer(settings: Settings) -> Mailer:
    if settings.smtp_backend == "sink":
        return SinkMailer(Path(settings.mail_sink_dir), settings.smtp_from)
    return SmtpMailer(settings)

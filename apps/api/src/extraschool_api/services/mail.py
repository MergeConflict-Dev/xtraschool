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

        msg = EmailMessage(policy=SMTP)
        msg["From"] = self._sender
        msg["To"] = message.to
        msg["Subject"] = message.subject
        msg.set_content(message.text)
        if message.html:
            msg.add_alternative(message.html, subtype="html")

        # The address is in the filename so a developer can find the message
        # they just triggered; the counter keeps a second send from silently
        # replacing the first, which is how you lose the OTP you are testing.
        safe = "".join(c if c.isalnum() or c in "@.-_" else "_" for c in message.to)
        n = len(list(self._directory.glob("*.eml")))
        path = self._directory / f"{n:04d}-{safe}.eml"
        path.write_bytes(msg.as_bytes())
        log.info("email_written_to_sink", to=message.to, subject=message.subject, path=str(path))


def get_mailer(settings: Settings) -> Mailer:
    if settings.smtp_backend == "sink":
        return SinkMailer(Path(settings.mail_sink_dir), settings.smtp_from)
    raise NotImplementedError(
        "SMTP_BACKEND=smtp has no adapter yet -- SH-024 builds it. "
        "Failing here is deliberate: the alternative is mail that is accepted "
        "and silently never sent, which nobody notices until an examiner "
        "cannot sign in."
    )

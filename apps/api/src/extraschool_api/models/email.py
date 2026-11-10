"""What has been emailed, and what must not be (SH-024).

Two tables with different jobs and different lifetimes.

`email_log` is the record of every attempt. It answers the per-address rate
limit -- one message a minute, DEVELOPMENT.md 3.8 -- and the question an
examiner's phone call actually starts with, which is "did it go?". Without
it the honest answer is "the code thinks so", which is the answer nobody
wants at nine in the morning before a contest.

`email_suppressions` is the list of addresses that must not be written to
again until a person says otherwise. It exists because a hard bounce that is
retried forever is how a sending domain gets its reputation burned, and the
first anyone notices is that nobody's OTP arrives.

Addresses are stored lowercased, matching `users.email`, so the rate limit
and the suppression check cannot be defeated by capitalisation.
"""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from sqlalchemy import CheckConstraint, DateTime, Index, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from extraschool_api.models.base import Base, Timestamped, UUIDPrimaryKey

MAX_ADDRESS_LENGTH = 320
MAX_TEMPLATE_LENGTH = 64


class EmailStatus(StrEnum):
    QUEUED = "queued"
    SENT = "sent"
    FAILED = "failed"
    #: Refused before sending, by the rate limit or the suppression list.
    SKIPPED = "skipped"


class EmailLog(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "email_log"
    __table_args__ = (
        CheckConstraint("address = lower(address)", name="address_is_lowercase"),
        # The rate limit's query: "anything to this address since <time>".
        # Partial on the statuses that count -- a send we refused must not
        # itself start the clock, or one throttled request would throttle the
        # next minute as well.
        Index(
            "ix_email_log_address_created_at",
            "address",
            "created_at",
            postgresql_where=text("status IN ('queued', 'sent')"),
        ),
        Index(
            "ix_email_log_failed",
            "created_at",
            postgresql_where=text("status = 'failed'"),
        ),
    )

    address: Mapped[str] = mapped_column(String(MAX_ADDRESS_LENGTH), nullable=False)
    #: Which message this was, e.g. 'examiner_otp'. Not the subject line:
    #: subjects get reworded and this is what a query groups by.
    template: Mapped[str] = mapped_column(String(MAX_TEMPLATE_LENGTH), nullable=False)
    status: Mapped[str] = mapped_column(String(16), nullable=False, server_default=text("'queued'"))
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    #: Why it failed or was skipped. Never the message body -- an OTP and a
    #: reset link are the two things that must not be sitting in a table
    #: anyone can read long after they stopped being useful.
    detail: Mapped[str | None] = mapped_column(Text, nullable=True)


class EmailSuppression(Base, UUIDPrimaryKey, Timestamped):
    __tablename__ = "email_suppressions"
    __table_args__ = (
        CheckConstraint("address = lower(address)", name="address_is_lowercase"),
        Index("uq_email_suppressions_address", "address", unique=True),
    )

    address: Mapped[str] = mapped_column(String(MAX_ADDRESS_LENGTH), nullable=False)
    #: 'hard_bounce', 'complaint', or whatever a person typed when they added
    #: it by hand. Free text rather than an enum: the list is maintained by
    #: people, and an enum would mean a migration to record a new reason.
    reason: Mapped[str] = mapped_column(String(200), nullable=False)


__all__ = [
    "MAX_ADDRESS_LENGTH",
    "MAX_TEMPLATE_LENGTH",
    "EmailLog",
    "EmailStatus",
    "EmailSuppression",
]

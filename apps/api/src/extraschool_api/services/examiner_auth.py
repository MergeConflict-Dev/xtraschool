"""Examiner sign-in: codes, devices and rotating tokens (PT-041).

`apps/examiner/src/main/api/contract.ts` is the specification, written
before this because the desktop client had to be built against something.
`apps/examiner/scripts/fake-portal.mjs` is the same spec in executable form,
and `contract.test.ts` is the conformance test that can be pointed at either.

**Opaque tokens, not a JWT.** DEVELOPMENT.md 3.3 says "short access JWT",
and that line predates `security/tokens.py`, which argues the opposite and
names this exact feature as the reason: "Sign-out, device revoke and 'reset
my password' all have to revoke immediately." A JWT stays valid until it
expires, so revoking a lost laptop would take effect up to fifteen minutes
later — on the one feature whose entire purpose is that it takes effect now.
The contract does not care: `access_token` is a string to the client.

**One answer for every outcome of a code request.** Unknown address,
disabled account, throttled, actually sent: 202 with the same body. Any
difference turns the endpoint into a way of asking whether a particular
teacher has an account here.
"""

from __future__ import annotations

import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import structlog
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from extraschool_api.api.errors import ErrorCode, ProblemError
from extraschool_api.models.examiner import (
    ExaminerCodeRequest,
    ExaminerDevice,
    ExaminerOtp,
    ExaminerSession,
)
from extraschool_api.models.user import User
from extraschool_api.repositories import users as users_repo
from extraschool_api.security.authorize import load_roles
from extraschool_api.security.permissions import Role
from extraschool_api.security.tokens import hash_token, new_token
from extraschool_api.services import audit, mail_queue
from extraschool_api.services.tasks import TaskQueue
from extraschool_api.settings import Settings

log = structlog.get_logger()

#: The policy, mirrored in contract.ts for the countdown the client shows
#: before the first response arrives. Where the two differ, this wins.
OTP_DIGITS = 6
OTP_TTL = timedelta(minutes=5)
OTP_MAX_ATTEMPTS = 3
OTP_RESEND_INTERVAL = timedelta(seconds=60)

#: Defaults; the settings win. See EXAMINER_ACCESS_TTL_SECONDS.
ACCESS_TTL = timedelta(minutes=15)
REFRESH_TTL = timedelta(days=30)


@dataclass(frozen=True)
class DeviceIn:
    id: str
    name: str
    platform: str


@dataclass(frozen=True)
class IssuedSession:
    user: User
    access_token: str
    refresh_token: str
    expires_in: int


def _unauthorised(code: ErrorCode, detail: str) -> ProblemError:
    return ProblemError(401, code, detail)


def _new_code() -> str:
    """Six digits, uniformly distributed, from a CSPRNG.

    `randbelow(10**6)` zero-padded rather than six independent digits: the
    latter is the same thing with more opportunities to get the padding
    wrong, and a code that is sometimes five characters fails at the box
    that expects six.
    """
    return f"{secrets.randbelow(10**OTP_DIGITS):0{OTP_DIGITS}d}"


async def _examiner_by_email(db: AsyncSession, email: str) -> User | None:
    """A user holding the examiner role, active or not.

    Deliberately **not** filtered on `is_active`. A disabled examiner still
    gets a code, and is told why when they use it — contract.ts puts
    `account_disabled` at verify, not at request, and it is right to.

    Refusing at request time would be an oracle: "no code arrived" and "your
    account is off" would be distinguishable by anyone who typed an address.
    Refusing at verify is not, because getting that far means reading the
    mailbox, which only the owner can do. The person then learns the real
    reason instead of waiting for an email that was never coming.

    The role is checked here rather than at the endpoint because this is the
    only place that knows whether the address belongs to an examiner at all,
    and the endpoint must answer identically either way.
    """
    user = await users_repo.get_by_email(db, email)
    if user is None:
        return None

    # Global grants only: an examiner role scoped to one evaluation would
    # not make somebody an examiner of the Spell Bee, which has none.
    held = await load_roles(db, user.id, None)
    return user if Role.EXAMINER in held else None


def _name_from_email(email: str) -> str:
    """A display name for somebody who never got to type one.

    Self-signup has one field, and adding a second to `RequestCodeIn` would
    change a contract that an installed desktop app already speaks. So the
    name is derived here and is frankly a guess: `asha.rao@school.in`
    becomes "Asha Rao", `s1997@gmail.com` becomes "S1997". It is a label on
    a device list, not an identity claim, and PT-041's own account screen is
    where somebody corrects it.
    """
    local = email.split("@", 1)[0]
    words = [w for w in re.split(r"[._\-+]+", local) if w]
    name = " ".join(w[:1].upper() + w[1:] for w in words)
    return (name or local)[:200]


async def _self_signup(db: AsyncSession, settings: Settings, email: str) -> User | None:
    """Create an examiner for an address nobody has claimed (ADR 0009).

    **Only ever creates.** If the address already belongs to a user, this
    returns None and the caller treats it as unknown, because granting the
    examiner role to an account that exists would let an unauthenticated
    request escalate it -- an organiser could be turned into an examiner by
    a stranger who knows their work address. A portal user who also examines
    still needs that grant from an organiser.
    """
    if not settings.examiner_self_signup:
        return None
    if await users_repo.get_by_email(db, email) is not None:
        return None

    user = await users_repo.create(
        db,
        email=email,
        name=_name_from_email(email),
        # Examiners have no password at all; `User.password_hash` is nullable
        # for exactly this reason. must_change_password stays false -- there
        # is nothing to change, and setting it would lock the account out of
        # the portal's own change-password gate forever.
        password_hash=None,
    )
    await users_repo.replace_grants(db, user.id, [(Role.EXAMINER, None)])
    # Nobody is signed in to be the actor, so the line reads "System": the
    # account was made by the self-signup rule (ADR 0009), not by a person.
    # Committed by the caller with the code it issues.
    audit.note(
        db,
        "examiner.signed_up",
        evaluation_id=None,
        target=f"{user.name} ({email})",
        roles=["Examiner"],
    )
    log.info("examiner_self_signed_up", email=email, user_id=str(user.id))
    return user


async def request_code(
    db: AsyncSession, settings: Settings, queue: TaskQueue, *, email: str
) -> tuple[int, int]:
    """Issue a code and email it. Returns (expires_in, resend_in).

    Always succeeds. The numbers returned are the policy, not a report of
    what happened — an address with no account gets the same pair as one
    that was just sent a code, because the alternative is an oracle.
    """
    email = users_repo.normalise_email(email)
    now = datetime.now(UTC)
    expires_in = int(OTP_TTL.total_seconds())
    resend_in = int(OTP_RESEND_INTERVAL.total_seconds())

    # Throttle FIRST, on the address, before anything knows whether it has
    # an account. That is what lets this answer 429 without the 429 itself
    # becoming an oracle: every address behaves identically, and the only
    # thing it reveals is that somebody asked for this address a moment ago
    # -- which the asker already knew.
    previous = (
        await db.execute(
            select(ExaminerCodeRequest.created_at)
            .where(
                ExaminerCodeRequest.address == email,
                ExaminerCodeRequest.created_at > now - OTP_RESEND_INTERVAL,
            )
            .order_by(ExaminerCodeRequest.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    if previous is not None:
        wait = max(1, int((previous + OTP_RESEND_INTERVAL - now).total_seconds()))
        raise ProblemError(
            429,
            ErrorCode.RATE_LIMITED,
            f"A code was just sent. Wait {wait} seconds before asking for another.",
            headers={"Retry-After": str(wait)},
        )

    db.add(ExaminerCodeRequest(address=email))
    await db.flush()

    user = await _examiner_by_email(db, email)
    if user is None:
        user = await _self_signup(db, settings, email)
    if user is None:
        # Committed so the throttle row survives: an unknown address must be
        # rate limited exactly like a known one.
        await db.commit()
        log.info("examiner_code_requested_for_unknown_address", email=email)
        return expires_in, resend_in

    # One live code at a time. Otherwise the previous email still works, and
    # the three-attempt limit is really six.
    await db.execute(
        update(ExaminerOtp)
        .where(ExaminerOtp.user_id == user.id, ExaminerOtp.consumed_at.is_(None))
        .values(consumed_at=now)
    )

    code = _new_code()
    db.add(
        ExaminerOtp(
            user_id=user.id,
            code_hash=hash_token(code),
            expires_at=now + OTP_TTL,
        )
    )
    # Committed before the email is queued, for the same reason the password
    # reset is: a code in somebody's inbox that the database never recorded
    # is the worse of the two failures.
    await db.commit()

    await mail_queue.queue_email(
        db,
        queue,
        to=user.email,
        template="examiner_otp",
        context={"code": code, "name": user.name, "minutes": int(OTP_TTL.total_seconds() // 60)},
    )
    log.info("examiner_code_queued", user_id=str(user.id))
    return expires_in, resend_in


async def verify_code(
    db: AsyncSession, settings: Settings, *, email: str, code: str, device: DeviceIn
) -> IssuedSession:
    """Check the code, register the device, and issue the first token pair."""
    email = users_repo.normalise_email(email)
    now = datetime.now(UTC)

    user = await _examiner_by_email(db, email)
    if user is None:
        # Indistinguishable from a wrong code. An address with no account
        # must not be learnable by trying one.
        raise _unauthorised(
            ErrorCode.INVALID_CODE, "That code is not right. Check it and try again."
        )

    row = (
        await db.execute(
            select(ExaminerOtp)
            .where(ExaminerOtp.user_id == user.id, ExaminerOtp.consumed_at.is_(None))
            .order_by(ExaminerOtp.created_at.desc())
            .limit(1)
        )
    ).scalar_one_or_none()

    if row is None:
        raise _unauthorised(ErrorCode.INVALID_CODE, "That code is not right. Ask for a new one.")

    if row.expires_at <= now:
        raise _unauthorised(ErrorCode.CODE_EXPIRED, "That code has expired. Ask for a new one.")

    if row.code_hash != hash_token(code):
        row.attempts += 1
        remaining = OTP_MAX_ATTEMPTS - row.attempts
        if remaining <= 0:
            row.consumed_at = now
            await db.commit()
            raise ProblemError(
                429,
                ErrorCode.TOO_MANY_ATTEMPTS,
                "Too many wrong codes. Ask for a new one.",
            )
        await db.commit()
        # The count goes in the sentence rather than a field: the envelope
        # has no place for one and the only consumer is a person reading it.
        word = "attempt" if remaining == 1 else "attempts"
        raise _unauthorised(
            ErrorCode.INVALID_CODE, f"That code is not right. {remaining} {word} left."
        )

    # The code was right, so they hold the mailbox. Only now is it safe to
    # tell them the account has been turned off (contract.ts: 403).
    if not user.is_active:
        row.consumed_at = now
        await db.commit()
        raise ProblemError(
            403,
            ErrorCode.ACCOUNT_DISABLED,
            "This account has been turned off. Ask the organiser who set it up.",
        )

    row.consumed_at = now
    examiner_device = await _register_device(db, user, device, now)
    issued = await _issue(db, settings, user, examiner_device, now, family_id=uuid.uuid4())
    await db.commit()

    log.info("examiner_signed_in", user_id=str(user.id), device_id=str(examiner_device.id))
    return issued


async def refresh(db: AsyncSession, settings: Settings, *, refresh_token: str) -> IssuedSession:
    """Rotate. Every refresh kills the token presented and issues a new pair.

    Reuse detection is the interesting half: a refresh token whose row is
    already revoked means two copies of it exist, which means one leaked. The
    family is revoked and the client is told to sign in again — losing a
    session is a nuisance, and leaving a stolen one alive is not.
    """
    now = datetime.now(UTC)
    presented = hash_token(refresh_token)

    row = (
        await db.execute(
            select(ExaminerSession).where(ExaminerSession.refresh_token_hash == presented)
        )
    ).scalar_one_or_none()

    if row is None:
        raise _unauthorised(ErrorCode.INVALID_TOKEN, "Sign in again on this computer.")

    if row.revoked_at is not None:
        await _revoke_family(db, row.family_id, now, reason="reuse_detected")
        await db.commit()
        log.warning(
            "examiner_refresh_reuse_detected",
            user_id=str(row.user_id),
            family_id=str(row.family_id),
        )
        raise _unauthorised(ErrorCode.INVALID_TOKEN, "Sign in again on this computer.")

    if row.refresh_expires_at <= now:
        raise _unauthorised(ErrorCode.INVALID_TOKEN, "Sign in again on this computer.")

    device = await db.get(ExaminerDevice, row.device_id)
    if device is None or device.revoked_at is not None:
        raise _unauthorised(
            ErrorCode.INVALID_TOKEN, "This computer was signed out by an organiser."
        )

    user = await users_repo.get_by_id(db, row.user_id)
    if user is None or not user.is_active:
        raise ProblemError(403, ErrorCode.ACCOUNT_DISABLED, "This account is no longer active.")

    row.revoked_at = now
    row.revoked_reason = "rotated"
    device.last_seen_at = now
    issued = await _issue(db, settings, user, device, now, family_id=row.family_id)
    await db.commit()
    return issued


async def resolve_access_token(db: AsyncSession, token: str) -> tuple[User, ExaminerSession]:
    """The Bearer token on every authenticated examiner request."""
    now = datetime.now(UTC)
    row = (
        await db.execute(
            select(ExaminerSession).where(ExaminerSession.access_token_hash == hash_token(token))
        )
    ).scalar_one_or_none()

    if row is None or row.revoked_at is not None:
        raise _unauthorised(ErrorCode.INVALID_TOKEN, "Sign in again on this computer.")

    if row.access_expires_at <= now:
        # Distinct from invalid_token: the client refreshes on this one and
        # signs the examiner out on the other.
        raise _unauthorised(ErrorCode.SESSION_EXPIRED, "Your session needs renewing.")

    user = await users_repo.get_by_id(db, row.user_id)
    if user is None or not user.is_active:
        raise ProblemError(403, ErrorCode.ACCOUNT_DISABLED, "This account is no longer active.")

    return user, row


async def sign_out(db: AsyncSession, session: ExaminerSession, *, everywhere: bool) -> None:
    now = datetime.now(UTC)
    if everywhere:
        await db.execute(
            update(ExaminerSession)
            .where(ExaminerSession.user_id == session.user_id, ExaminerSession.revoked_at.is_(None))
            .values(revoked_at=now, revoked_reason="signout_everywhere")
        )
    else:
        await _revoke_family(db, session.family_id, now, reason="signout")
    await db.commit()
    log.info("examiner_signed_out", user_id=str(session.user_id), everywhere=everywhere)


async def revoke_device(db: AsyncSession, device: ExaminerDevice) -> None:
    """An organiser revoking a laptop. Takes effect on the next request."""
    now = datetime.now(UTC)
    device.revoked_at = now
    await db.execute(
        update(ExaminerSession)
        .where(ExaminerSession.device_id == device.id, ExaminerSession.revoked_at.is_(None))
        .values(revoked_at=now, revoked_reason="device_revoked")
    )
    await db.commit()
    log.info("examiner_device_revoked", device_id=str(device.id))


# ----------------------------------------------------------------- internals


async def _register_device(
    db: AsyncSession, user: User, device: DeviceIn, now: datetime
) -> ExaminerDevice:
    """Idempotent on the client's id, so one laptop is one row."""
    existing = (
        await db.execute(
            select(ExaminerDevice).where(
                ExaminerDevice.user_id == user.id, ExaminerDevice.client_id == device.id
            )
        )
    ).scalar_one_or_none()

    if existing is not None:
        # A revoked device signing in again with a fresh code is allowed:
        # the organiser revoked the stolen session, and the examiner has
        # since proved they hold the mailbox.
        existing.name = device.name
        existing.platform = device.platform
        existing.last_seen_at = now
        existing.revoked_at = None
        db.add(existing)
        return existing

    row = ExaminerDevice(
        user_id=user.id,
        client_id=device.id,
        name=device.name,
        platform=device.platform,
        last_seen_at=now,
    )
    db.add(row)
    await db.flush()
    return row


async def _issue(
    db: AsyncSession,
    settings: Settings,
    user: User,
    device: ExaminerDevice,
    now: datetime,
    *,
    family_id: uuid.UUID,
) -> IssuedSession:
    access_ttl = timedelta(seconds=settings.examiner_access_ttl_seconds)
    refresh_ttl = timedelta(days=settings.examiner_refresh_ttl_days)
    access = new_token()
    refresh_token = new_token()
    db.add(
        ExaminerSession(
            user_id=user.id,
            device_id=device.id,
            family_id=family_id,
            access_token_hash=hash_token(access),
            access_expires_at=now + access_ttl,
            refresh_token_hash=hash_token(refresh_token),
            refresh_expires_at=now + refresh_ttl,
        )
    )
    await db.flush()
    return IssuedSession(
        user=user,
        access_token=access,
        refresh_token=refresh_token,
        expires_in=int(access_ttl.total_seconds()),
    )


async def _revoke_family(
    db: AsyncSession, family_id: uuid.UUID, now: datetime, *, reason: str
) -> None:
    await db.execute(
        update(ExaminerSession)
        .where(ExaminerSession.family_id == family_id, ExaminerSession.revoked_at.is_(None))
        .values(revoked_at=now, revoked_reason=reason)
    )

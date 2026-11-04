"""Argon2id password hashing.

Argon2id and not bcrypt: bcrypt silently truncates at 72 bytes, so a long
passphrase is weaker than it looks, and it has no memory cost, which is the
only parameter that actually hurts a GPU attacker.

Parameters are stated rather than left to the library default, because the
default is a decision and an unstated decision cannot be reviewed. These are
RFC 9106's low-memory profile: t=3, m=64 MiB, p=4. The memory figure matters
operationally -- 64 MiB is held for the duration of each hash, so concurrent
sign-ins cost memory on a Cloud Run instance sized in hundreds of megabytes.
At 30-50 users a year concurrency is effectively one.
"""

from __future__ import annotations

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

_hasher = PasswordHasher(
    time_cost=3,
    memory_cost=65_536,  # KiB, so 64 MiB
    parallelism=4,
    hash_len=32,
    salt_len=16,
)

# Verifying against this is how an unknown email costs the same as a known
# one. Without it, "no such user" returns in microseconds while a real user
# takes ~50 ms, and the difference enumerates the user table over HTTP.
_DUMMY_HASH = _hasher.hash("a password that is not anyone's")


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(hashed: str | None, password: str) -> bool:
    """Constant-ish work whether or not the account exists.

    Pass None for a user that was not found: the dummy hash is verified and
    False returned, so the timing is indistinguishable from a wrong password.
    """
    try:
        _hasher.verify(hashed if hashed is not None else _DUMMY_HASH, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False
    return hashed is not None


def needs_rehash(hashed: str) -> bool:
    """True when the stored hash predates the current parameters.

    Called after a successful verify, which is the only moment the plaintext
    is in hand to re-hash with. Raising the cost later is otherwise a change
    that applies to nobody who already has an account.
    """
    try:
        return _hasher.check_needs_rehash(hashed)
    except InvalidHashError:
        return True

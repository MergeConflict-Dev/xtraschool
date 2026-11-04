"""Opaque tokens for sessions and password resets.

Generated with `secrets`, stored as a SHA-256 digest, compared in constant
time. Three deliberate choices:

* **Opaque, not a JWT.** A JWT cannot be revoked without a server-side list,
  and the list is the thing doing the work -- so keep the list and drop the
  signature. Sign-out, device revoke and "reset my password" all have to
  revoke immediately.
* **Stored hashed.** A database dump, a backup on a laptop or a log line that
  caught a row then yields nothing usable. This is the same reasoning as for
  passwords, applied to the thing that stands in for one.
* **SHA-256, not Argon2.** These are 256 bits from a CSPRNG, so there is no
  guessable structure to slow an attacker down over; Argon2 here would add
  ~50 ms to every authenticated request and buy nothing.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets

TOKEN_BYTES = 32


def new_token() -> str:
    """A fresh 256-bit token, URL-safe so it survives an email client."""
    return secrets.token_urlsafe(TOKEN_BYTES)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def tokens_equal(a: str, b: str) -> bool:
    """Constant-time comparison, for the CSRF token the client echoes back."""
    return hmac.compare_digest(a, b)

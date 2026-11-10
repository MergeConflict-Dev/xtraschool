"""The two messages this product sends (SH-024).

An examiner's sign-in code and a portal password-reset link. Both are
rendered server-side as HTML *and* plain text, because a mail client that
cannot or will not show HTML must still show a usable message -- and for an
OTP, "usable" means the code is readable.

**No template engine.** Two templates, three interpolated values between
them, and every one escaped at the point of use. Adding Jinja2 would be a
dependency, a directory of files that lint and type-check cannot see into,
and a second place for a change to be made. The trade is that escaping is
this module's job rather than the engine's, so `_esc` is applied to every
value without exception and there is a test that a hostile name cannot
break out of the markup.

The content is constrained by what these messages are for:

* The OTP template states the code, that it lasts five minutes, and that
  nobody from ExtraSchool will ever ask for it. The last line is there
  because the attack on a six-digit code is not cryptographic -- it is a
  phone call to a teacher saying "read me the number".
* Neither message says anything about whether the account exists. Both are
  triggered by endpoints that answer the same way for an unknown address,
  and an email that says "you do not have an account" would undo that.
* Nothing is styled beyond what a plain mail client renders the same way.
  A contest is run from a school laptop, and a message that needs a
  stylesheet to be legible is a message that fails on the one morning it
  matters.
"""

from __future__ import annotations

from dataclasses import dataclass
from html import escape

#: Minutes an examiner's code is valid. Matches OTP_POLICY in the desktop
#: app's contract and the portal's own expiry, and is stated in the message
#: because a code with no stated lifetime is a code people retype at length.
OTP_MINUTES = 5
RESET_MINUTES = 30


@dataclass(frozen=True)
class Rendered:
    subject: str
    text: str
    html: str


def _esc(value: object) -> str:
    """Escapes for HTML, including quotes.

    Applied to every interpolated value without exception. The values here
    are a six-digit code, a person's name and a URL this service built, none
    of which look dangerous -- which is exactly why the rule has to be
    mechanical rather than considered case by case.
    """
    return escape(str(value), quote=True)


def _page(body: str) -> str:
    """One shell for both messages.

    Inline styles and a table-free layout, because mail clients are not
    browsers: `<style>` blocks are stripped by several of them and flexbox is
    not reliable anywhere. System fonts, so nothing is fetched.
    """
    return (
        '<!doctype html><html><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1"></head>'
        '<body style="margin:0;padding:24px;background:#f6f7f9;'
        "font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;"
        'color:#111827;line-height:1.5">'
        '<div style="max-width:520px;margin:0 auto;background:#ffffff;'
        'border:1px solid #e5e7eb;border-radius:12px;padding:28px">'
        f"{body}"
        '<p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e5e7eb;'
        'font-size:12px;color:#6b7280">ExtraSchool</p>'
        "</div></body></html>"
    )


def examiner_otp(*, code: str, name: str | None = None, minutes: int = OTP_MINUTES) -> Rendered:
    greeting = f"Hello {name}," if name else "Hello,"

    text = (
        f"{greeting}\n\n"
        f"Your ExtraSchool Spell Bee sign-in code is {code}\n\n"
        f"It expires in {minutes} minutes and can be used once.\n\n"
        "If you did not ask to sign in, you can ignore this message.\n"
        "Nobody from ExtraSchool will ever ask you for this code.\n"
    )

    html = _page(
        f'<p style="margin:0 0 16px">{_esc(greeting)}</p>'
        '<p style="margin:0 0 8px">Your Spell Bee sign-in code is</p>'
        '<p style="margin:0 0 16px;font-size:34px;font-weight:700;letter-spacing:6px;'
        f'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace">{_esc(code)}</p>'
        f'<p style="margin:0 0 16px;color:#4b5563">It expires in {minutes} minutes '
        "and can be used once.</p>"
        '<p style="margin:0;color:#4b5563">If you did not ask to sign in, you can ignore '
        "this message. <strong>Nobody from ExtraSchool will ever ask you for this "
        "code.</strong></p>"
    )

    return Rendered(subject="Your Spell Bee sign-in code", text=text, html=html)


def password_reset(*, link: str, name: str | None = None, minutes: int = RESET_MINUTES) -> Rendered:
    """`minutes` comes from PASSWORD_RESET_TTL_SECONDS, not a constant.

    A message that states a lifetime the server does not enforce is
    worse than one that states none: somebody opens the link at minute
    28 on the strength of it and finds it dead.
    """
    greeting = f"Hello {name}," if name else "Hello,"

    text = (
        f"{greeting}\n\n"
        "Use this link to set a new ExtraSchool password. It works once and "
        f"expires in {minutes} minutes.\n\n"
        f"{link}\n\n"
        "If you did not ask for this you can ignore it -- your password has not "
        "changed. Nobody from ExtraSchool will ever ask you for it.\n"
    )

    html = _page(
        f'<p style="margin:0 0 16px">{_esc(greeting)}</p>'
        '<p style="margin:0 0 16px">Use this link to set a new ExtraSchool password. '
        "It works once.</p>"
        f'<p style="margin:0 0 20px"><a href="{_esc(link)}" '
        'style="display:inline-block;padding:11px 18px;background:#4f46e5;color:#ffffff;'
        'text-decoration:none;border-radius:8px;font-weight:600">Choose a new password</a></p>'
        f'<p style="margin:0 0 16px;color:#4b5563">It expires in {minutes} minutes. '
        "If the button does not work, copy this address into your browser:</p>"
        # The URL in full as well as behind the button: a mail client that
        # strips links leaves a button that goes nowhere, and the person is
        # locked out with no way to tell why.
        f'<p style="margin:0 0 16px;font-size:13px;word-break:break-all;color:#4b5563">'
        f"{_esc(link)}</p>"
        '<p style="margin:0;color:#4b5563">If you did not ask for this you can ignore it '
        "&mdash; your password has not changed.</p>"
    )

    return Rendered(subject="Set a new ExtraSchool password", text=text, html=html)


#: name -> renderer. The name travels in the task payload, so it is part of
#: the contract: renaming one strands every message already queued.
TEMPLATES = {
    "examiner_otp": examiner_otp,
    "password_reset": password_reset,
}


def render(template: str, context: dict[str, object]) -> Rendered:
    renderer = TEMPLATES.get(template)
    if renderer is None:
        raise KeyError(f"no email template named {template!r}")
    return renderer(**context)  # type: ignore[arg-type]


__all__ = ["OTP_MINUTES", "RESET_MINUTES", "TEMPLATES", "Rendered", "render"]

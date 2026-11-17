"""Response headers that tell a browser what it may do with an answer.

The portal gets its own set from Firebase Hosting (apps/web/firebase.json),
which is where the policy that matters lives: that is the origin running the
JavaScript. These are the API's, and they exist because the API is reachable
on its own Cloud Run URL as well as through the Hosting rewrite -- so a
browser can be pointed at a JSON response directly, and the headers Hosting
would have added are not there.

Nothing here replaces an authorization check. These close the gap between "an
answer was correct" and "a browser did something stupid with it".
"""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Iterable

from fastapi import Request, Response
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.types import ASGIApp

#: The API answers with JSON and with spreadsheets. It renders nothing, loads
#: nothing and is framed by nothing, so everything is denied and no exception
#: is carved out. `frame-ancestors` is the one that does real work: a 404 or a
#: problem document is still HTML in a browser's eyes.
API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"

#: `nosniff` matters most for the Excel export: without it a browser is free
#: to disagree with Content-Type and decide a download is something it should
#: render instead.
STATIC_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
}

#: One year, matching the portal's. No `preload`: that is a submission to a
#: list baked into browsers, and it should be made once for the real domain
#: rather than implied by a header on a *.run.app URL.
HSTS = "max-age=31536000; includeSubDomains"


def headers_for_error_responses() -> dict[str, str]:
    """The same headers, for a response this middleware will never see.

    Starlette's ServerErrorMiddleware sits outside every middleware the
    application adds -- it has to, or a crash in one of them would have
    nowhere to go. So the 500 produced when a handler raises is written above
    this class and leaves without any of its headers, which is the one
    response where "something has gone wrong" is already established.

    `problem_response` in errors.py merges these in, so a problem document is
    the same whichever layer built it. Not HSTS: that belongs to the
    connection rather than the body, every other response on it carries one,
    and reaching for settings from an error path is how error paths acquire
    their own bugs.
    """
    return {**STATIC_HEADERS, "Content-Security-Policy": API_CSP, "Cache-Control": "no-store"}


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Add the headers above to every response that passes through it.

    Added last in create_app so that it is the outermost of the application's
    own middleware: Starlette inserts each new one at the front of the stack,
    so the last registered is the first to see a response on the way out.
    That placement is the point -- a CORS preflight and a 404 are responses
    too, and they are the ones a reader would forget to cover by hand.

    One response still escapes it: the 500 Starlette writes when a handler
    raises, which is produced further out still -- see
    `headers_for_error_responses` above.
    """

    def __init__(
        self,
        app: ASGIApp,
        *,
        hsts: bool,
        csp_exempt: Iterable[str] = (),
    ) -> None:
        super().__init__(app)
        self._hsts = hsts
        #: Swagger UI loads its script and stylesheet from a CDN, so the
        #: policy above would leave an empty page. The docs are off in
        #: production (main.py sets docs_url to None), so this exemption
        #: covers local and staging only.
        self._csp_exempt = frozenset(path for path in csp_exempt if path)

    async def dispatch(
        self, request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        response = await call_next(request)

        for key, value in STATIC_HEADERS.items():
            response.headers.setdefault(key, value)

        # Only where there is TLS to insist on. Sending this from a local
        # server would pin http://localhost to https for a year, in the
        # developer's browser, for every project they have on that port.
        if self._hsts:
            response.headers.setdefault("Strict-Transport-Security", HSTS)

        if request.url.path not in self._csp_exempt:
            response.headers.setdefault("Content-Security-Policy", API_CSP)

        # Authenticated answers about children, by default. A handler that
        # means something else sets its own and keeps it.
        response.headers.setdefault("Cache-Control", "no-store")

        return response

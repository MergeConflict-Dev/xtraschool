#!/usr/bin/env python3
"""Prove the signed-URL path works, against the real bucket (SH-017).

    make storage-check

The unit tests cover our half -- which key, which method, how long. They
cannot answer the questions that actually break: may this account sign at
all, does the signature verify, does the bucket's CORS let a browser do it,
and is the content-type binding real or just an argument we pass.

So this does a round trip. It signs an upload, uploads, signs a download,
reads it back, checks the bytes match, tries one upload the signature should
refuse, and cleans up after itself.

It uses the same code the API uses and the same .env the API reads, which is
the point -- a check that builds its own client proves only that the check
works.
"""

from __future__ import annotations

import urllib.error
import urllib.request
from dataclasses import dataclass
from uuid import uuid4

GREEN, RED, DIM, RESET = "\033[32m", "\033[31m", "\033[2m", "\033[0m"
OK, FAIL = f"{GREEN}ok{RESET}", f"{RED}FAIL{RESET}"

#: A one-pixel PNG. Small enough to be free, and a real image rather than
#: text pretending to be one -- the bucket does not care, but a future
#: version of this check that asks intake to look at the file will.
PIXEL = bytes.fromhex(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4"
    "890000000d49444154789c6360000002000100ffff03000006000557bfabd400"
    "00000049454e44ae426082"
)


@dataclass(frozen=True)
class Response:
    status: int
    body: bytes


def ok(label: str, detail: str = "") -> None:
    print(f"  [{OK}]   {label}{f'  {DIM}{detail}{RESET}' if detail else ''}")


def fail(label: str, detail: str, fix: str = "") -> None:
    print(f"  [{FAIL}] {label}  {DIM}{detail}{RESET}")
    if fix:
        print(f"         {DIM}fix: {fix}{RESET}")


def call(url: str, *, method: str, body: bytes | None = None, **headers: str) -> Response:
    """One plain HTTP call, without raising on 4xx.

    urllib rather than httpx on purpose: the browser will not be using our
    client library either, and a signed URL that only works through one HTTP
    stack is a signed URL that does not work.
    """
    # The URL comes from our own signer, not from input. S310 is about
    # file:// and custom schemes reaching urlopen from somewhere untrusted.
    request = urllib.request.Request(  # noqa: S310
        url, data=body, method=method, headers=headers
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:  # noqa: S310
            return Response(int(response.status), response.read())
    except urllib.error.HTTPError as error:
        return Response(int(error.code), error.read())


def main() -> int:
    print("\nStorage (SH-017)\n")

    try:
        from extraschool_api.services.storage import build_object_store, entry_key
        from extraschool_api.settings import get_settings
    except ImportError as error:  # pragma: no cover - a broken checkout
        fail("import the API", str(error), "uv sync")
        return 1

    try:
        settings = get_settings()
    except Exception as error:
        fail(".env is complete", str(error).splitlines()[0], "cp .env.example .env")
        return 1

    if not settings.gcs_bucket:
        fail("GCS_BUCKET is set", "empty", "set it in .env — see .env.example")
        return 1
    ok("configuration", f"{settings.gcs_bucket} as {settings.gcs_signer_service_account or 'ADC'}")

    try:
        store = build_object_store(settings)
    except Exception as error:
        fail(
            "credentials",
            str(error).splitlines()[0],
            "gcloud auth application-default login",
        )
        return 1
    ok("credentials")

    key = entry_key(uuid4(), uuid4(), uuid4(), variant="original", content_type="image/png")

    # --- sign and upload --------------------------------------------------
    try:
        upload = store.upload_url(key, content_type="image/png")
    except Exception as error:
        # Almost always the token rather than the signature: ADC expires and
        # refreshing it needs a browser, which this script cannot open.
        fail(
            "sign an upload",
            str(error).splitlines()[0],
            "gcloud auth application-default login",
        )
        return 1
    ok("sign an upload", f"expires {upload.expires_at:%H:%M:%S} UTC")

    response = call(upload.url, method="PUT", body=PIXEL, **upload.required_headers)
    if response.status != 200:
        fail("upload", f"HTTP {response.status}", "check the account's role on the bucket")
        print(f"\n{DIM}{response.body[:600].decode(errors='replace')}{RESET}")
        return 1
    ok("upload", f"{len(PIXEL)} bytes")

    # --- the binding is real ---------------------------------------------
    # Signed for image/png, sent as text/html. If this succeeds, the content
    # type is decoration and anyone holding an upload URL can store a page.
    wrong = call(upload.url, method="PUT", body=b"<h1>hello</h1>", **{"Content-Type": "text/html"})
    if wrong.status == 200:
        fail("the content type is signed over", "a text/html PUT was accepted")
        return 1
    ok("the content type is signed over", f"text/html refused with {wrong.status}")

    # --- sign and download ------------------------------------------------
    download = store.download_url(key)
    response = call(download.url, method="GET")
    if response.status != 200:
        fail("download", f"HTTP {response.status}")
        return 1
    if response.body != PIXEL:
        fail("download", "the bytes that came back are not the bytes that went up")
        return 1
    ok("download", "bytes match")

    named = store.download_url(key, download_as="Class 3 results.png")
    if call(named.url, method="GET").status != 200:
        fail("download with a filename", "the disposition broke the signature")
        return 1
    ok("download with a filename")

    # --- clean up ---------------------------------------------------------
    try:
        store.bucket.blob(key).delete()  # type: ignore[attr-defined]
        ok("delete", key)
    except Exception as error:
        # Not a failure. Signing does not imply object admin, and the dev
        # bucket ages its own objects out.
        print(f"  [{DIM}--{RESET}]   left behind  {DIM}{key}: {error}{RESET}")

    print(f"\n{GREEN}Storage is working.{RESET}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

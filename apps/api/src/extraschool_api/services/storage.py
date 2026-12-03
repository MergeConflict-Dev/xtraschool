"""Object storage, reached only by signed URL (SH-017).

The API never carries image bytes. A browser asks for a URL, uploads
straight to Cloud Storage, and tells the API when it is done; downloads work
the same way in reverse. At twenty thousand sheets a night the alternative --
proxying every file through Cloud Run -- pays for the bandwidth twice, holds
large bodies in a container with a request timeout, and scales the API for
traffic that is really just file transfer.

So this module hands out capabilities, and that is the whole of its job:

    a URL that works for five minutes, for exactly one object,
    at exactly one path, for exactly one method and content type

Two things follow from "capability", and both shape the code below.

**Keys are built, never accepted.** Every key comes from one of the builders
here, from typed ids. There is no function that takes a path from a caller,
because a signed URL for a caller-supplied path is a signed URL for
`../../somebody-elses-evaluation`. Traversal is not validated against; it is
unrepresentable.

**Signing needs no key file.** The account signs blobs as itself through the
IAM Credentials API, which is what makes the repository's "no service-account
keys" rule possible for presigned URLs at all. The grant is in
infra/terraform/env/main.tf and ADR 0004 is why it matters.

What a signed PUT cannot do is limit how many bytes arrive -- that needs a
POST policy document, which browsers upload very differently. The size cap
therefore belongs to the intake job (PT-012), which is also where the file is
first opened and found to be a 4 GB zip rather than a photograph.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal, Protocol
from uuid import UUID

import structlog

from extraschool_api.settings import Settings

log = structlog.get_logger()

# ------------------------------------------------------------- the key scheme

#: What a browser may upload, and the extension each one gets.
#:
#: An allowlist, and the extension comes from it rather than from the
#: filename: a key ending `.jpg` that holds `text/html` is a stored XSS
#: waiting for somebody to serve the bucket from a real origin one day.
#: HEIC is absent deliberately -- iPhones send it, nothing server-side here
#: decodes it yet, and accepting an upload that intake will reject is worse
#: than refusing it at the gate.
UPLOAD_CONTENT_TYPES: dict[str, str] = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    # PT-012: the client's scanner produces one PDF per batch.
    "application/pdf": "pdf",
}

#: The three copies of one answer sheet. `original` is what the school sent
#: and is never served to a browser; `scoring` is the 1024px copy the model
#: and the human reviewer see; `thumb` is 320px for lists.
Variant = Literal["original", "scoring", "thumb"]

ExportFormat = Literal["xlsx", "pdf"]

_EXPORT_CONTENT_TYPES: dict[str, str] = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "pdf": "application/pdf",
}

#: sha256, lowercase hex. Fixed shape because it lands in a path.
_HASH = re.compile(r"^[0-9a-f]{64}$")

#: What `delete_prefix` will act on: one contest's directory and nothing
#: wider. Checked against the builder's output, not instead of it.
_DELETABLE_PREFIX = re.compile(r"^evaluations/[0-9a-f-]{36}/$")

#: Objects per delete call. Each is still a request to Google; the chunk only
#: bounds how much is held in memory between listing and deleting.
_DELETE_CHUNK = 500

#: Content-Disposition is a header, and a filename with a quote or a newline
#: in it is a header injection. Anything outside this is replaced.
_UNSAFE_IN_FILENAME = re.compile(r"[^A-Za-z0-9._ -]")


class UnsupportedContentType(ValueError):
    """Asked to sign an upload for something the platform will not accept."""


def entry_key(
    evaluation_id: UUID,
    folder_id: UUID,
    entry_id: UUID,
    *,
    variant: Variant,
    content_type: str,
) -> str:
    """`evaluations/{id}/folders/{id}/entries/{id}/{variant}.{ext}`.

    Hierarchical rather than flat, because the paths are also the unit of
    deletion: SH-008 has to delete one evaluation's data, and a prefix delete
    is a thing the storage API can do. A flat key space would mean a database
    query and twenty thousand individual deletes.
    """
    extension = UPLOAD_CONTENT_TYPES.get(content_type)
    if extension is None:
        raise UnsupportedContentType(
            f"{content_type!r} is not an accepted upload type; "
            f"expected one of {', '.join(sorted(UPLOAD_CONTENT_TYPES))}"
        )
    return (
        f"evaluations/{evaluation_id}/folders/{folder_id}/entries/{entry_id}/{variant}.{extension}"
    )


def batch_source_key(evaluation_id: UUID, batch_id: UUID) -> str:
    """`evaluations/{id}/batches/{id}/source.pdf` -- the PDF as uploaded (PT-012)."""
    return f"evaluations/{evaluation_id}/batches/{batch_id}/source.pdf"


def batch_page_key(
    evaluation_id: UUID, batch_id: UUID, page_number: int, *, thumb: bool = False
) -> str:
    """`evaluations/{id}/batches/{id}/pages/0001.jpg`, or `0001-thumb.jpg`.

    Under the batch rather than the entry: a page is stored before anybody
    knows whose it is, and reconcile may move it between entries later. The
    number is zero-padded so a listing sorts in scan order.
    """
    suffix = "-thumb" if thumb else ""
    return f"evaluations/{evaluation_id}/batches/{batch_id}/pages/{page_number:04}{suffix}.jpg"


def word_audio_key(word_id: UUID, text_hash: str) -> str:
    """`words/{id}/{hash}.mp3`.

    Keyed by the hash of the text that was spoken, not by the word id alone,
    so correcting a word's spelling cannot leave the old pronunciation
    cached under the same name. Regeneration writes a new object and the old
    one ages out.

    ADR 0010 took this off the examiner app's path -- the laptop speaks with
    Piper and needs no network. The scheme stays because the acceptance names
    it and PT-039 would use it if the decision is ever revisited.
    """
    if not _HASH.match(text_hash):
        raise ValueError("text_hash must be lowercase sha256 hex")
    return f"words/{word_id}/{text_hash}.mp3"


def export_key(evaluation_id: UUID, export_id: UUID, *, fmt: ExportFormat) -> str:
    """`evaluations/{id}/exports/{id}.{xlsx|pdf}`.

    Under the evaluation rather than in an exports/ root, so that deleting an
    evaluation takes its exports with it. An export is a copy of exactly the
    data the retention policy is about.
    """
    if fmt not in _EXPORT_CONTENT_TYPES:
        raise UnsupportedContentType(f"{fmt!r} is not an export format")
    return f"evaluations/{evaluation_id}/exports/{export_id}.{fmt}"


def evaluation_prefix(evaluation_id: UUID) -> str:
    """`evaluations/{id}/` -- every object one contest owns, and nothing else.

    Its entries, its scanned batches and their pages, its exports: the key
    scheme above puts all of them under this, which is what lets deleting a
    contest be one prefix delete. The trailing slash is load-bearing -- without
    it the prefix for one uuid would also be the start of no other, but only
    by luck of uuids being fixed-length.
    """
    return f"evaluations/{evaluation_id}/"


def export_content_type(fmt: ExportFormat) -> str:
    return _EXPORT_CONTENT_TYPES[fmt]


def safe_filename(name: str) -> str:
    """A filename safe to put inside a Content-Disposition header."""
    cleaned = _UNSAFE_IN_FILENAME.sub("_", name).strip() or "download"
    return cleaned[:120]


# ------------------------------------------------------------------- the port


@dataclass(frozen=True)
class SignedUrl:
    url: str
    expires_at: datetime
    #: Headers the caller *must* send, or the signature will not match and
    #: the request is refused. Returned rather than documented, because the
    #: portal has to set them and a comment in a Python file is not where
    #: anyone writing the fetch call will look.
    required_headers: dict[str, str]


class ObjectStore(Protocol):
    def upload_url(self, key: str, *, content_type: str) -> SignedUrl:
        """A URL that accepts one PUT of one object, briefly."""
        ...

    def download_url(self, key: str, *, download_as: str | None = None) -> SignedUrl:
        """A URL that serves one object, briefly."""
        ...

    def size(self, key: str) -> int | None:
        """The object's size in bytes, or None if there is no such object."""
        ...

    def read(self, key: str) -> bytes:
        """The whole object. For server-side work on an upload (PT-012)."""
        ...

    def write(self, key: str, data: bytes, *, content_type: str) -> None:
        """Store an object the server made, such as a page image."""
        ...

    def delete_prefix(self, prefix: str) -> int:
        """Delete every object under `prefix`; how many went.

        Only ever given a prefix from a builder here (`evaluation_prefix`),
        for the same reason keys are never accepted from a caller. Objects
        already gone are not an error, so a retried delete finishes the job.
        """
        ...


# ------------------------------------------------- what we use from the client


class _Blob(Protocol):
    size: int | None

    def generate_signed_url(self, **kwargs: Any) -> str: ...
    def exists(self) -> bool: ...
    def reload(self) -> None: ...
    def download_as_bytes(self) -> bytes: ...
    def upload_from_string(self, data: bytes, content_type: str) -> None: ...


class _Bucket(Protocol):
    def blob(self, name: str) -> _Blob: ...
    def list_blobs(self, *, prefix: str) -> Iterable[_Blob]: ...
    def delete_blobs(self, blobs: list[_Blob], *, on_error: Callable[[_Blob], None]) -> None: ...


class _TokenSource(Protocol):
    def __call__(self) -> str: ...


# ---------------------------------------------------------------- the adapter


@dataclass
class GcsObjectStore:
    """Signs URLs for one bucket, as one service account.

    Constructed from settings by `from_settings`; the fields are separate so
    that a test can pass a bucket that records calls instead of reaching
    Google. The seam is where it belongs -- discovering credentials and a
    bucket is the part that genuinely differs between a laptop, a test and
    Cloud Run. Everything below `upload_url` is the same code everywhere.
    """

    settings: Settings
    bucket: _Bucket
    #: The identity the signature is made as. Never a key.
    signer_email: str
    #: Called per signature. An access token lasts an hour and the process
    #: can outlive one, so this re-reads rather than closing over a string.
    access_token: _TokenSource

    @classmethod
    def from_settings(cls, settings: Settings, *, bucket_name: str | None = None) -> GcsObjectStore:
        """`bucket_name` overrides GCS_BUCKET, for the word-audio bucket.

        One adapter per bucket rather than one adapter that knows about two:
        everything below this line -- signing, reading, writing -- is about
        "the bucket", and a field that sometimes means a different one is
        how an answer sheet ends up written somewhere public.
        """
        name = bucket_name if bucket_name is not None else settings.gcs_bucket
        missing = [
            label
            for label, value in (
                ("GOOGLE_CLOUD_PROJECT", settings.google_cloud_project),
                ("GCS_BUCKET", name),
            )
            if not value
        ]
        if missing:
            # At construction, like the Cloud Tasks client, and for the same
            # reason: a deploy missing one of these should fail while
            # somebody is watching it.
            raise RuntimeError(f"object storage needs: {', '.join(missing)}")

        import google.auth
        import google.auth.transport.requests
        from google.cloud import storage

        try:
            credentials, _ = google.auth.default(
                scopes=["https://www.googleapis.com/auth/cloud-platform"]
            )
        except google.auth.exceptions.DefaultCredentialsError as error:
            # Re-raised as something a developer can act on. The library's
            # own message is a paragraph about four discovery mechanisms, and
            # on Cloud Run this cannot happen at all.
            raise RuntimeError(
                "No Google credentials. Run `gcloud auth application-default "
                "login`, or see docs/ONBOARDING.md."
            ) from error
        request = google.auth.transport.requests.Request()

        def token() -> str:
            if not credentials.valid:
                credentials.refresh(request)
            return str(credentials.token)

        # The runtime account on Cloud Run has an email of its own; a
        # developer signed in as themselves does not, which is why the
        # setting exists and why the message says what to do about it.
        email = settings.gcs_signer_service_account or getattr(
            credentials, "service_account_email", ""
        )
        if not email:
            raise RuntimeError(
                "No service account to sign storage URLs as. Set "
                "GCS_SIGNER_SERVICE_ACCOUNT to the account you hold "
                "roles/iam.serviceAccountTokenCreator on, or sign in with "
                "`gcloud auth application-default login "
                "--impersonate-service-account=<it>`."
            )

        client = storage.Client(project=settings.google_cloud_project, credentials=credentials)
        return cls(
            settings=settings,
            bucket=client.bucket(name),
            signer_email=email,
            access_token=token,
        )

    def _sign(
        self,
        key: str,
        *,
        method: str,
        ttl_seconds: int,
        content_type: str | None = None,
        response_disposition: str | None = None,
    ) -> SignedUrl:
        # v4 explicitly. v2 signatures are still accepted by Google and are
        # still the library's default in some paths; v4 is the current scheme
        # and the only one with a documented maximum lifetime.
        #
        # service_account_email together with access_token is what sends the
        # signature through the IAM Credentials API instead of looking for a
        # private key on disk. Drop either and the library starts hunting for
        # a key file, which is the thing this project does not have.
        #
        # That also makes every signature a network round trip to
        # iamcredentials.googleapis.com. Fine for an upload; worth knowing
        # before a screen signs a URL per thumbnail. When PT-014 lists a
        # folder of answer sheets, sign in one batch and hand the page a
        # list -- do not call this in a loop over rows.
        expiration = timedelta(seconds=ttl_seconds)
        url = self.bucket.blob(key).generate_signed_url(
            version="v4",
            expiration=expiration,
            method=method,
            content_type=content_type,
            response_disposition=response_disposition,
            service_account_email=self.signer_email,
            access_token=self.access_token(),
        )
        log.info("signed_url", key=key, method=method, ttl_seconds=ttl_seconds)
        return SignedUrl(
            url=url,
            expires_at=datetime.now(UTC) + expiration,
            required_headers={"Content-Type": content_type} if content_type else {},
        )

    def upload_url(self, key: str, *, content_type: str) -> SignedUrl:
        """Bound to the content type, so the uploader cannot change its mind.

        Without that binding the signature covers the path and the method and
        nothing else, and whoever holds the URL can store an HTML document at
        a key the rest of the system believes is a photograph.
        """
        if content_type not in UPLOAD_CONTENT_TYPES:
            raise UnsupportedContentType(f"{content_type!r} is not an accepted upload type")
        return self._sign(
            key,
            method="PUT",
            ttl_seconds=self.settings.signed_url_upload_ttl_seconds,
            content_type=content_type,
        )

    def download_url(self, key: str, *, download_as: str | None = None) -> SignedUrl:
        disposition = (
            f'attachment; filename="{safe_filename(download_as)}"' if download_as else None
        )
        return self._sign(
            key,
            method="GET",
            ttl_seconds=self.settings.signed_url_download_ttl_seconds,
            response_disposition=disposition,
        )

    def size(self, key: str) -> int | None:
        blob = self.bucket.blob(key)
        if not blob.exists():
            return None
        blob.reload()
        return blob.size

    def read(self, key: str) -> bytes:
        return self.bucket.blob(key).download_as_bytes()

    def write(self, key: str, data: bytes, *, content_type: str) -> None:
        self.bucket.blob(key).upload_from_string(data, content_type=content_type)

    def delete_prefix(self, prefix: str) -> int:
        # A prefix that is not a directory -- "", "evaluations/", a key
        # missing its slash -- would reach far more than one contest. Refused
        # here as well as never built, because this one cannot be taken back.
        if not _DELETABLE_PREFIX.match(prefix):
            raise ValueError(f"refusing to delete under {prefix!r}")
        deleted = 0
        chunk: list[_Blob] = []

        def gone(_blob: _Blob) -> None:
            """Already deleted, by a retry or by hand: that is the goal anyway."""

        for blob in self.bucket.list_blobs(prefix=prefix):
            chunk.append(blob)
            if len(chunk) >= _DELETE_CHUNK:
                self.bucket.delete_blobs(chunk, on_error=gone)
                deleted += len(chunk)
                chunk = []
        if chunk:
            self.bucket.delete_blobs(chunk, on_error=gone)
            deleted += len(chunk)
        log.info("objects_deleted", prefix=prefix, count=deleted)
        return deleted


def word_audio_base_url(settings: Settings) -> str | None:
    """Where word recordings are served from, or None while still signed.

    None is not a failure. It means GCS_WORDS_BUCKET has not been set in this
    environment yet, and the sync signs against the private bucket as it
    always did. The two paths coexist so that the code can deploy before the
    bucket exists -- which it must, because production infrastructure is
    applied by hand and the deploy pipeline will not wait for it.
    """
    if not settings.gcs_words_bucket:
        return None
    return f"https://storage.googleapis.com/{settings.gcs_words_bucket}"


def word_audio_url(settings: Settings, key: str) -> str | None:
    """The URL for one recording, built rather than signed.

    No network, no IAM, no expiry. This is the whole point: the signature it
    replaces cost a round trip each, and a full word list is 12,485 of them.

    What keeps it from being a public index of the word bank is the key --
    `words/{word_id}/{sha256 of the text}.mp3`. The hash is computable by
    anyone who already knows the word; the word id is a UUID that only the
    authenticated API hands out. Reading one recording therefore requires
    already knowing which word it belongs to, and the bucket grants no
    listing, so there is nothing to enumerate.
    """
    base = word_audio_base_url(settings)
    return f"{base}/{key}" if base else None


def build_word_audio_store(settings: Settings) -> ObjectStore:
    """Where generated recordings are written.

    Falls back to the private bucket until the public one is provisioned, so
    that a backfill run in either state writes somewhere the sync will then
    look for it.
    """
    return GcsObjectStore.from_settings(
        settings, bucket_name=settings.gcs_words_bucket or settings.gcs_bucket
    )


def build_object_store(settings: Settings) -> ObjectStore:
    """One adapter, deliberately.

    There is no local stand-in. DEVELOPMENT.md 2.3 settles this: local
    development uses a real bucket so that signed URLs, IAM and CORS are
    exercised from the first day rather than the week before a release. A
    fake object store is the kind that answers every question correctly
    except the ones that matter -- whether the signature verifies, whether
    the browser's preflight passes, whether the account may sign at all.
    """
    return GcsObjectStore.from_settings(settings)


__all__ = [
    "UPLOAD_CONTENT_TYPES",
    "ExportFormat",
    "GcsObjectStore",
    "ObjectStore",
    "SignedUrl",
    "UnsupportedContentType",
    "Variant",
    "batch_page_key",
    "batch_source_key",
    "build_object_store",
    "build_word_audio_store",
    "entry_key",
    "evaluation_prefix",
    "export_content_type",
    "export_key",
    "safe_filename",
    "word_audio_base_url",
    "word_audio_key",
    "word_audio_url",
]

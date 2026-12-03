"""SH-017. Signed URLs, and the key scheme they point at.

Nothing here reaches Google. What is worth testing is our half -- which path
a thing lands at, how long the URL lives, and what the signature is bound to
-- and all of that is decided before the library is called. Whether the
signature itself verifies is Google's problem, and is checked for real by
infra/scripts/storage_check.py against a live bucket.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any
from uuid import UUID, uuid4

import pytest

from extraschool_api.api.deps import object_store
from extraschool_api.main import create_app
from extraschool_api.services.storage import (
    GcsObjectStore,
    UnsupportedContentType,
    entry_key,
    evaluation_prefix,
    export_key,
    safe_filename,
    word_audio_key,
)
from extraschool_api.settings import Settings

HASH = "a" * 64


# ------------------------------------------------------------ a bucket that
# records instead of signing


@dataclass
class RecordingBlob:
    name: str
    calls: list[dict[str, Any]]

    def generate_signed_url(self, **kwargs: Any) -> str:
        self.calls.append({"key": self.name, **kwargs})
        return f"https://storage.example/{self.name}?x-goog-signature=stub"


@dataclass
class RecordingBucket:
    calls: list[dict[str, Any]] = field(default_factory=list)

    def blob(self, name: str) -> RecordingBlob:
        return RecordingBlob(name, self.calls)


@dataclass
class CountingToken:
    issued: int = 0

    def __call__(self) -> str:
        self.issued += 1
        return f"token-{self.issued}"


def make_store(settings: Settings) -> tuple[GcsObjectStore, RecordingBucket, CountingToken]:
    bucket, token = RecordingBucket(), CountingToken()
    store = GcsObjectStore(
        settings=settings,
        bucket=bucket,
        signer_email="es-staging-api@example.iam.gserviceaccount.com",
        access_token=token,
    )
    return store, bucket, token


# ---------------------------------------------------------------- key scheme


class TestKeys:
    def test_an_entry_lands_under_its_evaluation_and_folder(self) -> None:
        evaluation, folder, entry = uuid4(), uuid4(), uuid4()
        key = entry_key(evaluation, folder, entry, variant="original", content_type="image/jpeg")
        assert key == (f"evaluations/{evaluation}/folders/{folder}/entries/{entry}/original.jpg")

    @pytest.mark.parametrize(
        ("content_type", "extension"),
        [("image/jpeg", "jpg"), ("image/png", "png"), ("image/webp", "webp")],
    )
    def test_the_extension_comes_from_the_content_type(
        self, content_type: str, extension: str
    ) -> None:
        """Not from a filename. A key ending .jpg that holds text/html is a
        stored XSS the day anyone serves the bucket from a real origin."""
        key = entry_key(uuid4(), uuid4(), uuid4(), variant="scoring", content_type=content_type)
        assert key.endswith(f"/scoring.{extension}")

    def test_an_unaccepted_type_is_refused_before_a_path_exists(self) -> None:
        with pytest.raises(UnsupportedContentType) as raised:
            entry_key(uuid4(), uuid4(), uuid4(), variant="original", content_type="text/html")
        # The message lists what would have worked; a bare "unsupported" sends
        # whoever hit it reading source.
        assert "image/jpeg" in str(raised.value)

    def test_word_audio_is_keyed_by_what_was_spoken(self) -> None:
        word = uuid4()
        assert word_audio_key(word, HASH) == f"words/{word}/{HASH}.mp3"

    @pytest.mark.parametrize("bad", ["A" * 64, "abc", "", "../../etc/passwd", "a" * 63])
    def test_a_hash_that_is_not_one_is_refused(self, bad: str) -> None:
        with pytest.raises(ValueError):
            word_audio_key(uuid4(), bad)

    def test_an_export_lives_under_the_evaluation_it_is_a_copy_of(self) -> None:
        evaluation, export = uuid4(), uuid4()
        assert export_key(evaluation, export, fmt="xlsx") == (
            f"evaluations/{evaluation}/exports/{export}.xlsx"
        )

    def test_an_unknown_export_format_is_refused(self) -> None:
        with pytest.raises(UnsupportedContentType):
            export_key(uuid4(), uuid4(), fmt="docx")  # type: ignore[arg-type]

    @pytest.mark.parametrize(
        "builder",
        [
            lambda: entry_key(uuid4(), uuid4(), uuid4(), variant="thumb", content_type="image/png"),
            lambda: word_audio_key(uuid4(), HASH),
            lambda: export_key(uuid4(), uuid4(), fmt="pdf"),
        ],
    )
    def test_no_builder_can_produce_a_key_that_escapes_its_prefix(self, builder: Any) -> None:
        """The real guard is that every segment is a UUID rather than
        caller text, so traversal is unrepresentable rather than filtered.
        This is the assertion that says so out loud."""
        key = builder()
        assert ".." not in key
        assert not key.startswith("/")
        assert re.fullmatch(r"[A-Za-z0-9/._-]+", key)

    def test_a_uuid_is_the_only_thing_an_id_can_be(self) -> None:
        with pytest.raises(ValueError):
            UUID("../../somebody-elses-evaluation")


class TestFilenames:
    @pytest.mark.parametrize(
        ("given", "expected"),
        [
            ('results".xlsx', "results_.xlsx"),
            ("a\r\nX-Evil: 1", "a__X-Evil_ 1"),
            ("", "download"),
            ("Class 3 results.xlsx", "Class 3 results.xlsx"),
        ],
    )
    def test_a_filename_cannot_inject_a_header(self, given: str, expected: str) -> None:
        assert safe_filename(given) == expected

    def test_a_very_long_name_is_cut(self) -> None:
        assert len(safe_filename("x" * 500)) == 120


# ------------------------------------------------------------------ deleting


@dataclass
class ListedBlob:
    name: str


@dataclass
class DeletingBucket:
    """Lists by prefix and deletes, from a set of names."""

    names: set[str]
    calls: int = 0

    def blob(self, name: str) -> ListedBlob:
        return ListedBlob(name)

    def list_blobs(self, *, prefix: str) -> list[ListedBlob]:
        return [ListedBlob(name) for name in sorted(self.names) if name.startswith(prefix)]

    def delete_blobs(self, blobs: list[ListedBlob], *, on_error: Any) -> None:
        self.calls += 1
        for blob in blobs:
            if blob.name in self.names:
                self.names.remove(blob.name)
            else:
                on_error(blob)


class TestDeletingAContestsFiles:
    def _store(self, settings: Settings, names: set[str]) -> tuple[GcsObjectStore, DeletingBucket]:
        bucket = DeletingBucket(names)
        store = GcsObjectStore(
            settings=settings,
            bucket=bucket,
            signer_email="es-staging-api@example.iam.gserviceaccount.com",
            access_token=CountingToken(),
        )
        return store, bucket

    def test_it_deletes_one_contest_and_nothing_else(self, settings: Settings) -> None:
        mine, theirs = uuid4(), uuid4()
        names = {
            entry_key(mine, uuid4(), uuid4(), variant="original", content_type="image/png"),
            export_key(mine, uuid4(), fmt="xlsx"),
            f"evaluations/{mine}/batches/{uuid4()}/source.pdf",
            export_key(theirs, uuid4(), fmt="pdf"),
            f"words/{uuid4()}/{HASH}.mp3",
        }
        store, bucket = self._store(settings, set(names))

        assert store.delete_prefix(evaluation_prefix(mine)) == 3
        assert all(str(mine) not in name for name in bucket.names)
        assert len(bucket.names) == 2
        # Run again, as a retried task would: nothing left, nothing wrong.
        assert store.delete_prefix(evaluation_prefix(mine)) == 0

    def test_it_deletes_in_chunks(self, settings: Settings) -> None:
        contest = uuid4()
        names = {f"evaluations/{contest}/batches/b/pages/{n:04}.jpg" for n in range(1, 1201)}
        store, bucket = self._store(settings, names)
        assert store.delete_prefix(evaluation_prefix(contest)) == 1200
        assert bucket.calls == 3
        assert bucket.names == set()

    @pytest.mark.parametrize(
        "prefix",
        ["", "evaluations/", "words/", f"evaluations/{UUID(int=1)}", "evaluations/../"],
    )
    def test_it_refuses_anything_wider_than_one_contest(
        self, settings: Settings, prefix: str
    ) -> None:
        store, bucket = self._store(settings, {f"evaluations/{UUID(int=1)}/x", "words/y"})
        with pytest.raises(ValueError, match="refusing"):
            store.delete_prefix(prefix)
        assert len(bucket.names) == 2


# ------------------------------------------------------------------- signing


class TestUploadUrls:
    def test_it_signs_a_put_bound_to_the_content_type(self, settings: Settings) -> None:
        store, bucket, _ = make_store(settings)
        key = entry_key(uuid4(), uuid4(), uuid4(), variant="original", content_type="image/jpeg")

        signed = store.upload_url(key, content_type="image/jpeg")

        (call,) = bucket.calls
        assert call["method"] == "PUT"
        assert call["content_type"] == "image/jpeg"
        assert call["key"] == key
        assert signed.url.startswith("https://")

    def test_the_caller_is_told_which_headers_the_signature_covers(
        self, settings: Settings
    ) -> None:
        """A v4 PUT signed over a content type is refused unless the request
        sends exactly that header, and the portal is the one that has to."""
        store, _, _ = make_store(settings)
        signed = store.upload_url("evaluations/x", content_type="image/png")
        assert signed.required_headers == {"Content-Type": "image/png"}

    def test_it_lives_for_five_minutes(self, settings: Settings) -> None:
        store, bucket, _ = make_store(settings)
        signed = store.upload_url("k", content_type="image/jpeg")

        assert bucket.calls[0]["expiration"].total_seconds() == 300
        ahead = (signed.expires_at - datetime.now(UTC)).total_seconds()
        assert 290 < ahead <= 300

    def test_it_refuses_a_type_the_platform_does_not_accept(self, settings: Settings) -> None:
        store, bucket, _ = make_store(settings)
        with pytest.raises(UnsupportedContentType):
            store.upload_url("k", content_type="application/x-msdownload")
        assert bucket.calls == [], "nothing should have been signed"


class TestDownloadUrls:
    def test_it_signs_a_get_for_fifteen_minutes(self, settings: Settings) -> None:
        store, bucket, _ = make_store(settings)
        signed = store.download_url("words/x/y.mp3")

        (call,) = bucket.calls
        assert call["method"] == "GET"
        assert call["expiration"].total_seconds() == 900
        assert call["content_type"] is None
        assert signed.required_headers == {}

    def test_it_can_name_the_downloaded_file(self, settings: Settings) -> None:
        store, bucket, _ = make_store(settings)
        store.download_url("k", download_as="Class 3 results.xlsx")
        assert bucket.calls[0]["response_disposition"] == (
            'attachment; filename="Class 3 results.xlsx"'
        )

    def test_a_crafted_filename_cannot_add_a_header(self, settings: Settings) -> None:
        store, bucket, _ = make_store(settings)
        store.download_url("k", download_as='x"\r\nX-Evil: 1')
        disposition = bucket.calls[0]["response_disposition"]
        assert "\r" not in disposition and "\n" not in disposition
        assert disposition.count('"') == 2


class TestSigningIdentity:
    def test_every_signature_names_the_service_account_and_a_token(
        self, settings: Settings
    ) -> None:
        """Both together are what route the signature through the IAM
        Credentials API. Drop either and the library goes looking for a
        private key file, which this project deliberately does not have."""
        store, bucket, _ = make_store(settings)
        store.upload_url("k", content_type="image/jpeg")

        call = bucket.calls[0]
        assert call["service_account_email"].endswith(".iam.gserviceaccount.com")
        assert call["access_token"] == "token-1"
        assert call["version"] == "v4"

    def test_the_token_is_fetched_per_signature(self, settings: Settings) -> None:
        """An access token lasts an hour and this process can outlive one.
        Closing over a string at construction would mean every URL signed
        after that hour is refused, on a service that stays warm."""
        store, _, token = make_store(settings)
        store.upload_url("a", content_type="image/jpeg")
        store.download_url("b")
        assert token.issued == 2


class TestConfiguration:
    @pytest.mark.parametrize("missing", ["google_cloud_project", "gcs_bucket"])
    def test_it_refuses_to_construct_without_what_it_needs(
        self, settings: Settings, missing: str
    ) -> None:
        """Checked before credentials are even looked for, so this runs on a
        machine with no Google login -- including CI."""
        incomplete = settings.model_copy(
            update={"google_cloud_project": "p", "gcs_bucket": "b", missing: ""}
        )
        with pytest.raises(RuntimeError) as raised:
            GcsObjectStore.from_settings(incomplete)
        assert missing.upper() in str(raised.value)


class TestTheDependency:
    def test_nothing_is_built_until_something_asks(self, settings: Settings) -> None:
        """Credentials are discovered on first use, not at startup. Building
        this in the lifespan would stop the API starting on any machine that
        has never run `gcloud auth application-default login` -- which is
        every CI runner, and this whole suite."""
        application = create_app(settings)
        assert getattr(application.state, "object_store", None) is None

    def test_it_is_built_once_and_kept(
        self, settings: Settings, monkeypatch: pytest.MonkeyPatch
    ) -> None:
        built: list[Settings] = []

        def fake_build(given: Settings) -> object:
            built.append(given)
            return object()

        monkeypatch.setattr("extraschool_api.api.deps.build_object_store", fake_build)

        application = create_app(settings)
        request = SimpleNamespace(app=application)

        first = object_store(request)  # type: ignore[arg-type]
        second = object_store(request)  # type: ignore[arg-type]

        assert first is second
        assert built == [settings], "discovering credentials is not a per-request cost"


class TestWordAudioUrls:
    """Built, not signed.

    The URL these replace cost a round trip to IAM apiece. These cost
    nothing, never expire, and are therefore only safe because of the key:
    `words/{word_id}/{sha256 of the text}.mp3`, where the id is a UUID that
    only the authenticated API gives out and the bucket grants no listing.
    """

    def test_there_is_no_url_until_the_bucket_is_provisioned(self, settings: Settings) -> None:
        """Not an error. Production Terraform is applied by hand, so the
        code necessarily runs before the bucket exists, and must keep
        signing against the private bucket until it does."""
        from extraschool_api.services.storage import word_audio_base_url, word_audio_url

        unset = settings.model_copy(update={"gcs_words_bucket": ""})

        assert word_audio_base_url(unset) is None
        assert word_audio_url(unset, "words/abc/def.mp3") is None

    def test_it_addresses_the_object_in_the_public_bucket(self, settings: Settings) -> None:
        from extraschool_api.services.storage import word_audio_url

        public = settings.model_copy(update={"gcs_words_bucket": "es-production-words"})

        assert (
            word_audio_url(public, "words/abc/def.mp3")
            == "https://storage.googleapis.com/es-production-words/words/abc/def.mp3"
        )

    def test_the_backfill_writes_where_the_sync_reads(self, settings: Settings) -> None:
        """The pair that must not drift. Writing to one bucket and serving
        from the other is a word bank that is silently all 404s."""
        from extraschool_api.services import storage

        captured: dict[str, str | None] = {}

        def fake(settings, *, bucket_name=None):
            captured["bucket"] = bucket_name
            return object()

        original = storage.GcsObjectStore.from_settings
        try:
            storage.GcsObjectStore.from_settings = fake  # type: ignore[assignment]
            storage.build_word_audio_store(
                settings.model_copy(update={"gcs_words_bucket": "es-production-words"})
            )
        finally:
            storage.GcsObjectStore.from_settings = original  # type: ignore[assignment]

        assert captured["bucket"] == "es-production-words"

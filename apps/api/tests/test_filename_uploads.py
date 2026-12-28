"""Students' files matched by their names (December 2026).

The client stopped printing QR labels. A school uploads one file per
student, named with the register number, and the name is what matches it
to the master. One file is one submission. A name that matches nobody
leaves the file loose -- one tile in Entries -- for a person to assign,
and the assignment moves the whole file.

The bundles read by QR labels, which every upload before this was, are
test_intake.py's.
"""

from __future__ import annotations

import uuid
from collections.abc import Awaitable, Callable
from io import BytesIO
from typing import Any

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from PIL import Image
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.evaluation import Evaluation, Module
from extraschool_api.models.intake import Entry, Sheet, UploadBatch
from extraschool_api.models.user import User
from extraschool_api.services import intake
from extraschool_api.services.storage import batch_source_key

from .test_intake import (
    STUDENTS,
    MemoryStore,
    _contest,
    _detail,
    _entries,
    _master,
    _scan,
    _upload,
)

SignIn = Callable[..., Awaitable[User]]
MakeEvaluation = Callable[..., Evaluation]


@pytest.fixture
def store(app: FastAPI, monkeypatch: pytest.MonkeyPatch) -> MemoryStore:
    memory = MemoryStore()
    app.state.object_store = memory
    monkeypatch.setattr(intake, "object_store_for", lambda _settings: memory)
    return memory


@pytest.fixture(autouse=True)
def no_labels_are_read(monkeypatch: pytest.MonkeyPatch) -> None:
    """A file's name decides; its pages are never searched for a QR."""

    def refuse(_image: Any) -> str | None:
        raise AssertionError("a student's file was read for a QR label")

    monkeypatch.setattr(intake, "read_qr", refuse)


def _pages(count: int) -> bytes:
    """A student's sheets, with nothing on them but writing."""
    return _scan([None] * count)


def _photo() -> bytes:
    buffer = BytesIO()
    Image.new("RGB", (1200, 1600), "white").save(buffer, "JPEG")
    return buffer.getvalue()


def _sheets(engine: Engine, contest_id: uuid.UUID) -> list[Sheet]:
    with SyncSession(engine) as db:
        return list(
            db.execute(
                select(Sheet)
                .where(Sheet.evaluation_id == contest_id)
                .order_by(Sheet.created_at, Sheet.page_number)
            ).scalars()
        )


async def _tiles(client: AsyncClient, contest_id: uuid.UUID, **params: str) -> list[dict[str, Any]]:
    response = await client.get(f"/api/evaluations/{contest_id}/entries", params=params)
    assert response.status_code == 200, response.text
    return list(response.json()["data"])


class TestReadingTheName:
    @pytest.mark.parametrize(
        ("filename", "expected"),
        [
            ("ADW1001.pdf", ["ADW1001"]),
            ("  ADW1001 .PDF", ["ADW1001"]),
            ("ADW1001 (1).pdf", ["ADW1001 (1)", "ADW1001"]),
            ("ADW1001-2.jpg", ["ADW1001-2", "ADW1001"]),
            ("ADW1001_2.png", ["ADW1001_2", "ADW1001"]),
            ("ADW1001 copy.jpeg", ["ADW1001 copy", "ADW1001"]),
            # A register number with hyphens is itself, tried first.
            ("TN-2024-001.pdf", ["TN-2024-001"]),
            ("scan_003.pdf", ["scan_003"]),
        ],
    )
    def test_the_names_a_file_could_mean(self, filename: str, expected: list[str]) -> None:
        assert intake.reg_no_candidates(filename) == expected


class TestAMatchedFile:
    async def test_every_page_is_the_named_students_one_submission(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)

        response = await _upload(client, store, contest.id, _pages(3), filename="ADW1002.pdf")

        assert response.status_code == 200, response.text
        batch = (await _detail(client, contest.id, response.json()["data"]["id"]))["batch"]
        assert (batch["status"], batch["match_by"], batch["matched"]) == ("done", "filename", 3)
        [entry] = _entries(sync_engine, contest.id)["ADW1002"]
        assert (entry.sheet_count, entry.duplicate) == (3, False)
        sheets = _sheets(sync_engine, contest.id)
        assert {s.entry_id for s in sheets} == {entry.id}
        assert {(s.reading, s.joined_by, s.reg_no) for s in sheets} == {
            ("matched", "filename", "ADW1002")
        }

    async def test_case_spaces_and_copy_suffixes_are_forgiven(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)

        await _upload(client, store, contest.id, _pages(1), filename=" adw1001 (1).PDF")
        await _upload(client, store, contest.id, _pages(1), filename="ADW1003-2.pdf")

        found = _entries(sync_engine, contest.id)
        assert sorted(found) == ["ADW1001", "ADW1003"]

    async def test_a_drawing_file_is_one_submission_whatever_it_holds(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, module=Module.DRAWING)

        await _upload(client, store, contest.id, _pages(2), filename="ADW1001.pdf")

        [entry] = _entries(sync_engine, contest.id)["ADW1001"]
        assert entry.sheet_count == 2

    async def test_a_photo_is_kept_as_a_one_page_pdf(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, module=Module.DRAWING)

        created = await client.post(
            f"/api/evaluations/{contest.id}/batches",
            json={"filename": "ADW1003.jpg", "size_bytes": 10},
        )
        assert created.status_code == 201, created.text
        assert created.json()["data"]["upload"]["headers"]["Content-Type"] == "image/jpeg"
        response = await _upload(client, store, contest.id, _photo(), filename="ADW1003.jpg")

        batch_id = uuid.UUID(response.json()["data"]["id"])
        assert store.objects[batch_source_key(contest.id, batch_id)][:5] == b"%PDF-"
        [entry] = _entries(sync_engine, contest.id)["ADW1003"]
        assert entry.sheet_count == 1

    async def test_a_long_file_stays_one_submission_across_chunks(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        monkeypatch.setattr(intake, "CHUNK", 2)
        contest = await _contest(client, signed_in_as, make_evaluation)

        await _upload(client, store, contest.id, _pages(5), filename="ADW1001.pdf")

        [entry] = _entries(sync_engine, contest.id)["ADW1001"]
        assert entry.sheet_count == 5
        assert {s.entry_id for s in _sheets(sync_engine, contest.id)} == {entry.id}

    async def test_a_second_file_for_a_student_is_a_duplicate(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)

        await _upload(client, store, contest.id, _pages(1), filename="ADW1002.pdf")
        await _upload(client, store, contest.id, _pages(2), filename="ADW1002 (1).pdf")

        entries = sorted(_entries(sync_engine, contest.id)["ADW1002"], key=lambda e: e.sheet_count)
        assert [(e.sheet_count, e.duplicate) for e in entries] == [(1, False), (2, True)]


class TestAnUnmatchedFile:
    async def test_it_waits_as_one_tile_named_by_the_file(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)

        response = await _upload(client, store, contest.id, _pages(3), filename="ADW9999 (2).pdf")

        batch = (await _detail(client, contest.id, response.json()["data"]["id"]))["batch"]
        assert (batch["matched"], batch["unknown_student"]) == (0, 3)
        assert _entries(sync_engine, contest.id) == {}
        [tile] = await _tiles(client, contest.id)
        assert (tile["kind"], tile["reg_no"], tile["sheet_count"], tile["match_by"]) == (
            "unknown",
            "ADW9999",
            3,
            "filename",
        )
        counts = (await client.get(f"/api/evaluations/{contest.id}/entries/counts")).json()
        assert counts["data"]["unknown"] == 1

        detail = (
            await client.get(f"/api/evaluations/{contest.id}/sheets/{tile['sheet_id']}")
        ).json()["data"]
        assert (detail["match_by"], detail["file_pages"], detail["filename"]) == (
            "filename",
            3,
            "ADW9999 (2).pdf",
        )

    async def test_assigning_it_moves_the_whole_file(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        await _upload(client, store, contest.id, _pages(1), filename="ADW1002.pdf")
        await _upload(client, store, contest.id, _pages(3), filename="scan_0042.pdf")
        [tile] = await _tiles(client, contest.id, kind="unknown")
        with SyncSession(sync_engine) as db:
            nila = db.execute(
                select(Entry.student_id).where(Entry.evaluation_id == contest.id)
            ).scalar_one()

        response = await client.post(
            f"/api/evaluations/{contest.id}/sheets/{tile['sheet_id']}/assign",
            json={"student_id": str(nila)},
        )

        assert response.status_code == 200, response.text
        entries = sorted(_entries(sync_engine, contest.id)["ADW1002"], key=lambda e: e.sheet_count)
        # One file is one submission: a second one for Nila, for Reconcile.
        assert [(e.sheet_count, e.duplicate) for e in entries] == [(1, False), (3, True)]
        moved = [s for s in _sheets(sync_engine, contest.id) if s.entry_id == entries[1].id]
        assert len(moved) == 3 and {s.joined_by for s in moved} == {"person"}
        assert await _tiles(client, contest.id, kind="unknown") == []

    async def test_a_student_added_to_the_master_later_picks_it_up_whole(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation)
        await _upload(client, store, contest.id, _pages(2), filename="ADW1004.pdf")
        assert _entries(sync_engine, contest.id) == {}

        added = await client.post(
            f"/api/evaluations/{contest.id}/master",
            files={
                "file": (
                    "master.xlsx",
                    _master([*STUDENTS, ("KAVIN R", "I - A1", "ADW1004")]),
                    "application/octet-stream",
                )
            },
        )

        assert added.status_code == 200, added.text
        [entry] = _entries(sync_engine, contest.id)["ADW1004"]
        assert entry.sheet_count == 2
        sheets = _sheets(sync_engine, contest.id)
        assert {s.entry_id for s in sheets} == {entry.id}
        assert {s.joined_by for s in sheets} == {"filename"}


class TestOldBundles:
    async def test_a_bundle_uploaded_by_qr_still_shows_a_tile_a_page(
        self,
        client: AsyncClient,
        signed_in_as: SignIn,
        make_evaluation: MakeEvaluation,
        store: MemoryStore,
        sync_engine: Engine,
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        contest = await _contest(client, signed_in_as, make_evaluation, module=Module.DRAWING)
        monkeypatch.setattr(intake, "NEW_UPLOADS", "qr")
        monkeypatch.setattr(intake, "read_qr", lambda _image: None)

        await _upload(client, store, contest.id, _pages(2), filename="school.pdf")

        with SyncSession(sync_engine) as db:
            assert db.execute(select(UploadBatch.match_by)).scalar_one() == "qr"
        tiles = await _tiles(client, contest.id)
        assert [(t["kind"], t["sheet_count"]) for t in tiles] == [("no_code", 1), ("no_code", 1)]

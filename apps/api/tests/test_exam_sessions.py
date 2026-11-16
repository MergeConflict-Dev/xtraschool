"""The organiser's Spell Bee sessions report (PT-043).

These rows are written by the laptop through `POST /examiner/sessions` and
read here by the portal, under a different authentication scheme and a
different permission. The two halves are tested apart for the same reason
they live in separate routers.

The counts are the part worth guarding. They come from a second query over
`exam_session_words`, keyed by the ids on the page, and a session with no
words has no row in that result at all -- so "a contest that asked nothing"
is a case the code has to fill in rather than one the database answers.
"""

from __future__ import annotations

import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from io import BytesIO

import pytest
from httpx import AsyncClient
from openpyxl import load_workbook
from sqlalchemy.engine import Engine
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.models.exam_session import ExamSession, ExamSessionWord
from extraschool_api.models.role_grant import RoleGrant
from extraschool_api.models.user import User
from extraschool_api.security.permissions import Role

BASE = "/api/exam-sessions"

#: Fixed so assertions can name exact times rather than tolerances.
NOON = datetime(2026, 11, 10, 12, 0, tzinfo=UTC)


@pytest.fixture
def make_examiner(
    make_user: Callable[..., User], grant: Callable[..., RoleGrant]
) -> Callable[..., User]:
    def _make(email: str, name: str) -> User:
        user = make_user(email=email, name=name, password=None)
        grant(user, Role.EXAMINER)
        return user

    return _make


@pytest.fixture
def make_session(sync_engine: Engine) -> Callable[..., ExamSession]:
    """A finished session, written the way the upload would have left it."""

    def _make(
        examiner: User,
        *,
        started_at: datetime = NOON,
        minutes: int = 30,
        scope: str = "national",
        started_level: int = 1,
        device_id: str = "device-hall",
        words: list[tuple[str, int, int]] | None = None,
    ) -> ExamSession:
        with SyncSession(sync_engine) as db:
            row = ExamSession(
                id=uuid.uuid4(),
                examiner_id=examiner.id,
                device_id=device_id,
                scope=scope,
                started_level=started_level,
                started_at=started_at,
                ended_at=started_at + timedelta(minutes=minutes),
            )
            for seq, (word, level, plays) in enumerate(words or [], start=1):
                row.words.append(
                    ExamSessionWord(
                        seq=seq,
                        word=word,
                        level=level,
                        plays=plays,
                        asked_at=started_at + timedelta(seconds=seq * 30),
                    )
                )
            db.add(row)
            db.commit()
            db.refresh(row)
            db.expunge_all()
            return row

    return _make


async def test_lists_newest_first_with_its_totals(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    make_session(asha, started_at=NOON - timedelta(days=1), words=[("cat", 1, 0)])
    make_session(
        asha,
        started_at=NOON,
        minutes=45,
        words=[("yacht", 1, 2), ("rhythm", 2, 1), ("gauge", 2, 0)],
    )

    response = await client.get(BASE)
    assert response.status_code == 200, response.text
    rows = response.json()["data"]

    assert [r["words"] for r in rows] == [3, 1], "newest session first"
    newest = rows[0]
    assert newest["level_1"] == 1
    assert newest["level_2"] == 2
    assert newest["plays"] == 3, "replays are summed across the session"
    assert newest["duration_seconds"] == 45 * 60
    assert newest["examiner"]["name"] == "Asha Venkatesh"


async def test_a_session_that_asked_nothing_still_appears(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    """The case the counts query cannot answer.

    No `exam_session_words` rows means no group, so the aggregate returns
    nothing for this session. An organiser asking why a contest produced no
    results is exactly the person who needs to see the row.
    """
    make_examiner("quiet@school.example", "Quiet Examiner")
    make_session(make_examiner("q2@school.example", "Opened And Closed"), minutes=2)

    rows = (await client.get(BASE)).json()["data"]
    assert len(rows) == 1
    assert rows[0]["words"] == 0
    assert rows[0]["level_1"] == 0
    assert rows[0]["plays"] == 0


async def test_examiner_brief_carries_no_account_administration(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    """A Viewer may read this report, so it must not leak the user record."""
    make_session(make_examiner("asha@school.example", "Asha Venkatesh"))

    examiner = (await client.get(BASE)).json()["data"][0]["examiner"]
    assert set(examiner) == {"id", "name", "email"}


@pytest.mark.parametrize(
    ("query", "expected"),
    [
        ("scope=state", ["state one"]),
        ("started_level=2", ["level two"]),
        ("q=Bhaskar", ["bhaskar's"]),
    ],
)
async def test_filters(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
    query: str,
    expected: list[str],
) -> None:
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    bhaskar = make_examiner("b@school.example", "Bhaskar Rao")

    make_session(asha, scope="state", words=[("state one", 1, 0)])
    make_session(asha, started_level=2, words=[("level two", 2, 0)])
    make_session(bhaskar, words=[("bhaskar's", 1, 0)])

    response = await client.get(f"{BASE}?{query}")
    assert response.status_code == 200, response.text
    ids = [r["id"] for r in response.json()["data"]]
    assert len(ids) == len(expected), response.text


async def test_the_date_filter_is_half_open(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    """`before` excludes a session starting at exactly that instant.

    The helper documents the half-open window; a report that included the
    boundary would double-count the session that sits on the join between
    two months when somebody exports them one at a time.
    """
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    make_session(asha, started_at=NOON)

    # params=, not an f-string: isoformat() ends in "+00:00", and a bare
    # plus in a query string means a space. Interpolated, the server sees an
    # unparseable datetime and answers 422, which reads as a filter bug.
    on_the_boundary = await client.get(BASE, params={"before": NOON.isoformat()})
    assert on_the_boundary.status_code == 200, on_the_boundary.text
    assert on_the_boundary.json()["data"] == []

    inclusive = await client.get(BASE, params={"after": NOON.isoformat()})
    assert len(inclusive.json()["data"]) == 1


async def test_numbered_pages(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    """The portal's pager cannot be driven by a cursor (DESIGN.md 2.4)."""
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    for day in range(3):
        make_session(asha, started_at=NOON - timedelta(days=day))

    first = await client.get(f"{BASE}?page=1&page_size=2")
    second = await client.get(f"{BASE}?page=2&page_size=2")

    assert len(first.json()["data"]) == 2
    assert len(second.json()["data"]) == 1
    assert not {r["id"] for r in first.json()["data"]} & {r["id"] for r in second.json()["data"]}, (
        "pages must not overlap"
    )


async def test_detail_returns_the_transcript_in_asked_order(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    session = make_session(asha, words=[("yacht", 1, 2), ("rhythm", 2, 0), ("gauge", 2, 1)])

    response = await client.get(f"{BASE}/{session.id}")
    assert response.status_code == 200, response.text
    data = response.json()["data"]

    assert [w["word"] for w in data["words_asked"]] == ["yacht", "rhythm", "gauge"]
    assert [w["seq"] for w in data["words_asked"]] == [1, 2, 3]
    assert data["words"] == 3, "the header repeats the list's own totals"
    assert data["plays"] == 3


async def test_detail_is_404_for_an_unknown_id(client: AsyncClient, signed_in: User) -> None:
    response = await client.get(f"{BASE}/{uuid.uuid4()}")
    assert response.status_code == 404
    assert response.json()["code"] == "not_found"


async def test_a_viewer_may_read_the_report_and_an_examiner_may_not(
    client: AsyncClient,
    signed_in_as: Callable[..., object],
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    """EXAM_RESULTS_READ is a Viewer's, not an Examiner's.

    An examiner account lives on a laptop carried into a school hall. It can
    push its own sessions and must not be able to read back everyone else's.
    """
    await signed_in_as(Role.VIEWER)
    assert (await client.get(BASE)).status_code == 200

    await signed_in_as(Role.EXAMINER)
    assert (await client.get(BASE)).status_code == 403


async def test_export_is_a_workbook_of_the_filtered_rows(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    make_session(asha, minutes=30, words=[("yacht", 1, 2), ("rhythm", 2, 1)])

    response = await client.get(f"{BASE}/export")
    assert response.status_code == 200, response.text
    assert "spreadsheetml" in response.headers["content-type"]

    book = load_workbook(BytesIO(response.content))
    assert book.sheetnames == ["Sessions"], "the per-word sheet is opt-in"

    headers = [c.value for c in book["Sessions"][1]]
    row = dict(zip(headers, [c.value for c in book["Sessions"][2]], strict=True))
    assert row["Examiner"] == "Asha Venkatesh"
    assert row["Words asked"] == 2
    assert row["Replays"] == 3
    assert row["Minutes"] == 30.0


async def test_export_with_words_fills_the_second_sheet(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    """The sheet somebody sorts to find the words that were too hard.

    It needs the relationship loaded; reading it unloaded raises
    MissingGreenlet from inside openpyxl, which is why the flag exists
    rather than the exporter guessing.
    """
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    make_session(asha, words=[("yacht", 1, 2), ("rhythm", 2, 1)])

    response = await client.get(f"{BASE}/export?include_words=true")
    assert response.status_code == 200, response.text

    sheet = load_workbook(BytesIO(response.content))["Words"]
    headers = [c.value for c in sheet[1]]
    rows = [
        dict(zip(headers, [c.value for c in r], strict=True)) for r in sheet.iter_rows(min_row=2)
    ]

    assert [r["Word"] for r in rows] == ["yacht", "rhythm"]
    assert [r["Replays"] for r in rows] == [2, 1]


async def test_export_honours_the_same_filters_as_the_list(
    client: AsyncClient,
    signed_in: User,
    make_examiner: Callable[..., User],
    make_session: Callable[..., ExamSession],
) -> None:
    """One parameter set serves both, so this cannot drift.

    The failure it guards against is an export with more rows in it than the
    screen that produced it -- which nobody notices until the totals are
    read out in a meeting.
    """
    asha = make_examiner("asha@school.example", "Asha Venkatesh")
    make_session(asha, scope="national")
    make_session(asha, scope="state")

    listed = await client.get(f"{BASE}?scope=state")
    exported = await client.get(f"{BASE}/export?scope=state")

    sheet = load_workbook(BytesIO(exported.content))["Sessions"]
    assert sheet.max_row - 1 == len(listed.json()["data"]) == 1


async def test_export_is_not_mistaken_for_a_session_id(
    client: AsyncClient, signed_in: User
) -> None:
    """`/export` is declared before `/{session_id}`.

    Declared the other way round, FastAPI matches the parameterised route
    first and "export" fails UUID parsing with a 422 about a path parameter
    nobody wrote.
    """
    response = await client.get(f"{BASE}/export")
    assert response.status_code == 200, response.text

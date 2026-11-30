"""The Spell Bee word list (PT-038).

The tests that earn their place are about `version` and about soft delete.
Everything else here is CRUD, and CRUD fails loudly; the sync contract fails
quietly, a week later, on an examiner's laptop in a school hall, as a word
that never arrived.

`version` is set by a database trigger (models/word.py), so these assert on
*relative* order rather than on absolute numbers: the sequence is shared
across the suite and TRUNCATE does not reset it, which is exactly how it will
behave in production too.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import text
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.api import pagination
from extraschool_api.models.user import User
from extraschool_api.models.word import Word
from extraschool_api.services import words as service
from extraschool_api.settings import Settings

WORDS = "/api/words"


async def add(client: AsyncClient, word: str, **kwargs: object) -> dict:
    """Create a word and return its row, failing loudly if it did not.

    A national Level 1 word gets a transcription unless the caller gives
    one, because that round cannot have a word without it. Supplied here so
    a test about scope filtering stays about scope filtering -- the rule
    itself is tested where it belongs, in TestValidation.
    """
    body = {"word": word, "level": 1, "scope": "state", **kwargs}
    if body.get("level") == 1 and body.get("scope") == "national" and "phonetic" not in body:
        body["phonetic"] = "ˈə"
    response = await client.post(WORDS, json=body)
    assert response.status_code == 201, response.text
    return response.json()["data"]


@pytest.fixture
def make_word(sync_engine: Engine) -> Callable[..., Word]:
    """Insert directly, for the cases a request cannot reach.

    Soft-deleted rows mainly: there is no endpoint that creates one already
    withdrawn, and the behaviour of the list and the unique index around them
    is the thing under test.
    """

    def _make(
        word: str,
        *,
        level: int = 1,
        scope: str = "state",
        meaning: str | None = None,
        phonetic: str | None = None,
        deleted: bool = False,
        audio_key: str | None = None,
        audio_hash: str | None = None,
    ) -> Word:
        with SyncSession(sync_engine) as session:
            row = Word(
                word=word,
                meaning=meaning,
                phonetic=phonetic,
                level=level,
                scope=scope,
                audio_key=audio_key,
                audio_hash=audio_hash,
                deleted_at=datetime.now(UTC) if deleted else None,
            )
            session.add(row)
            session.commit()
            session.refresh(row)
            session.expunge(row)
            return row

    return _make


# ------------------------------------------------------------------ the gate


class TestAuthentication:
    @pytest.mark.parametrize(
        ("method", "path"),
        [
            ("get", WORDS),
            ("post", WORDS),
            ("get", f"{WORDS}/00000000-0000-0000-0000-000000000000"),
            ("patch", f"{WORDS}/00000000-0000-0000-0000-000000000000"),
            ("delete", f"{WORDS}/00000000-0000-0000-0000-000000000000"),
        ],
    )
    async def test_every_endpoint_needs_a_session(
        self, client: AsyncClient, method: str, path: str
    ) -> None:
        # No body on GET or DELETE: httpx refuses `json=` on those, and the
        # 401 comes from the dependency either way.
        body = {"json": {}} if method in {"post", "patch"} else {}
        response = await client.request(method, path, **body)
        assert response.status_code == 401

    async def test_a_write_needs_the_csrf_token(self, client: AsyncClient, signed_in: User) -> None:
        # The cookie session makes this necessary; see api/deps.py.
        del client.headers["X-CSRF-Token"]
        response = await client.post(WORDS, json={"word": "atlas", "level": 1})
        assert response.status_code == 403
        assert response.json()["code"] == "csrf_failed"


class TestStats:
    """The cards above the table.

    They must agree with the rows underneath them, so every case here
    checks a count against a filter the list also takes.
    """

    async def test_counts_split_by_level(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "atlas", level=1, class_number=1)
        await add(client, "beacon", level=2, meaning="A light.", class_number=1)
        await add(client, "candle", level=2, meaning="A wax light.", class_number=2)

        body = (await client.get(f"{WORDS}/stats")).json()["data"]
        assert body == {
            "total": 3,
            "level_1": 1,
            "level_2": 2,
            "classes": 2,
            "class_numbers": [1, 2],
        }

    async def test_the_filters_narrow_the_counts(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await add(client, "atlas", level=1, class_number=1)
        await add(client, "beacon", level=2, meaning="A light.", class_number=1)
        await add(client, "candle", level=2, meaning="A wax light.", class_number=2)

        body = (await client.get(f"{WORDS}/stats", params={"class_number": 1})).json()["data"]
        assert body == {
            "total": 2,
            "level_1": 1,
            "level_2": 1,
            "classes": 1,
            "class_numbers": [1],
        }

    async def test_search_narrows_them_too(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "atlas", level=1, class_number=1)
        await add(client, "beacon", level=2, meaning="A light.", class_number=1)

        body = (await client.get(f"{WORDS}/stats", params={"q": "atl"})).json()["data"]
        assert body["total"] == 1
        assert body["level_1"] == 1

    async def test_a_word_with_no_class_is_counted_but_is_not_a_class(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """A word nobody has classified is not a thirteenth class.

        It still has to appear in the total, because the total is what makes
        an unassigned word visible at all -- no class filter will show it.
        """
        await add(client, "atlas", level=1)
        await add(client, "beacon", level=1, class_number=5)

        body = (await client.get(f"{WORDS}/stats")).json()["data"]
        assert body["total"] == 2
        assert body["classes"] == 1
        # The unclassed word contributes no button to the Class filter.
        assert body["class_numbers"] == [5]

    async def test_counts_nothing_on_an_empty_list(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        body = (await client.get(f"{WORDS}/stats")).json()["data"]
        assert body == {
            "total": 0,
            "level_1": 0,
            "level_2": 0,
            "classes": 0,
            "class_numbers": [],
        }

    async def test_a_withdrawn_word_is_not_counted(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas", level=1, class_number=1)
        await client.delete(f"{WORDS}/{row['id']}")

        body = (await client.get(f"{WORDS}/stats")).json()["data"]
        assert body["total"] == 0

    async def test_needs_a_signed_in_reader(self, client: AsyncClient) -> None:
        assert (await client.get(f"{WORDS}/stats")).status_code == 401


# ------------------------------------------------------------------- writing


class TestCreate:
    async def test_adds_a_word(self, client: AsyncClient, signed_in: User) -> None:
        row = await add(client, "magnificent", level=2, meaning="Impressively elaborate.")
        assert row["word"] == "magnificent"
        assert row["level"] == 2
        assert row["scope"] == "state"
        assert row["meaning"] == "Impressively elaborate."
        assert row["version"] > 0
        assert row["has_audio"] is False
        assert row["audio_url"] is None

    async def test_trims_and_collapses_whitespace(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # The CHECK constraint refuses an untrimmed value, so without
        # normalising, a trailing space from an Excel cell would be a 500
        # instead of a saved word.
        row = await add(client, "  sea   horse  ")
        assert row["word"] == "sea horse"

    async def test_refuses_a_duplicate_spelling(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "atlas")
        response = await client.post(WORDS, json={"word": "atlas", "level": 1, "scope": "state"})
        assert response.status_code == 409
        assert response.json()["code"] == "conflict"
        assert "atlas" in response.json()["detail"]

    async def test_duplicate_check_ignores_case(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "Atlas")
        response = await client.post(WORDS, json={"word": "ATLAS", "level": 1, "scope": "state"})
        assert response.status_code == 409

    async def test_the_same_word_may_belong_to_two_classes(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """The word banks are a book per class and they share words.

        Fifty words are in both the Class 1 and Class 2 handbooks, with
        different wording in each. Refusing the second was a real defect:
        importing Class 2 rewrote the Class 1 rows instead of adding to them.
        """
        first = await add(client, "abandon", class_number=1, level=2, meaning="To give up.")
        second = await add(client, "abandon", class_number=2, level=2, meaning="To leave.")

        assert first["id"] != second["id"]
        assert (first["class_number"], second["class_number"]) == (1, 2)
        assert first["meaning"] != second["meaning"]

    async def test_still_refuses_the_same_word_twice_in_one_class(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await add(client, "atlas", class_number=3)
        response = await client.post(
            WORDS, json={"word": "atlas", "level": 1, "scope": "state", "class_number": 3}
        )
        assert response.status_code == 409
        assert "Class 3" in response.json()["detail"]

    async def test_a_word_with_no_class_cannot_be_added_twice(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """The reason the index uses coalesce(class_number, 0).

        Postgres treats NULLs as distinct, so a composite index on the bare
        column would let an unclassed word in any number of times, each copy
        invisible to the duplicate check.
        """
        await add(client, "atlas")
        response = await client.post(WORDS, json={"word": "atlas", "level": 1, "scope": "state"})
        assert response.status_code == 409
        assert "no class" in response.json()["detail"]

    async def test_a_classed_word_does_not_clash_with_an_unclassed_one(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await add(client, "atlas")
        row = await add(client, "atlas", class_number=4)
        assert row["class_number"] == 4

    async def test_refuses_the_same_word_at_another_level(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """Across levels on purpose.

        An examiner who moves from Level 1 to Level 2 mid-session would
        otherwise draw it twice and ask the child to spell it again.
        """
        await add(client, "atlas", level=1)
        response = await client.post(
            WORDS, json={"word": "atlas", "level": 2, "meaning": "A book of maps."}
        )
        assert response.status_code == 409

    async def test_a_withdrawn_word_releases_its_spelling(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        make_word("atlas", deleted=True)
        row = await add(client, "atlas")
        assert row["word"] == "atlas"

    async def test_level_two_needs_a_meaning(self, client: AsyncClient, signed_in: User) -> None:
        """Level 2 shows the meaning after the first play (DESIGN.md 4.5).

        A Level 2 word without one is a word the examiner cannot run, and a
        school hall is the wrong place to find that out.
        """
        response = await client.post(WORDS, json={"word": "atlas", "level": 2, "scope": "state"})
        assert response.status_code == 422
        assert "meaning" in response.json()["detail"]

    async def test_level_one_does_not(self, client: AsyncClient, signed_in: User) -> None:
        row = await add(client, "atlas", level=1)
        assert row["meaning"] is None

    @pytest.mark.parametrize(
        "body",
        [
            {"word": "", "level": 1},
            {"word": "x" * 101, "level": 1},
            {"word": "atlas", "level": 3},
            {"word": "atlas", "level": 0},
            {"word": "atlas", "level": 1, "scope": "galactic"},
            {"word": "atlas", "level": 1, "nonsense": True},
            {"level": 1},
        ],
    )
    async def test_refuses_bad_input(
        self, client: AsyncClient, signed_in: User, body: dict
    ) -> None:
        assert (await client.post(WORDS, json=body)).status_code == 422


class TestTheNationalFirstRoundNeedsAPronunciation:
    """Nothing is played in that round, so the transcription is the question.

    The same shape of rule as "a Level 2 word needs a meaning", and for the
    same reason: without it the word cannot be put to a child. A row that
    slipped through would reach the stage as a blank screen in front of a
    hall, which is the one place nobody can fix it.

    Checked on every path that can create one, because the rule lives in the
    service precisely so that no path can get around it.
    """

    async def test_refuses_one_added_on_its_own(self, client: AsyncClient, signed_in: User) -> None:
        response = await client.post(
            WORDS, json={"word": "abacus", "level": 1, "scope": "national"}
        )
        assert response.status_code == 422
        assert "pronunciation" in response.text

    async def test_accepts_one_that_has_it(self, client: AsyncClient, signed_in: User) -> None:
        response = await client.post(
            WORDS,
            json={"word": "abacus", "level": 1, "scope": "national", "phonetic": "ˈæb.ə.kəs"},
        )
        assert response.status_code == 201
        assert response.json()["data"]["phonetic"] == "ˈæb.ə.kəs"

    async def test_refuses_an_edit_that_moves_a_word_into_that_round(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # The gap a create-only check would leave: the word is made as a
        # state word, which is allowed, and then moved.
        row = await add(client, "abacus")
        response = await client.patch(f"{WORDS}/{row['id']}", json={"scope": "national"})
        assert response.status_code == 422

    async def test_refuses_an_edit_that_clears_the_pronunciation(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # The other gap: the word is already in that round and the
        # transcription is removed, which would empty the stage.
        row = await add(client, "abacus", scope="national", phonetic="ˈæb.ə.kəs")
        response = await client.patch(f"{WORDS}/{row['id']}", json={"phonetic": None})
        assert response.status_code == 422

    async def test_leaves_the_other_rounds_alone(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # Guarding against a rule that demanded one everywhere. Only the
        # national first round reads a transcription.
        assert (await add(client, "atlas"))["phonetic"] is None
        assert (await add(client, "bicycle", level=2, scope="national", meaning="a two-wheeler"))[
            "phonetic"
        ] is None


class TestUpdate:
    async def test_edits_a_field(self, client: AsyncClient, signed_in: User) -> None:
        row = await add(client, "atlas")
        response = await client.patch(f"{WORDS}/{row['id']}", json={"scope": "state"})
        assert response.status_code == 200
        assert response.json()["data"]["scope"] == "state"

    async def test_clears_a_meaning_with_null(self, client: AsyncClient, signed_in: User) -> None:
        # `{"meaning": null}` clears it; `{}` changes nothing. The two have
        # to stay distinguishable, which is why the router uses
        # exclude_unset rather than exclude_none.
        row = await add(client, "atlas", meaning="A book of maps.")
        response = await client.patch(f"{WORDS}/{row['id']}", json={"meaning": None})
        assert response.json()["data"]["meaning"] is None

    async def test_refuses_to_leave_a_level_two_word_without_a_meaning(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas", level=2, meaning="A book of maps.")
        response = await client.patch(f"{WORDS}/{row['id']}", json={"meaning": None})
        assert response.status_code == 422

    async def test_refuses_to_promote_a_word_with_no_meaning_to_level_two(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas", level=1)
        response = await client.patch(f"{WORDS}/{row['id']}", json={"level": 2})
        assert response.status_code == 422

    async def test_refuses_a_rename_onto_another_word(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        await add(client, "atlas")
        other = await add(client, "beacon")
        response = await client.patch(f"{WORDS}/{other['id']}", json={"word": "atlas"})
        assert response.status_code == 409

    async def test_renaming_a_word_to_itself_is_not_a_conflict(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas")
        response = await client.patch(f"{WORDS}/{row['id']}", json={"word": "Atlas"})
        assert response.status_code == 200

    async def test_404_for_a_word_that_is_not_there(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        missing = "00000000-0000-0000-0000-000000000000"
        response = await client.patch(f"{WORDS}/{missing}", json={"scope": "state"})
        assert response.status_code == 404

    async def test_404_for_a_withdrawn_word(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        row = make_word("atlas", deleted=True)
        response = await client.patch(f"{WORDS}/{row.id}", json={"scope": "state"})
        assert response.status_code == 404


class TestDelete:
    async def test_withdraws_rather_than_removing(
        self, client: AsyncClient, signed_in: User, sync_engine: Engine
    ) -> None:
        """Soft, because a session that already asked it still refers to it."""
        row = await add(client, "atlas")
        assert (await client.delete(f"{WORDS}/{row['id']}")).status_code == 200

        with sync_engine.connect() as conn:
            still_there = conn.execute(
                text("SELECT deleted_at FROM words WHERE id = :id"), {"id": row["id"]}
            ).scalar_one()
        assert still_there is not None

    async def test_a_withdrawn_word_is_gone_from_the_list(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas")
        await client.delete(f"{WORDS}/{row['id']}")
        listed = (await client.get(WORDS)).json()["data"]
        assert listed == []

    async def test_404_for_one_already_withdrawn(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas")
        await client.delete(f"{WORDS}/{row['id']}")
        assert (await client.delete(f"{WORDS}/{row['id']}")).status_code == 404


# ------------------------------------------------------------- the version


class TestVersion:
    """The sync contract.

    `GET /examiner/sync?since=<version>` promises every change since that
    version. These are the assertions that promise rests on.
    """

    async def test_rises_with_every_new_word(self, client: AsyncClient, signed_in: User) -> None:
        first = await add(client, "alpha")
        second = await add(client, "bravo")
        assert second["version"] > first["version"]

    async def test_rises_on_an_edit(self, client: AsyncClient, signed_in: User) -> None:
        row = await add(client, "atlas")
        # To the other contest, with the transcription that round needs, in
        # one patch. Words are created as state words, so changing the
        # scope is a real edit -- patching a field to the value it already
        # holds is not.
        edited = (
            await client.patch(
                f"{WORDS}/{row['id']}",
                json={"scope": "national", "phonetic": "ˈæt.ləs"},
            )
        ).json()["data"]
        assert edited["version"] > row["version"]

    async def test_rises_on_a_withdrawal(self, client: AsyncClient, signed_in: User) -> None:
        """The reason the delete is soft and the trigger covers UPDATE.

        A hard delete would leave the row simply absent from the next delta,
        which is indistinguishable from "unchanged" -- the withdrawn word
        would stay in every examiner's local database until they reinstalled.
        """
        row = await add(client, "atlas")
        withdrawn = (await client.delete(f"{WORDS}/{row['id']}")).json()["data"]
        assert withdrawn["version"] > row["version"]

    async def test_does_not_move_when_nothing_changed(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """A no-op save must not tell the whole country to re-download a word.

        The trigger bumps on every UPDATE, so the service has to not issue
        one. This is the test that holds that line.
        """
        row = await add(client, "atlas", meaning="A book of maps.")
        same = (
            await client.patch(
                f"{WORDS}/{row['id']}", json={"scope": "state", "meaning": "A book of maps."}
            )
        ).json()["data"]
        assert same["version"] == row["version"]

    async def test_an_empty_patch_changes_nothing(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas")
        same = (await client.patch(f"{WORDS}/{row['id']}", json={})).json()["data"]
        assert same["version"] == row["version"]

    async def test_is_set_by_the_database_not_the_application(
        self, sync_engine: Engine, make_word: Callable[..., Word]
    ) -> None:
        """A row written without going through the API still gets a version.

        This is the whole reason it is a trigger. PT-048's bulk import, a
        backfill in a later migration and a typo fixed in psql all write rows
        the service never sees, and each one has to be visible to sync.
        """
        row = make_word("atlas")
        assert row.version > 0

        with sync_engine.begin() as conn:
            before = conn.execute(
                text("SELECT version FROM words WHERE id = :id"), {"id": row.id}
            ).scalar_one()
            conn.execute(text("UPDATE words SET scope = 'state' WHERE id = :id"), {"id": row.id})
            after = conn.execute(
                text("SELECT version FROM words WHERE id = :id"), {"id": row.id}
            ).scalar_one()

        assert after > before

    async def test_is_unique_across_rows(self, client: AsyncClient, signed_in: User) -> None:
        # From a sequence, so two rows cannot share one -- which would make
        # `since=<version>` skip whichever came second.
        versions = {(await add(client, f"word{n}"))["version"] for n in range(5)}
        assert len(versions) == 5


# ---------------------------------------------------------------- the list


class TestList:
    async def test_empty_to_begin_with(self, client: AsyncClient, signed_in: User) -> None:
        body = (await client.get(WORDS)).json()
        assert body["data"] == []
        assert body["meta"]["has_more"] is False
        assert body["meta"]["next_cursor"] is None

    async def test_sorted_by_word_by_default(self, client: AsyncClient, signed_in: User) -> None:
        for word in ("charlie", "alpha", "bravo"):
            await add(client, word)
        listed = (await client.get(WORDS)).json()["data"]
        assert [row["word"] for row in listed] == ["alpha", "bravo", "charlie"]

    async def test_pages_with_a_cursor(self, client: AsyncClient, signed_in: User) -> None:
        for n in range(7):
            await add(client, f"word{n:02d}")

        seen: list[str] = []
        cursor: str | None = None
        while True:
            url = f"{WORDS}?limit=3" + (f"&cursor={cursor}" if cursor else "")
            body = (await client.get(url)).json()
            seen.extend(row["word"] for row in body["data"])
            if not body["meta"]["has_more"]:
                break
            cursor = body["meta"]["next_cursor"]

        assert len(seen) == len(set(seen)) == 7

    async def test_counts_only_when_asked(self, client: AsyncClient, signed_in: User) -> None:
        for n in range(4):
            await add(client, f"word{n}")
        assert (await client.get(f"{WORDS}?limit=2")).json()["meta"]["total"] is None
        counted = (await client.get(f"{WORDS}?limit=2&include_total=true")).json()
        assert counted["meta"]["total"] == 4

    async def test_refuses_an_unknown_sort_field(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.get(f"{WORDS}?sort=audio_key")
        assert response.status_code == 422
        assert "word" in response.json()["detail"]

    async def test_refuses_a_limit_over_the_maximum(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        assert (await client.get(f"{WORDS}?limit=500")).status_code == 422

    async def test_sorts_by_version(self, client: AsyncClient, signed_in: User) -> None:
        # How a human checks what sync will deliver next.
        for word in ("charlie", "alpha", "bravo"):
            await add(client, word)
        listed = (await client.get(f"{WORDS}?sort=version")).json()["data"]
        assert [row["word"] for row in listed] == ["charlie", "alpha", "bravo"]


class TestFilters:
    async def test_searches_the_word(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "magnificent")
        await add(client, "bicycle")
        listed = (await client.get(f"{WORDS}?q=magnif")).json()["data"]
        assert [row["word"] for row in listed] == ["magnificent"]

    async def test_does_not_search_the_meaning(self, client: AsyncClient, signed_in: User) -> None:
        """The search box is for finding a word, not a definition.

        It used to match the meaning as well, which made the box unusable
        on the one screen it matters on: a common word appears in dozens of
        other definitions, so the entry being looked for was buried under
        them. Nobody looks a word up here by what it means.
        """
        await add(client, "bicycle", meaning="A vehicle with two wheels.")
        await add(client, "atlas", meaning="A book of maps.")

        assert (await client.get(f"{WORDS}?q=wheels")).json()["data"] == []

        # And the word itself is still found, including as a substring of
        # one -- the point is which column is searched, not how.
        listed = (await client.get(f"{WORDS}?q=cycl")).json()["data"]
        assert [row["word"] for row in listed] == ["bicycle"]

    async def test_search_is_case_insensitive(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "Magnificent")
        assert len((await client.get(f"{WORDS}?q=MAGNIF")).json()["data"]) == 1

    async def test_a_percent_sign_is_not_a_wildcard(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        # Without escaping, this matches every row and the search box lies.
        await add(client, "atlas")
        assert (await client.get(f"{WORDS}?q=%25")).json()["data"] == []

    async def test_filters_by_level(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "atlas", level=1)
        await add(client, "magnificent", level=2, meaning="Impressively elaborate.")
        listed = (await client.get(f"{WORDS}?level=2")).json()["data"]
        assert [row["word"] for row in listed] == ["magnificent"]

    async def test_scope_is_now_an_exact_match(self, client: AsyncClient, signed_in: User) -> None:
        """A word belongs to one contest, so the filter is equality.

        It used to widen: asking for national also returned every word
        marked 'both', because such a word really was in the national list.
        With the bank split there is nothing to widen to, and a word that
        came back from this filter but was not in that contest would be a
        word an examiner could not actually draw.
        """
        await add(client, "statewide", scope="state")
        await add(client, "nationwide", scope="national")

        listed = (await client.get(f"{WORDS}?scope=national")).json()["data"]
        assert [row["word"] for row in listed] == ["nationwide"]

    async def test_the_same_word_can_sit_in_both_contests_in_one_class(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """What the widened unique key is for.

        The national contest's first round shows a phonetic transcription of
        a word the student spells, and the words it uses overlap the audio
        round's list by design. ELEPHANT is a Class 1 state word there and a
        Class 1 national word here. Under the old key -- spelling and class
        only -- the second row was a duplicate, and importing the phonetic
        set would have been rejected a row at a time.
        """
        first = await client.post(
            WORDS, json={"word": "elephant", "level": 1, "scope": "state", "class_number": 1}
        )
        second = await client.post(
            WORDS,
            json={
                "word": "elephant",
                "level": 1,
                "scope": "national",
                "class_number": 1,
                # could be mistaken for ASCII, which is exactly what they
                # are and exactly why the field exists.
                "phonetic": "ˈel.ɪ.fənt",
            },
        )
        assert first.status_code == 201
        assert second.status_code == 201
        assert second.json()["data"]["phonetic"] == "ˈel.ɪ.fənt"

    async def test_the_same_word_twice_in_one_contest_is_still_refused(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """The collision a session can actually see.

        One class, one contest: these two words would be drawn into the same
        round, and the child would be asked to spell the same word twice.
        """
        await client.post(
            WORDS, json={"word": "elephant", "level": 1, "scope": "state", "class_number": 1}
        )
        # Level 2, and with a meaning, so the refusal is the duplicate and
        # not the separate rule that a Level 2 word needs one. Across levels
        # on purpose: the index covers them together, because a session that
        # moved from Level 1 to Level 2 would otherwise ask the same word
        # twice.
        again = await client.post(
            WORDS,
            json={
                "word": "ELEPHANT",
                "meaning": "A large grey animal.",
                "level": 2,
                "scope": "state",
                "class_number": 1,
            },
        )
        assert again.status_code == 409

    async def test_there_is_no_scope_meaning_everything(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        """'both' was that, and it is gone.

        Leaving the filter off is how the portal asks for the whole list;
        'both' as a *query* was only ever meaningful because it was also a
        value a word could hold.
        """
        await add(client, "statewide", scope="state")
        await add(client, "nationwide", scope="national")

        assert (await client.get(f"{WORDS}?scope=both")).status_code == 422
        assert len((await client.get(WORDS)).json()["data"]) == 2

    async def test_filters_by_updated_since(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "older")
        cutoff = datetime.now(UTC) + timedelta(milliseconds=1)
        await add(client, "newer")

        # params=, not an f-string: isoformat() ends in '+00:00' and a raw
        # '+' in a query string decodes as a space, which makes the timestamp
        # unparseable and the request a 422.
        listed = (await client.get(WORDS, params={"updated_since": cutoff.isoformat()})).json()[
            "data"
        ]
        assert [row["word"] for row in listed] == ["newer"]

    async def test_filters_combine(self, client: AsyncClient, signed_in: User) -> None:
        await add(client, "bicycle", level=1, scope="state")
        await add(client, "bicycles", level=1, scope="national")
        listed = (await client.get(f"{WORDS}?q=bicycle&scope=state")).json()["data"]
        assert [row["word"] for row in listed] == ["bicycle"]


# ---------------------------------------------------------------- the audio


class TestAudio:
    async def test_reports_no_audio_before_pt_039(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        row = await add(client, "atlas")
        assert row["has_audio"] is False
        assert row["audio_url"] is None
        assert row["audio_hash"] is None

    async def test_knows_when_a_row_has_audio(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        make_word("atlas", audio_key="words/x/abc.mp3", audio_hash="a" * 64)
        row = (await client.get(WORDS)).json()["data"][0]
        assert row["has_audio"] is True
        assert row["audio_hash"] == "a" * 64

    async def test_hands_the_portal_a_url_it_can_play(
        self,
        app: FastAPI,
        client: AsyncClient,
        settings: Settings,
        signed_in: User,
        make_word: Callable[..., Word],
    ) -> None:
        """The portal plays the recording and only synthesises without one.

        For most of this field's life it was null for every row: it was
        written as a `signer` seam and nothing ever passed a signer, so the
        word table fell back to the browser's voice even where a recording
        existed. The seam is gone; this is what replaced it.
        """
        app.state.settings = settings.model_copy(update={"gcs_words_bucket": "es-words"})
        make_word("atlas", audio_key="words/x/abc.mp3", audio_hash="a" * 64)

        row = (await client.get(WORDS)).json()["data"][0]

        assert row["audio_url"] == "https://storage.googleapis.com/es-words/words/x/abc.mp3"

    async def test_says_null_where_the_environment_serves_no_recordings(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        """GCS_WORDS_BUCKET unset, which is the default in this suite.

        Not a failure: an environment can hold words before its bucket is
        provisioned, and the portal reads a null as "use the browser voice"
        rather than as a broken row.
        """
        make_word("atlas", audio_key="words/x/abc.mp3", audio_hash="a" * 64)
        row = (await client.get(WORDS)).json()["data"][0]
        assert row["audio_url"] is None

    def test_builds_the_same_url_the_examiner_syncs_from(self) -> None:
        from extraschool_api.services.words import audio_url_for

        settings = Settings(
            environment="local",
            secret_key="x" * 32,
            database_url="postgresql+asyncpg://u@localhost/d",  # type: ignore[arg-type]
            gcs_words_bucket="es-words",
        )
        row = Word(word="atlas", level=1, scope="state", audio_key="words/x/abc.mp3")

        assert audio_url_for(row, settings) == (
            "https://storage.googleapis.com/es-words/words/x/abc.mp3"
        )

    def test_a_row_with_no_recording_has_no_url(self) -> None:
        from extraschool_api.services.words import audio_url_for

        settings = Settings(
            environment="local",
            secret_key="x" * 32,
            database_url="postgresql+asyncpg://u@localhost/d",  # type: ignore[arg-type]
            gcs_words_bucket="es-words",
        )
        row = Word(word="atlas", level=1, scope="state")
        assert audio_url_for(row, settings) is None


class TestQueueingTheRecording:
    """Which edits ask for a word to be spoken.

    Reported from testing: a national Level 1 word edited to Level 2 sat on
    "audio pending" for ever. Those words are read from a transcription and
    have no recording by design, so the edit is the first moment one is
    wanted -- and the queue was fired only on a rename. Nothing else would
    have found it either: the backfill runs on a bulk import or by hand,
    never on a timer.
    """

    @staticmethod
    def _queue() -> tuple[object, list[str]]:
        asked: list[str] = []

        class Recording:
            async def enqueue(
                self,
                name: str,
                payload: dict[str, object] | None = None,
                *,
                key: str | None = None,
                delay: object | None = None,
            ) -> str:
                asked.append(name)
                return key or name

        return Recording(), asked

    async def test_promoting_the_reading_round_asks_for_audio(
        self, db_session: AsyncSession, make_word: Callable[..., Word]
    ) -> None:
        row = make_word("atlas", scope="national", level=1, phonetic="ˈæt.ləs")
        queue, asked = self._queue()

        await service.update_word(
            db_session, row.id, {"level": 2, "meaning": "a book of maps"}, queue=queue
        )

        assert asked == ["generate_word_audio"]

    async def test_moving_it_out_of_the_national_round_asks_too(
        self, db_session: AsyncSession, make_word: Callable[..., Word]
    ) -> None:
        # Same hole, different edit: a state Level 1 word is spoken.
        row = make_word("atlas", scope="national", level=1, phonetic="ˈæt.ləs")
        queue, asked = self._queue()

        await service.update_word(db_session, row.id, {"scope": "state"}, queue=queue)

        assert asked == ["generate_word_audio"]

    async def test_a_meaning_fix_still_asks_for_nothing(
        self, db_session: AsyncSession, make_word: Callable[..., Word]
    ) -> None:
        # The guard this must not undo. Correcting a typo does not change how
        # the word is said, and regenerating on every edit would be paying
        # Google to produce the same audio again.
        row = make_word("atlas", level=2, meaning="a book of maps", audio_key="words/x/a.mp3")
        queue, asked = self._queue()

        await service.update_word(
            db_session, row.id, {"meaning": "a book of maps, bound"}, queue=queue
        )

        assert asked == []

    async def test_a_rename_still_asks(
        self, db_session: AsyncSession, make_word: Callable[..., Word]
    ) -> None:
        # The case that always worked: the key is cleared, so the new
        # condition catches it as well.
        row = make_word("atlas", audio_key="words/x/a.mp3", audio_hash="a" * 64)
        queue, asked = self._queue()

        await service.update_word(db_session, row.id, {"word": "atlases"}, queue=queue)

        assert asked == ["generate_word_audio"]


class TestNumberedPages:
    """`?page=` for the portal's word table (PT-040).

    Offset paging is permitted for admin tables up to `OFFSET_ROW_CEILING`,
    and a `< 1 2 ... n >` control cannot be driven by a cursor: it has to ask
    for page 7 without having walked pages 1 to 6.
    """

    async def test_returns_the_requested_page(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        for n in range(1, 8):
            make_word(f"word{n:02d}")

        body = (await client.get("/api/words?page=2&page_size=3&sort=word")).json()

        assert [row["word"] for row in body["data"]] == ["word04", "word05", "word06"]

    async def test_counts_without_being_asked(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        """A numbered pager with no total has one button.

        Unlike the cursor path, where `include_total` is opt-in because it
        costs a second query, the page count *is* the control.
        """
        for n in range(1, 6):
            make_word(f"word{n:02d}")

        body = (await client.get("/api/words?page=1&page_size=2")).json()

        assert body["meta"]["total"] == 5
        assert body["meta"]["has_more"] is True

    async def test_the_last_page_says_there_is_no_more(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        for n in range(1, 6):
            make_word(f"word{n:02d}")

        body = (await client.get("/api/words?page=3&page_size=2")).json()

        assert len(body["data"]) == 1
        assert body["meta"]["has_more"] is False

    async def test_a_page_past_the_end_is_empty_rather_than_an_error(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        """Stale links and a filter applied from page 9 both land here.

        404 would be wrong: the list exists, the page is just beyond it, and
        the total in the same response is what the client needs to recover.
        """
        make_word("atlas")

        body = (await client.get("/api/words?page=50&page_size=20")).json()

        assert body["data"] == []
        assert body["meta"]["total"] == 1

    async def test_carries_no_cursor(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        """Mixing the two schemes gives a page that belongs to neither."""
        for n in range(1, 4):
            make_word(f"word{n:02d}")

        body = (await client.get("/api/words?page=1&page_size=1")).json()

        assert body["meta"]["next_cursor"] is None

    async def test_page_wins_over_cursor(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        for n in range(1, 6):
            make_word(f"word{n:02d}")

        first = (await client.get("/api/words?limit=2&sort=word")).json()
        cursor = first["meta"]["next_cursor"]
        assert cursor

        body = (await client.get(f"/api/words?page=1&page_size=2&sort=word&cursor={cursor}")).json()

        assert [row["word"] for row in body["data"]] == ["word01", "word02"]

    async def test_honours_the_filters(
        self, client: AsyncClient, signed_in: User, make_word: Callable[..., Word]
    ) -> None:
        make_word("atlas", level=1)
        make_word("borrow", level=2, meaning="to take")
        make_word("candle", level=2, meaning="wax")

        body = (await client.get("/api/words?page=1&page_size=10&level=2&sort=word")).json()

        assert [row["word"] for row in body["data"]] == ["borrow", "candle"]
        assert body["meta"]["total"] == 2

    async def test_rejects_an_unknown_sort_field(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        response = await client.get("/api/words?page=1&sort=nonsense")
        assert response.status_code == 422

    async def test_refuses_a_page_size_above_the_cap(
        self, client: AsyncClient, signed_in: User
    ) -> None:
        assert (await client.get("/api/words?page=1&page_size=500")).status_code == 422

    async def test_refuses_page_zero(self, client: AsyncClient, signed_in: User) -> None:
        """1-based, because the pager it drives is."""
        assert (await client.get("/api/words?page=0")).status_code == 422

    async def test_refuses_only_above_the_ceiling(
        self,
        client: AsyncClient,
        signed_in: User,
        make_word: Callable[..., Word],
        monkeypatch: pytest.MonkeyPatch,
    ) -> None:
        """The same list is a 422 or a 200 depending only on the ceiling.

        This is what took the portal's word table off the screen on
        2026-11-17: the list passed 10,000 rows and every page became a 422,
        so the organiser saw an error where the words should be. Seeding
        twelve thousand rows here would make the suite slow for one
        assertion, so the ceiling is moved to meet the fixture instead --
        three rows against a ceiling of two is the same condition.

        Both directions are asserted. Only checking the 200 would pass
        against a guard that had been deleted rather than raised, and the
        guard is the point: past some size a numbered pager is the wrong
        control, and a refusal naming the limit beats a page that hangs.
        """
        for n in range(1, 4):
            make_word(f"word{n:02d}")

        monkeypatch.setattr(pagination, "OFFSET_ROW_CEILING", 2)
        over = await client.get("/api/words?page=1&page_size=2")
        assert over.status_code == 422
        assert "numbered pages" in over.json()["detail"]

        monkeypatch.setattr(pagination, "OFFSET_ROW_CEILING", 3)
        assert (await client.get("/api/words?page=1&page_size=2")).status_code == 200

    def test_the_ceiling_is_above_the_live_word_list(self) -> None:
        """A number chosen for a list that no longer exists is not a guard.

        The live list was 12,618 words on 2026-11-17 and grows as handbooks
        are added. Pinned so that lowering the ceiling back under the real
        list fails here rather than in the portal.
        """
        assert pagination.OFFSET_ROW_CEILING >= 100_000

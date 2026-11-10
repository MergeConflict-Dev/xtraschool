"""Keyset pagination, the sort whitelist, filters and cached totals (SH-012).

The tests that matter here are the ones that walk every page and check what
came back as a whole. A single page looks right in almost every broken
implementation; it is the seam between page one and page two that loses a row
or shows it twice, and nothing about a correct-looking page tells you which.

`users` is the table under test only because it is the one that exists. SH-012
ships before anything that needs it -- PT-038's words list is the first real
caller -- and a test that waited for its first caller would arrive after the
bugs did.
"""

from __future__ import annotations

import uuid
from collections.abc import AsyncIterator, Iterator
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal

import pytest
import pytest_asyncio
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient
from sqlalchemy import select
from sqlalchemy.engine import Engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.orm import Session as SyncSession

from extraschool_api.api.errors import ProblemError
from extraschool_api.api.filters import between, compact, in_any, search
from extraschool_api.api.pagination import (
    DEFAULT_LIMIT,
    MAX_LIMIT,
    PageParams,
    PageParamsDep,
    Sorting,
    TotalCache,
    decode_cursor,
    encode_cursor,
    paginate,
)
from extraschool_api.db import get_engine
from extraschool_api.main import create_app
from extraschool_api.models.user import User
from extraschool_api.settings import Settings

EPOCH = datetime(2026, 1, 1, 9, 0, tzinfo=UTC)

#: Built at import time, like a real endpoint's would be, so that a mistake
#: in the whitelist is an import error rather than a 422 for a user.
BY_TIME = Sorting(
    {"created_at": User.created_at, "name": User.name, "email": User.email},
    tiebreaker=User.id,
    default="-created_at",
)

#: The fingerprint BY_TIME's default produces. Written out rather than taken
#: from the object, so a change to how fingerprints are built fails here
#: rather than being silently agreed with by both sides.
FP = "created_at:desc,id:desc"


# ------------------------------------------------------------------ fixtures


@pytest_asyncio.fixture
async def db(app: FastAPI) -> AsyncIterator[AsyncSession]:
    """A session on the engine the app opened, via its public accessor."""
    maker = async_sessionmaker(get_engine(), expire_on_commit=False)
    async with maker() as session:
        yield session


@pytest.fixture
def seed(sync_engine: Engine) -> Iterator[object]:
    """Insert users with timestamps this test chose.

    `created_at` has a server default, which is right for production and
    useless here: every row would land in the same microsecond-ish instant
    and the ordering under test would be an accident of insert speed.
    """

    def _seed(
        count: int, *, spacing: timedelta | None = timedelta(minutes=1), prefix: str = "u"
    ) -> list[uuid.UUID]:
        with SyncSession(sync_engine) as session:
            made: list[User] = []
            for index in range(count):
                stamp = EPOCH + (spacing * index if spacing else timedelta())
                user = User(
                    email=f"{prefix}{index:03d}@test.example",
                    name=f"{prefix} {index:03d}",
                    password_hash=None,
                    created_at=stamp,
                    updated_at=stamp,
                )
                session.add(user)
                made.append(user)
            session.commit()
            return [user.id for user in made]

    return _seed


async def walk(
    db: AsyncSession, *, limit: int, sort: str | None = None, include_total: bool = False
) -> tuple[list[uuid.UUID], int]:
    """Page all the way to the end, returning every id in the order seen.

    Also returns the number of requests it took, because "did it terminate"
    and "did it terminate for the right reason" are different questions: a
    paginator that never sets has_more loops until the guard below trips.
    """
    seen: list[uuid.UUID] = []
    cursor: str | None = None
    requests = 0

    while True:
        requests += 1
        if requests > 100:
            raise AssertionError("pagination did not terminate")
        result = await paginate(
            db,
            select(User).where(User.deleted_at.is_(None)),
            params=PageParams(limit=limit, cursor=cursor, sort=sort, include_total=include_total),
            sorting=BY_TIME,
            cache=TotalCache(),
        )
        seen.extend(row.id for row in result.rows)
        if not result.meta.has_more:
            assert result.meta.next_cursor is None
            break
        cursor = result.meta.next_cursor
        assert cursor is not None

    return seen, requests


# -------------------------------------------------------------------- cursor


class TestCursor:
    @pytest.mark.parametrize(
        "value",
        [
            datetime(2026, 3, 4, 5, 6, 7, tzinfo=UTC),
            date(2026, 3, 4),
            uuid.uuid4(),
            Decimal("12.345"),
            "a string",
            42,
            True,
            None,
        ],
    )
    def test_survives_a_round_trip(self, value: object) -> None:
        # Tagged encoding exists because JSON hands back a string for most of
        # these, and a string bound against a timestamptz column is either an
        # error or a cast nobody asked for.
        token = encode_cursor(FP, [value, uuid.uuid4()])
        back = decode_cursor(token, FP, 2)
        assert back[0] == value

    def test_carries_no_padding(self) -> None:
        token = encode_cursor(FP, [EPOCH, uuid.uuid4()])
        assert "=" not in token

    def test_round_trips_a_three_key_sort(self) -> None:
        values = [2, "word", uuid.uuid4()]
        token = encode_cursor("level:desc,word:asc,id:desc", values)
        assert decode_cursor(token, "level:desc,word:asc,id:desc", 3) == values

    def test_refuses_a_cursor_from_a_different_sort(self) -> None:
        # Paging into -created_at and then switching to ?sort=name would
        # otherwise compare a timestamp against a name column.
        token = encode_cursor(FP, [EPOCH, uuid.uuid4()])
        with pytest.raises(ProblemError) as caught:
            decode_cursor(token, "name:asc,id:asc", 2)
        assert caught.value.status_code == 422

    def test_refuses_a_cursor_from_the_other_direction(self) -> None:
        token = encode_cursor(FP, [EPOCH, uuid.uuid4()])
        with pytest.raises(ProblemError):
            decode_cursor(token, "created_at:asc,id:asc", 2)

    def test_refuses_a_cursor_with_the_wrong_arity(self) -> None:
        """Same fields, one fewer value.

        Reachable by hand-editing a cursor, and without the check it would
        reach zip(strict=True) inside the predicate as a 500 instead of a 422.
        """
        token = encode_cursor(FP, [EPOCH])
        with pytest.raises(ProblemError):
            decode_cursor(token, FP, 2)

    @pytest.mark.parametrize("token", ["", "!!!not base64!!!", "YWJj", "e30"])
    def test_refuses_rubbish(self, token: str) -> None:
        with pytest.raises(ProblemError) as caught:
            decode_cursor(token, FP, 2)
        assert caught.value.status_code == 422

    def test_says_nothing_about_why(self) -> None:
        """One message for every failure.

        A client cannot act on the difference between "not base64" and
        "issued for another sort", and spelling it out only helps somebody
        probing the format.
        """
        with pytest.raises(ProblemError) as caught:
            decode_cursor("YWJj", FP, 2)
        assert "no longer valid" in caught.value.detail

    def test_refuses_a_type_it_cannot_read_back(self) -> None:
        with pytest.raises(TypeError):
            encode_cursor(FP, [{"a": "dict"}, uuid.uuid4()])


# ---------------------------------------------------------------------- sort


class TestSorting:
    def test_rejects_a_field_not_on_the_whitelist(self) -> None:
        # getattr(Model, field) would have reached password_hash.
        with pytest.raises(ProblemError) as caught:
            BY_TIME.resolve("password_hash")
        assert caught.value.status_code == 422
        assert "created_at" in caught.value.detail

    def test_names_what_is_allowed(self) -> None:
        with pytest.raises(ProblemError) as caught:
            BY_TIME.resolve("nonsense")
        assert "created_at" in caught.value.detail
        assert "name" in caught.value.detail

    def test_falls_back_to_the_default(self) -> None:
        assert BY_TIME.resolve(None).fingerprint == FP
        assert BY_TIME.resolve("").fingerprint == FP

    def test_reads_the_minus_prefix(self) -> None:
        assert BY_TIME.resolve("name").fingerprint == "name:asc,id:asc"
        assert BY_TIME.resolve("-name").fingerprint == "name:desc,id:desc"

    def test_always_appends_the_tiebreaker(self) -> None:
        # Rule 1. Without it the ORDER BY is not total and pages overlap.
        assert BY_TIME.resolve("name").keys[-1].name == "id"

    def test_reads_several_fields(self) -> None:
        """DEVELOPMENT.md 3.2 spells the format `?sort=-total,name`."""
        resolved = BY_TIME.resolve("-name,email")
        assert resolved.fingerprint == "name:desc,email:asc,id:desc"
        assert [k.name for k in resolved.keys] == ["name", "email", "id"]

    def test_tiebreaker_follows_the_primary_direction(self) -> None:
        # Which is what keeps the common single-field case on the
        # row-comparison fast path.
        assert BY_TIME.resolve("name,email").keys[-1].descending is False
        assert BY_TIME.resolve("-name,email").keys[-1].descending is True

    def test_refuses_more_fields_than_it_will_index_for(self) -> None:
        with pytest.raises(ProblemError, match="at most"):
            BY_TIME.resolve("name,email,created_at,name")

    def test_refuses_the_same_field_twice(self) -> None:
        with pytest.raises(ProblemError, match="twice"):
            BY_TIME.resolve("name,-name")

    def test_refuses_an_entirely_empty_sort(self) -> None:
        with pytest.raises(ProblemError):
            BY_TIME.resolve(",, ,")

    def test_one_direction_compiles_to_a_row_comparison(self) -> None:
        """The fast path: Postgres answers `(a, id) < ($1, $2)` from one
        composite index."""
        clause = BY_TIME.resolve("-name").after(["x", uuid.uuid4()])
        rendered = str(clause)
        assert " OR " not in rendered
        assert rendered.strip().startswith("(")

    def test_mixed_directions_expand_to_an_or_chain(self) -> None:
        """A row constructor has one direction for the whole tuple, so
        `-name,email` cannot be written that way at all."""
        clause = BY_TIME.resolve("-name,email").after(["x", "y", uuid.uuid4()])
        rendered = str(clause)
        assert " OR " in rendered
        assert rendered.count("OR") == 2  # one branch per key after the first

    def test_refuses_a_nullable_column(self) -> None:
        """A null in the sort column silently drops the row from every page
        after the first, because `(NULL, x) < (y, z)` is NULL, not false."""
        with pytest.raises(ValueError, match="nullable"):
            Sorting(
                {"last_login_at": User.last_login_at}, tiebreaker=User.id, default="last_login_at"
            )

    def test_refuses_an_empty_whitelist(self) -> None:
        with pytest.raises(ValueError, match="at least one"):
            Sorting({}, tiebreaker=User.id, default="id")

    def test_a_bad_default_fails_at_construction(self) -> None:
        # Not at the first request, where it would be a user's 422.
        with pytest.raises(ProblemError):
            Sorting({"name": User.name}, tiebreaker=User.id, default="nope")


# ----------------------------------------------------------------- the pages


class TestPaging:
    async def test_empty_table(self, db: AsyncSession) -> None:
        seen, requests = await walk(db, limit=10)
        assert seen == []
        assert requests == 1

    async def test_fewer_rows_than_the_limit(self, db: AsyncSession, seed) -> None:
        seed(3)
        result = await paginate(
            db,
            select(User),
            params=PageParams(limit=10, cursor=None, sort=None, include_total=False),
            sorting=BY_TIME,
        )
        assert len(result.rows) == 3
        assert result.meta.has_more is False
        assert result.meta.next_cursor is None

    async def test_exactly_one_full_page_is_the_last_page(self, db: AsyncSession, seed) -> None:
        """The off-by-one that costs an extra round trip, or an infinite loop.

        With exactly `limit` rows, a paginator that decides has_more by
        `len(rows) == limit` claims another page, serves an empty one, and
        either loops or shows a dead "next" button.
        """
        seed(5)
        result = await paginate(
            db,
            select(User),
            params=PageParams(limit=5, cursor=None, sort=None, include_total=False),
            sorting=BY_TIME,
        )
        assert len(result.rows) == 5
        assert result.meta.has_more is False
        assert result.meta.next_cursor is None

    async def test_walks_every_row_exactly_once(self, db: AsyncSession, seed) -> None:
        ids = seed(10)
        seen, requests = await walk(db, limit=3)
        assert len(seen) == len(set(seen)) == 10
        # Newest first, so the reverse of insertion order.
        assert seen == list(reversed(ids))
        assert requests == 4

    async def test_ascending_is_the_exact_reverse(self, db: AsyncSession, seed) -> None:
        ids = seed(7)
        seen, _ = await walk(db, limit=2, sort="created_at")
        assert seen == ids

    async def test_sorting_by_another_column(self, db: AsyncSession, seed) -> None:
        seed(6)
        seen, _ = await walk(db, limit=2, sort="name")
        names = [
            (await db.execute(select(User.name).where(User.id == row_id))).scalar_one()
            for row_id in seen
        ]
        assert names == sorted(names)

    async def test_ties_on_the_sort_key_lose_nobody(self, db: AsyncSession, seed) -> None:
        """Ten rows sharing one timestamp, paged three at a time.

        Without the id tiebreaker the ORDER BY is not total: Postgres is free
        to return the tied rows in one order for the query that ends page one
        and another for the query that starts page two. Rows are then skipped
        or repeated, and only a full walk shows it -- every individual page
        looks perfectly reasonable.
        """
        ids = seed(10, spacing=None)
        seen, _ = await walk(db, limit=3)
        assert len(seen) == 10
        assert set(seen) == set(ids)
        assert len(set(seen)) == 10

    async def test_walks_a_mixed_direction_sort(self, db: AsyncSession, seed) -> None:
        """`-created_at,email` — the case the OR-chain exists for.

        Every row shares one of two timestamps, so the second key decides
        most of the order and the seam between pages lands inside a tie group
        rather than politely between two of them.
        """
        with_time_a = seed(6, spacing=None, prefix="a")
        with_time_b = seed(6, spacing=None, prefix="b")
        # 'b' rows were inserted second but share EPOCH with the 'a' rows,
        # because spacing=None pins both groups to it.
        assert len(with_time_a) == len(with_time_b) == 6

        seen, _ = await walk(db, limit=4, sort="-created_at,email")
        assert len(seen) == 12
        assert len(set(seen)) == 12

        emails = [
            (await db.execute(select(User.email).where(User.id == row_id))).scalar_one()
            for row_id in seen
        ]
        assert emails == sorted(emails)

    async def test_mixed_direction_pages_match_one_big_query(self, db: AsyncSession, seed) -> None:
        """The order a paged walk produces is the order of the whole list.

        Paging is only correct if it is indistinguishable from reading
        everything at once, and that is the assertion worth making -- not
        that each page looked plausible.
        """
        seed(11, spacing=None)
        seen, _ = await walk(db, limit=3, sort="-created_at,email")
        whole = (
            (
                await db.execute(
                    select(User).order_by(User.created_at.desc(), User.email.asc(), User.id.desc())
                )
            )
            .scalars()
            .all()
        )
        assert seen == [row.id for row in whole]

    async def test_ties_are_stable_across_repeated_walks(self, db: AsyncSession, seed) -> None:
        seed(12, spacing=None)
        first, _ = await walk(db, limit=5)
        second, _ = await walk(db, limit=5)
        assert first == second

    async def test_a_filter_applies_to_every_page(self, db: AsyncSession, seed) -> None:
        seed(4, prefix="keep")
        seed(4, prefix="drop")
        seen: list[uuid.UUID] = []
        cursor: str | None = None
        while True:
            result = await paginate(
                db,
                select(User).where(User.email.like("keep%")),
                params=PageParams(limit=3, cursor=cursor, sort=None, include_total=False),
                sorting=BY_TIME,
            )
            seen.extend(row.id for row in result.rows)
            if not result.meta.has_more:
                break
            cursor = result.meta.next_cursor
        assert len(seen) == 4


# --------------------------------------------------------------- the totals


class TestTotals:
    async def test_absent_unless_asked_for(self, db: AsyncSession, seed) -> None:
        seed(3)
        result = await paginate(
            db,
            select(User),
            params=PageParams(limit=2, cursor=None, sort=None, include_total=False),
            sorting=BY_TIME,
        )
        assert result.meta.total is None

    async def test_counts_the_whole_match_not_the_page(self, db: AsyncSession, seed) -> None:
        seed(7)
        result = await paginate(
            db,
            select(User),
            params=PageParams(limit=2, cursor=None, sort=None, include_total=True),
            sorting=BY_TIME,
            cache=TotalCache(),
        )
        assert len(result.rows) == 2
        assert result.meta.total == 7

    async def test_respects_the_filter(self, db: AsyncSession, seed) -> None:
        seed(5, prefix="keep")
        seed(3, prefix="drop")
        result = await paginate(
            db,
            select(User).where(User.email.like("keep%")),
            params=PageParams(limit=2, cursor=None, sort=None, include_total=True),
            sorting=BY_TIME,
            cache=TotalCache(),
        )
        assert result.meta.total == 5


class TestTotalCache:
    def test_returns_what_was_put_in(self) -> None:
        cache = TotalCache()
        cache.put("k", 12)
        assert cache.get("k") == 12

    def test_misses_an_unknown_key(self) -> None:
        assert TotalCache().get("nope") is None

    def test_forgets_after_the_ttl(self) -> None:
        cache = TotalCache(ttl=-1.0)  # already expired when stored
        cache.put("k", 12)
        assert cache.get("k") is None

    def test_evicts_the_least_recently_used(self) -> None:
        # Bounded because the key includes filter values: a search box
        # sending a request per keystroke would otherwise grow it forever.
        cache = TotalCache(max_entries=2)
        cache.put("a", 1)
        cache.put("b", 2)
        cache.get("a")  # 'a' is now the more recently used of the two
        cache.put("c", 3)
        assert cache.get("b") is None
        assert cache.get("a") == 1
        assert cache.get("c") == 3

    async def test_a_second_ask_does_not_hit_the_database(self, db: AsyncSession, seed) -> None:
        """The point of the cache, demonstrated rather than asserted about.

        The row count changes underneath it and the answer does not, which is
        only acceptable because a total is advisory -- see the note on
        TOTAL_TTL_SECONDS.
        """
        seed(4)
        cache = TotalCache()
        params = PageParams(limit=2, cursor=None, sort=None, include_total=True)

        first = await paginate(db, select(User), params=params, sorting=BY_TIME, cache=cache)
        assert first.meta.total == 4

        seed(3, prefix="later")
        second = await paginate(db, select(User), params=params, sorting=BY_TIME, cache=cache)
        assert second.meta.total == 4  # served from the cache

        third = await paginate(db, select(User), params=params, sorting=BY_TIME, cache=TotalCache())
        assert third.meta.total == 7  # a cold cache sees the truth

    async def test_different_filters_do_not_share_an_entry(self, db: AsyncSession, seed) -> None:
        seed(5, prefix="keep")
        seed(3, prefix="drop")
        cache = TotalCache()
        params = PageParams(limit=2, cursor=None, sort=None, include_total=True)

        kept = await paginate(
            db,
            select(User).where(User.email.like("keep%")),
            params=params,
            sorting=BY_TIME,
            cache=cache,
        )
        dropped = await paginate(
            db,
            select(User).where(User.email.like("drop%")),
            params=params,
            sorting=BY_TIME,
            cache=cache,
        )
        assert kept.meta.total == 5
        assert dropped.meta.total == 3


# ------------------------------------------------------------- the dependency


@pytest_asyncio.fixture
async def paged_client(settings: Settings) -> AsyncIterator[AsyncClient]:
    """A real app with one route, so FastAPI's own validation is in the path.

    The limit cap is `le=MAX_LIMIT` on the Query, enforced by FastAPI before
    the function body runs. Calling page_params() directly would skip exactly
    the thing under test.
    """
    application = create_app(settings)

    @application.get("/test/paged")
    async def _paged(params: PageParamsDep) -> dict:
        return {
            "data": [],
            "meta": {"limit": params.limit, "sort": params.sort, "total": params.include_total},
        }

    async with application.router.lifespan_context(application):
        transport = ASGITransport(app=application)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


class TestPageParams:
    async def test_defaults(self, paged_client: AsyncClient) -> None:
        # DEVELOPMENT.md 3.2: "Max limit 200; default 25".
        body = (await paged_client.get("/test/paged")).json()
        assert body["meta"]["limit"] == DEFAULT_LIMIT == 25
        assert body["meta"]["sort"] is None
        assert body["meta"]["total"] is False

    async def test_accepts_the_maximum(self, paged_client: AsyncClient) -> None:
        response = await paged_client.get(f"/test/paged?limit={MAX_LIMIT}")
        assert response.status_code == 200
        assert response.json()["meta"]["limit"] == MAX_LIMIT

    async def test_refuses_more_than_the_maximum(self, paged_client: AsyncClient) -> None:
        """422, not a silent clamp.

        Clamping looks friendlier and is not: the client asked for 500, got
        200, and nothing in the response says the question was changed.
        """
        response = await paged_client.get("/test/paged?limit=500")
        assert response.status_code == 422
        assert response.json()["code"] == "validation_failed"

    @pytest.mark.parametrize("limit", ["0", "-1", "abc"])
    async def test_refuses_a_nonsense_limit(self, paged_client: AsyncClient, limit: str) -> None:
        assert (await paged_client.get(f"/test/paged?limit={limit}")).status_code == 422

    async def test_is_in_the_openapi_schema(self, paged_client: AsyncClient) -> None:
        # It has to be, or the generated TypeScript client (SH-018) cannot
        # page at all.
        schema = (await paged_client.get("/openapi.json")).json()
        names = {p["name"] for p in schema["paths"]["/test/paged"]["get"]["parameters"]}
        assert names == {"limit", "cursor", "sort", "include_total"}


# ------------------------------------------------------------------- filters


class TestFilters:
    def test_search_is_none_when_nothing_was_typed(self) -> None:
        assert search(None, User.name) is None
        assert search("   ", User.name) is None

    def test_search_escapes_the_wildcards(self) -> None:
        # Without this, a user typing 100% matches every row, and an
        # underscore quietly becomes "any character".
        clause = search("100%_x", User.name)
        rendered = str(clause.compile(compile_kwargs={"literal_binds": True}))
        assert r"\%" in rendered
        assert r"\_" in rendered

    def test_search_spans_several_columns(self) -> None:
        clause = search("ana", User.name, User.email)
        rendered = str(clause)
        assert "users.name" in rendered
        assert "users.email" in rendered
        assert " OR " in rendered

    def test_search_needs_a_column(self) -> None:
        with pytest.raises(ValueError, match="at least one column"):
            search("x")

    def test_in_any_ignores_an_empty_list(self) -> None:
        """`?scope=` with no value means no filter, not `IN ()`.

        The two are opposites: one shows everything, the other shows nothing.
        """
        assert in_any(User.name, None) is None
        assert in_any(User.name, []) is None

    def test_in_any_builds_the_clause(self) -> None:
        assert "IN" in str(in_any(User.name, ["a", "b"]))

    def test_between_is_half_open(self) -> None:
        clauses = between(User.created_at, EPOCH, EPOCH + timedelta(days=1))
        rendered = " ".join(str(c) for c in clauses)
        assert ">=" in rendered
        assert "<" in rendered
        assert "<=" not in rendered

    def test_between_takes_either_end_alone(self) -> None:
        assert len(between(User.created_at, EPOCH, None)) == 1
        assert len(between(User.created_at, None, EPOCH)) == 1
        assert between(User.created_at) == []

    def test_compact_drops_the_nones_and_flattens(self) -> None:
        clauses = compact(
            search(None, User.name),
            in_any(User.name, ["a"]),
            between(User.created_at, EPOCH, None),
        )
        assert len(clauses) == 2

    async def test_filters_and_paging_compose(self, db: AsyncSession, seed) -> None:
        seed(4, prefix="anna")
        seed(4, prefix="brian")
        clauses = compact(search("anna", User.name))
        result = await paginate(
            db,
            select(User).where(*clauses),
            params=PageParams(limit=10, cursor=None, sort=None, include_total=True),
            sorting=BY_TIME,
            cache=TotalCache(),
        )
        assert len(result.rows) == 4
        assert result.meta.total == 4

"""Keyset pagination, a sort whitelist, and cached totals (SH-012).

DEVELOPMENT.md section 3.2, made executable. Every list endpoint in this API
takes `?limit=&cursor=&sort=&include_total=` and answers with
`meta: { next_cursor, has_more, total? }`.

Keyset, not offset. `OFFSET 10000` makes Postgres walk and discard ten
thousand rows before returning anything, so the last page of a long list is
the slowest one -- and the lists that get long here are exactly the ones
somebody is paging to the end of, looking for the entry that did not scan.
Worse, offset paging over a table that is being written to shows a row twice
or skips it entirely, because the window moves while the data does. An
examiner uploading sessions while an organiser reads the list is not an edge
case, it is a Saturday.

(Offset paging for admin tables is a separate helper further down, not a
flag on this one: the two answer different questions and share only their
sort whitelist.)

The shape of a page:

    GET /api/words?limit=25&sort=-level,word&cursor=eyJ...

    { "data": [...],
      "meta": { "next_cursor": "eyJ...", "has_more": true, "total": null } }

Three rules make it correct, and all three are easy to leave out:

1. **The sort must be total.** Ordering by `created_at` alone, with two rows
   sharing a timestamp, leaves their relative order up to Postgres -- and it
   may answer differently for the query that ends page one and the query that
   starts page two. A row then appears twice, or never. Every sort here ends
   with the id, and it is not optional. There is a test that deletes it and
   watches seven rows out of ten disappear.

2. **The comparison must match the ORDER BY exactly**, including direction,
   for every key. Where all the keys run the same way this compiles to one
   row comparison, `(a, b, id) < ($1, $2, $3)`, which Postgres answers from a
   composite index. Mixed directions -- `?sort=-level,word` -- cannot be
   written that way at all, and get the expanded form:

       a < $1 OR (a = $1 AND b > $2) OR (a = $1 AND b = $2 AND id < $3)

   Correct either way; the fast path is taken when it is available rather
   than being the only thing that works.

3. **The cursor remembers which sort issued it.** Paging two rows into
   `?sort=-created_at` and then switching to `?sort=name` with the old cursor
   would compare a timestamp against a name column. The cursor carries a
   fingerprint of the whole sort and is rejected if it does not match.

Sortable columns must be NOT NULL. In SQL, `(NULL, x) < (y, z)` is NULL, not
false, so a null in the sort column silently drops the row from every page
after the first. Rather than generate the NULLS FIRST/LAST handling that
makes nullable columns work -- and the index to match -- this refuses them at
startup, where the error is a developer's problem rather than a missing row
nobody notices.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import json
import time
import uuid
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Any

from fastapi import Depends, Query
from sqlalchemy import ColumnElement, Select, and_, func, literal, or_, select, tuple_
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import InstrumentedAttribute

from extraschool_api.api.envelope import PageMeta
from extraschool_api.api.errors import ErrorCode, ProblemError

#: Section 3.2: "Max `limit` 200; default 25".
DEFAULT_LIMIT = 25
MAX_LIMIT = 200

#: How many columns one `?sort=` may name, before the id is appended. Three is
#: already more than any screen in DESIGN.md asks for, and each one adds a
#: branch to the expanded predicate and a column to the index that has to
#: support it.
MAX_SORT_FIELDS = 3

#: Section 3.2: totals are "cached 30 s". Short on purpose -- a count is a
#: decoration on a list, and one that is thirty seconds stale is better than
#: one that costs a sequential scan on every keystroke of a search box.
TOTAL_TTL_SECONDS = 30.0
TOTAL_CACHE_ENTRIES = 512


# --------------------------------------------------------------- the cursor


def _encode_value(value: Any) -> list[Any]:
    """A value and the tag that says how to read it back.

    Tagged rather than inferred, because what comes back out of JSON is a
    string either way and the column it is compared against is not. Binding a
    string where Postgres wants timestamptz either errors or, worse, casts
    something plausible.
    """
    if isinstance(value, datetime):
        return ["dt", value.isoformat()]
    if isinstance(value, date):
        return ["d", value.isoformat()]
    if isinstance(value, uuid.UUID):
        return ["u", str(value)]
    if isinstance(value, Decimal):
        return ["n", str(value)]
    if isinstance(value, bool | int | float | str) or value is None:
        return ["r", value]
    # Anything else is a column type this helper has not been taught. Raising
    # here is a developer-time failure; returning str(value) would be a
    # runtime one, on the second page, in production.
    raise TypeError(f"cannot put {type(value).__name__} in a cursor")


def _decode_value(tagged: Any) -> Any:
    match tagged:
        case ["dt", str(text)]:
            return datetime.fromisoformat(text)
        case ["d", str(text)]:
            return date.fromisoformat(text)
        case ["u", str(text)]:
            return uuid.UUID(text)
        case ["n", str(text)]:
            return Decimal(text)
        case ["r", value]:
            return value
        case _:
            raise ValueError("bad cursor value")


def encode_cursor(fingerprint: str, values: Sequence[Any]) -> str:
    payload = json.dumps(
        {"k": fingerprint, "v": [_encode_value(v) for v in values]},
        separators=(",", ":"),
    )
    # urlsafe and unpadded: a cursor travels in a query string, and '=' there
    # is legal but gets double-encoded by enough clients to be a nuisance.
    return base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")


def decode_cursor(cursor: str, fingerprint: str, arity: int) -> list[Any]:
    """The values the next page starts after, one per sort key.

    Every failure is the same 422. A client cannot do anything useful with
    the difference between "not base64" and "issued for another sort", and
    describing which part of the format was wrong only helps somebody
    probing the shape of it.
    """
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode()))
        if payload["k"] != fingerprint:
            raise ValueError("cursor was issued for a different sort")
        values = [_decode_value(v) for v in payload["v"]]
        if len(values) != arity:
            raise ValueError("cursor has the wrong number of values")
    except (
        KeyError,
        IndexError,
        TypeError,
        ValueError,
        binascii.Error,
        UnicodeDecodeError,
    ) as exc:
        raise ProblemError(
            422,
            ErrorCode.VALIDATION_FAILED,
            "That page link is no longer valid. Go back to the first page.",
        ) from exc
    return values


# ----------------------------------------------------------------- the sort


@dataclass(frozen=True)
class SortKey:
    name: str
    descending: bool
    column: InstrumentedAttribute[Any]


@dataclass(frozen=True)
class ResolvedSort:
    """The requested keys, with the id tiebreaker already appended."""

    keys: tuple[SortKey, ...]

    @property
    def fingerprint(self) -> str:
        """What the cursor records, so a changed sort invalidates it."""
        return ",".join(f"{k.name}:{'desc' if k.descending else 'asc'}" for k in self.keys)

    @property
    def order_by(self) -> list[Any]:
        return [k.column.desc() if k.descending else k.column.asc() for k in self.keys]

    def values_of(self, row: Any) -> list[Any]:
        return [getattr(row, k.column.key) for k in self.keys]

    def after(self, values: Sequence[Any]) -> ColumnElement[bool]:
        """`WHERE` clause for "strictly after this row, in this order".

        The fast path is the row comparison. It is only available when every
        key runs the same way, because SQL's `(a, b) < (x, y)` has one
        direction for the whole tuple -- there is no per-column ASC/DESC in a
        row constructor.
        """
        literals = [literal(v, type_=k.column.type) for k, v in zip(self.keys, values, strict=True)]
        directions = {k.descending for k in self.keys}

        if len(directions) == 1:
            row = tuple_(*(k.column for k in self.keys))
            after = tuple_(*literals)
            return row < after if self.keys[0].descending else row > after

        # Mixed directions. Each branch pins the keys before it to equality
        # and compares the next one, which is exactly what "the row after
        # this one in this ordering" means when the orderings disagree.
        branches: list[ColumnElement[bool]] = []
        for index, key in enumerate(self.keys):
            equals = [self.keys[before].column == literals[before] for before in range(index)]
            compare = (
                key.column < literals[index] if key.descending else key.column > literals[index]
            )
            branches.append(and_(*equals, compare) if equals else compare)
        return or_(*branches)


def _is_nullable(column: InstrumentedAttribute[Any]) -> bool:
    try:
        return any(c.nullable for c in column.property.columns)
    except AttributeError:
        # A hybrid or an expression rather than a mapped column. Nullability
        # cannot be read, so it is the caller's problem to have checked.
        return False


class Sorting:
    """The whitelist of columns an endpoint will sort by.

    A whitelist, not a lookup by attribute name. `getattr(Model, field)` with
    a user-supplied string reaches `password_hash` and `__class__` as readily
    as `name`, and the ORDER BY it produces is both an information leak and a
    way to make the database do arbitrary work.
    """

    def __init__(
        self,
        fields: Mapping[str, InstrumentedAttribute[Any]],
        *,
        tiebreaker: InstrumentedAttribute[Any],
        default: str,
    ) -> None:
        if not fields:
            raise ValueError("a Sorting needs at least one field")

        for name, column in fields.items():
            if _is_nullable(column):
                raise ValueError(
                    f"sort field {name!r} is nullable; keyset pagination would drop rows "
                    "(see the module docstring)"
                )
        if _is_nullable(tiebreaker):
            raise ValueError("the tiebreaker must be NOT NULL")

        self._fields = dict(fields)
        self._tiebreaker = tiebreaker
        # Parsed now rather than on the first request, so a typo in a default
        # is a failure at import time and not a 422 for a user.
        self._default = self._parse(default)

    @property
    def allowed(self) -> list[str]:
        return sorted(self._fields)

    def _invalid(self, detail: str) -> ProblemError:
        return ProblemError(422, ErrorCode.VALIDATION_FAILED, detail)

    def _parse(self, sort: str) -> ResolvedSort:
        parts = [part.strip() for part in sort.split(",") if part.strip()]
        if not parts:
            raise self._invalid("The sort order was empty.")
        if len(parts) > MAX_SORT_FIELDS:
            raise self._invalid(f"Sort by at most {MAX_SORT_FIELDS} fields at a time.")

        keys: list[SortKey] = []
        seen: set[str] = set()
        for part in parts:
            descending = part.startswith("-")
            name = part[1:] if descending else part
            column = self._fields.get(name)
            if column is None:
                raise self._invalid(
                    f"Cannot sort by {name!r}. Try one of: {', '.join(self.allowed)}."
                )
            if name in seen:
                raise self._invalid(f"{name!r} is named twice in the sort order.")
            seen.add(name)
            keys.append(SortKey(name=name, descending=descending, column=column))

        # The tiebreaker follows the primary key's direction, so that the
        # common single-field case stays on the row-comparison fast path.
        keys.append(SortKey(name="id", descending=keys[0].descending, column=self._tiebreaker))
        return ResolvedSort(keys=tuple(keys))

    def resolve(self, sort: str | None) -> ResolvedSort:
        return self._default if not sort else self._parse(sort)


# ------------------------------------------------------------- the paginator


@dataclass(frozen=True)
class PageParams:
    limit: int
    cursor: str | None
    sort: str | None
    include_total: bool


def page_params(
    limit: Annotated[
        int,
        Query(ge=1, le=MAX_LIMIT, description=f"How many rows to return. At most {MAX_LIMIT}."),
    ] = DEFAULT_LIMIT,
    cursor: Annotated[
        str | None, Query(description="From meta.next_cursor of the previous page.")
    ] = None,
    sort: Annotated[
        str | None,
        Query(
            description=(
                "Comma-separated whitelisted fields, each optionally prefixed "
                "with '-' for descending. For example: -level,word"
            )
        ),
    ] = None,
    include_total: Annotated[
        bool, Query(description="Also count every match. Costs a second query.")
    ] = False,
) -> PageParams:
    """Query parameters every list endpoint takes.

    `le=MAX_LIMIT` makes limit=500 a 422 rather than a silent 200. Clamping
    looks friendlier and is not: the client asked a question, got a different
    answer, and nothing in the response says so.
    """
    return PageParams(limit=limit, cursor=cursor, sort=sort, include_total=include_total)


PageParamsDep = Annotated[PageParams, Depends(page_params)]


class TotalCache:
    """A small in-process TTL cache for `include_total` counts.

    In-process because there is no cache server to put it in: ADR 0007 drops
    Memorystore, and a count is the last thing worth reversing that for.
    Several Cloud Run instances therefore keep several copies, each at most
    TOTAL_TTL_SECONDS stale. For a number rendered as "about 1,240 words"
    beside a list, that is the right trade; anything that must be exact
    should not be reading a cached count.
    """

    def __init__(
        self, *, ttl: float = TOTAL_TTL_SECONDS, max_entries: int = TOTAL_CACHE_ENTRIES
    ) -> None:
        self._ttl = ttl
        self._max = max_entries
        self._entries: OrderedDict[str, tuple[float, int]] = OrderedDict()

    def get(self, key: str) -> int | None:
        entry = self._entries.get(key)
        if entry is None:
            return None
        expires_at, value = entry
        if time.monotonic() >= expires_at:
            del self._entries[key]
            return None
        self._entries.move_to_end(key)
        return value

    def put(self, key: str, value: int) -> None:
        self._entries[key] = (time.monotonic() + self._ttl, value)
        self._entries.move_to_end(key)
        # Bounded, because the key includes the filter values: a search box
        # sending a request per keystroke would otherwise grow this without
        # limit for the life of the instance.
        while len(self._entries) > self._max:
            self._entries.popitem(last=False)

    def clear(self) -> None:
        self._entries.clear()


#: The process-wide cache. A module-level singleton rather than app state so
#: that repositories can reach it without threading it through every call.
totals = TotalCache()


def _cache_key(stmt: Select[Any]) -> str:
    compiled = stmt.compile(dialect=postgresql.dialect())
    params = sorted(compiled.params.items(), key=lambda kv: kv[0])
    return hashlib.sha256(f"{compiled}|{params!r}".encode()).hexdigest()


@dataclass(frozen=True)
class PageResult[T]:
    rows: list[T]
    meta: PageMeta


async def paginate[T](
    session: AsyncSession,
    stmt: Select[tuple[T]],
    *,
    params: PageParams,
    sorting: Sorting,
    cache: TotalCache | None = None,
) -> PageResult[T]:
    """Run `stmt` as one page.

    `stmt` must select whole entities (`select(Word).where(...)`), because the
    next cursor is built by reading the sort columns off the last row. It must
    not carry its own ORDER BY, LIMIT or cursor filter -- all three are this
    function's job, and a caller that sets them gets a page that disagrees
    with its own cursor.
    """
    resolved = sorting.resolve(params.sort)

    if params.cursor:
        values = decode_cursor(params.cursor, resolved.fingerprint, len(resolved.keys))
        stmt = stmt.where(resolved.after(values))

    # One more than asked for: if it arrives, there is another page. Counting
    # instead would mean a second query to answer a question the first one
    # already knows the answer to.
    result = await session.execute(stmt.order_by(*resolved.order_by).limit(params.limit + 1))
    rows: list[T] = list(result.scalars().all())

    has_more = len(rows) > params.limit
    if has_more:
        rows = rows[: params.limit]

    next_cursor: str | None = None
    if has_more and rows:
        next_cursor = encode_cursor(resolved.fingerprint, resolved.values_of(rows[-1]))

    total: int | None = None
    if params.include_total:
        total = await count_matching(session, stmt, cache=cache)

    return PageResult(
        rows=rows, meta=PageMeta(next_cursor=next_cursor, has_more=has_more, total=total)
    )


# ------------------------------------------- offset paging, for admin tables

#: Offset paging stays for admin tables only, but the number is now measured
#: rather than assumed.
#:
#: It was 10,000, on the grounds that "the cost of OFFSET grows with the
#: offset". The word list crossed it on 2026-11-17 and the portal's table
#: stopped loading, so the premise was checked against the real database at
#: 12,618 rows. It was false here: page 1 cost 31 ms and the last page 39 ms.
#: The plan showed a sequential scan and a full sort of every row on *every*
#: page -- the offset was never the expense, and skipping rows in an already
#: sorted result is cheap. Migration 0011 added the index that removes the
#: sort; after it the cost is flat and small at both ends.
#:
#: 100,000 is where a full page-count `COUNT(*)` on an unindexed predicate
#: starts being felt by a person, which is the remaining cost that does grow
#: with the table. Eight times the current list, and a number this list
#: reaches only if the handbooks multiply by eight.
#:
#: The guard is kept, not removed: beyond some size a numbered pager is the
#: wrong control whatever the index, and a refusal that names the limit is
#: better than a page that takes four seconds.
OFFSET_ROW_CEILING = 100_000

DEFAULT_PAGE_SIZE = 20


@dataclass(frozen=True)
class OffsetParams:
    page: int
    page_size: int
    sort: str | None


@dataclass(frozen=True)
class OffsetResult[T]:
    rows: list[T]
    meta: PageMeta
    page: int
    page_size: int


async def paginate_by_offset[T](
    session: AsyncSession,
    stmt: Select[tuple[T]],
    *,
    params: OffsetParams,
    sorting: Sorting,
    cache: TotalCache | None = None,
) -> OffsetResult[T]:
    """Run `stmt` as one numbered page.

    A separate function rather than a flag on `paginate`, because the two
    answer different questions and share only their sort whitelist. Keyset
    paging says "what comes after this row"; this says "rows 41 to 60 of
    860", which is the only thing a `< 1 2 ... n >` control can ask.

    It is for admin tables, and it is the worse algorithm. Both facts are
    why it refuses above OFFSET_ROW_CEILING instead of quietly getting
    slower, and why `total` is always counted: a numbered pager without a
    page count is a pager with one button. That count is now the part of
    this that scales with the table, not the offset -- see the constant.

    The sort is still made total by `Sorting` (the id tiebreaker). Offset
    paging over a non-total order does not merely vary between runs -- it
    shows the same row on two pages and omits another, which on a word list
    reads as data loss.
    """
    resolved = sorting.resolve(params.sort)

    total = await count_matching(session, stmt, cache=cache, fresh=True)
    if total > OFFSET_ROW_CEILING:
        raise ProblemError(
            422,
            ErrorCode.VALIDATION_FAILED,
            f"This list has {total:,} rows, and numbered pages are only for "
            f"lists under {OFFSET_ROW_CEILING:,}. Use ?cursor= instead.",
        )

    offset = (params.page - 1) * params.page_size
    result = await session.execute(
        stmt.order_by(*resolved.order_by).offset(offset).limit(params.page_size)
    )
    rows: list[T] = list(result.scalars().all())

    return OffsetResult(
        rows=rows,
        # next_cursor is null: there is no cursor to carry, and inventing one
        # would let a client mix the two schemes and get a page that belongs
        # to neither.
        meta=PageMeta(next_cursor=None, has_more=offset + len(rows) < total, total=total),
        page=params.page,
        page_size=params.page_size,
    )


async def count_matching(
    session: AsyncSession,
    stmt: Select[Any],
    *,
    cache: TotalCache | None = None,
    fresh: bool = False,
) -> int:
    """How many rows match, ignoring the page window.

    `order_by(None)` before wrapping: Postgres rejects ORDER BY on a column
    that is not selected in some subquery shapes, and sorting rows nobody
    will see is wasted work regardless.

    `fresh=True` skips the cache in both directions. For `include_total` on a
    cursor list the count is a figure on a page and 30 seconds of staleness
    costs nothing. For a numbered pager it is the control itself: a stale
    total after an import leaves page 9 listed and empty, or hides the page
    the words just landed on.
    """
    counted = select(func.count()).select_from(stmt.order_by(None).limit(None).subquery())
    if fresh:
        return int((await session.execute(counted)).scalar_one())

    store = totals if cache is None else cache
    key = _cache_key(counted)

    hit = store.get(key)
    if hit is not None:
        return hit

    value = int((await session.execute(counted)).scalar_one())
    store.put(key, value)
    return value


def page(result: PageResult[Any], items: Sequence[Any], request_id: str | None = None) -> dict:
    """Assemble the response body from a result and its serialised rows.

    Kept as a helper so no router writes `{"data": ..., "meta": ...}` by
    hand; the shape is a contract, and one endpoint spelling it differently
    is how a generated client ends up with two list types.
    """
    meta = result.meta.model_copy(update={"request_id": request_id})
    return {"data": list(items), "meta": meta}


__all__ = [
    "DEFAULT_LIMIT",
    "DEFAULT_PAGE_SIZE",
    "MAX_LIMIT",
    "MAX_SORT_FIELDS",
    "OFFSET_ROW_CEILING",
    "OffsetParams",
    "OffsetResult",
    "PageParams",
    "PageParamsDep",
    "PageResult",
    "ResolvedSort",
    "SortKey",
    "Sorting",
    "TotalCache",
    "count_matching",
    "decode_cursor",
    "encode_cursor",
    "page",
    "page_params",
    "paginate",
    "paginate_by_offset",
    "totals",
]

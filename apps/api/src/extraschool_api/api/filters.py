"""Filter schemas for list endpoints (SH-012).

A `FilterSet` is a pydantic model of an endpoint's query parameters that can
turn itself into SQL. Declaring filters as a model rather than as loose
`Query(...)` arguments buys three things at once: they appear in the OpenAPI
schema and therefore in the generated TypeScript client, they are validated
before a repository sees them, and the translation to SQL lives next to the
declaration instead of being rewritten per endpoint.

The rule this exists to enforce: **a filter never names a column from user
input.** Every clause below is built from a column object the endpoint chose
at import time; the request supplies values only. The alternative -- mapping
`?filter[field]=x` onto `getattr(Model, field)` -- is the same mistake as an
unwhitelisted sort, with the same consequences.

Filters narrow, pagination windows. Both go on the same statement, but a
filter must be applied *before* `paginate`, because the cursor's meaning
depends on the filtered set.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from datetime import datetime
from typing import Any

from pydantic import BaseModel, ConfigDict
from sqlalchemy import ColumnElement, or_
from sqlalchemy.orm import InstrumentedAttribute


class FilterSet(BaseModel):
    """Base for an endpoint's filters.

    Subclasses declare their fields and implement `clauses()`. `extra="forbid"`
    is deliberate: a typo in `?scope=` would otherwise be ignored silently and
    return the unfiltered list, which reads as "there are no matches for the
    thing I asked about" being answered with "here is everything".
    """

    model_config = ConfigDict(extra="forbid")

    def clauses(self) -> list[ColumnElement[bool]]:  # pragma: no cover - overridden
        raise NotImplementedError


def like_escape(term: str) -> str:
    """`term` with LIKE's wildcards made literal, for use with escape='\\'."""
    return term.replace("\\", "\\\\").replace("%", r"\%").replace("_", r"\_")


def search(term: str | None, *columns: InstrumentedAttribute[Any]) -> ColumnElement[bool] | None:
    """Case-insensitive substring match across one or more columns.

    `%term%` rather than `term%`, because the thing people type into a search
    box beside a list of names is the middle of one. A leading wildcard
    defeats a btree index, which is why the baseline migration installs
    pg_trgm: a GIN trigram index serves this pattern, and the columns worth
    searching should have one.

    The term is escaped. Without it, a user typing `100%` gets every row, and
    `_` quietly becomes "any character" -- not a security problem, since the
    value is still a bound parameter, but a search box that lies.
    """
    if term is None:
        return None
    cleaned = term.strip()
    if not cleaned:
        return None

    pattern = f"%{like_escape(cleaned)}%"
    matches = [column.ilike(pattern, escape="\\") for column in columns]
    if not matches:
        raise ValueError("search() needs at least one column")
    return matches[0] if len(matches) == 1 else or_(*matches)


def in_any(
    column: InstrumentedAttribute[Any], values: Sequence[Any] | None
) -> ColumnElement[bool] | None:
    """`column IN (...)`, or nothing at all when nothing was asked for.

    An empty list returns None rather than `IN ()`. The two are opposite:
    `?scope=` with no value means "no filter", while `IN ()` matches nothing
    and would show an empty list for a query the user did not make.
    """
    if not values:
        return None
    return column.in_(list(values))


def between(
    column: InstrumentedAttribute[Any],
    after: datetime | None = None,
    before: datetime | None = None,
) -> list[ColumnElement[bool]]:
    """Half-open: `after <= column < before`.

    Half-open because the alternative is an argument about whether a date
    range includes its last day, settled differently by each endpoint. With
    `before` exclusive, "this month" is the first of one month to the first
    of the next, and no row is counted in two adjacent ranges.
    """
    clauses: list[ColumnElement[bool]] = []
    if after is not None:
        clauses.append(column >= after)
    if before is not None:
        clauses.append(column < before)
    return clauses


def compact(
    *clauses: ColumnElement[bool] | Iterable[ColumnElement[bool]] | None,
) -> list[ColumnElement[bool]]:
    """Flattens the helpers above into a list, dropping the Nones.

    Lets a `clauses()` implementation read as a list of intentions rather
    than a sequence of `if x is not None` blocks.
    """
    out: list[ColumnElement[bool]] = []
    for clause in clauses:
        if clause is None:
            continue
        if isinstance(clause, list | tuple):
            out.extend(c for c in clause if c is not None)
        else:
            out.append(clause)
    return out


__all__ = ["FilterSet", "between", "compact", "in_any", "search"]

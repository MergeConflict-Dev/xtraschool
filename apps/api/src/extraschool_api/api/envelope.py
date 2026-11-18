"""The `{ "data": ..., "meta": {...} }` response envelope.

Why an envelope at all, when a bare array is simpler: a list endpoint has to
return the cursor somewhere. Putting it in a header makes it invisible in the
OpenAPI schema and therefore absent from the generated TypeScript client, and
returning `{items, next_cursor}` for lists but a bare object for single
resources means two shapes to handle. One shape everywhere is worth the extra
four characters.

`Envelope` and `Page` are generic so the OpenAPI schema stays specific —
`Envelope[Word]` generates `WordEnvelope` with a typed `data`, not `unknown`.
"""

from __future__ import annotations

from pydantic import BaseModel, Field


class Meta(BaseModel):
    """Everything about a response that is not the response."""

    request_id: str | None = None


class PageMeta(Meta):
    """List metadata. SH-012 builds the keyset helper that populates it."""

    next_cursor: str | None = Field(
        default=None,
        description="Opaque. Pass back as ?cursor=. Null on the last page.",
    )
    has_more: bool = False
    total: int | None = Field(
        default=None,
        description="Only when ?include_total=true — it costs a second query.",
    )


class Envelope[T](BaseModel):
    data: T
    meta: Meta = Field(default_factory=Meta)


class Page[T](BaseModel):
    data: list[T]
    meta: PageMeta = Field(default_factory=PageMeta)


class Acknowledged(BaseModel):
    """A body for endpoints that have nothing to say.

    204 would be the usual answer, but it forbids a body and the envelope is
    the API's one response shape. One empty-ish object everywhere beats two
    shapes a client has to branch on.

    Here rather than in a router because it was in two of them, identically,
    and FastAPI resolves a name clash by qualifying BOTH schemas with their
    module paths -- so the generated client exported
    `extraschool_api__routers__auth__Acknowledged` and no clean name existed
    for either. Found by the guard in test_conventions.
    """

    ok: bool = True


def envelope[T](data: T, request_id: str | None = None) -> Envelope[T]:
    return Envelope[T](data=data, meta=Meta(request_id=request_id))

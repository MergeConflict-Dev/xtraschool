# syntax=docker/dockerfile:1.7
#
# The API image. Serves the application, and also runs the Alembic migration
# job -- one image, so a migration can never be from a different build than
# the code that depends on it.
#
# The build context is the repository root, not this directory:
#
#   docker build -f apps/api/Dockerfile .
#
# because the API is a uv workspace member and imports extraschool-core from
# packages/. A context rooted here could not see its own dependency.

# ----------------------------------------------------------------- builder

FROM ghcr.io/astral-sh/uv:0.9.30-python3.12-bookworm-slim AS builder

ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_PYTHON_DOWNLOADS=never

WORKDIR /app

# Only the files that determine the dependency set, so that editing a router
# rebuilds the last layer instead of reinstalling psycopg and SQLAlchemy.
COPY pyproject.toml uv.lock ./
COPY apps/api/pyproject.toml apps/api/
COPY packages/core/pyproject.toml packages/core/

# --package is not optional here. The workspace root declares no dependencies
# of its own -- its members sit in its dev group -- so a plain
# `uv sync --no-dev` installs nothing at all and the image starts without
# FastAPI in it.
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --no-install-workspace --package extraschool-api

COPY apps/api/src apps/api/src
COPY packages/core/src packages/core/src

RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-dev --package extraschool-api

# ----------------------------------------------------------------- runtime

FROM python:3.12-slim-bookworm AS runtime

# Not root. Cloud Run would run this as root otherwise, and nothing in here
# needs to write outside /tmp.
RUN groupadd --system app && useradd --system --gid app --home-dir /app app

WORKDIR /app

COPY --from=builder --chown=app:app /app/.venv /app/.venv

# The workspace members are installed editable, so their source has to land
# at the same paths the virtualenv's .pth files point at.
COPY --chown=app:app apps/api/src apps/api/src
COPY --chown=app:app packages/core/src packages/core/src

# Migrations ship in the image so the Cloud Run Job and the service are
# always the same build. alembic.ini's script_location is infra/migrations,
# and env.py walks two directories up from itself to find the repo root --
# which is why the layout here mirrors the repository rather than flattening.
COPY --chown=app:app alembic.ini ./
COPY --chown=app:app infra/migrations infra/migrations

ENV PATH="/app/.venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PORT=8080

# The commit this image was built from (SH-005), so an error report says
# which build it came from. Last, so a new commit rebuilds one tiny layer.
ARG APP_RELEASE=""
ENV APP_RELEASE=${APP_RELEASE}

USER app
EXPOSE 8080

# Cloud Run injects PORT and may change it, so it is read at start rather
# than baked in. `exec` so uvicorn is PID 1 and receives the SIGTERM that
# Cloud Run sends before it stops an instance -- without it, shutdown is a
# ten-second wait and then a kill, in the middle of draining requests.
CMD ["sh", "-c", "exec uvicorn extraschool_api.main:create_app --factory --host 0.0.0.0 --port ${PORT:-8080}"]

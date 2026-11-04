"""Application settings, read once from the environment.

Every value the application needs comes from here, and nothing reads
`os.environ` directly. That is what makes `.env.example` an accurate contract
rather than a document that drifts: if a setting is not in this file, it does
not exist.

Validation happens at import, not at first use. A missing SECRET_KEY should
stop the container starting, not surface as a 500 during a live session.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Literal

from pydantic import Field, PostgresDsn, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

Environment = Literal["local", "staging", "production"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        extra="ignore",  # .env carries frontend and tooling keys too
        case_sensitive=False,
    )

    environment: Environment = "local"
    debug: bool = False

    # --- identity -------------------------------------------------------
    secret_key: str = Field(min_length=16)

    # --- database -------------------------------------------------------
    database_url: PostgresDsn
    db_pool_size: int = Field(default=5, ge=1, le=20)
    db_max_overflow: int = Field(default=5, ge=0, le=20)
    # Cloud SQL micro allows few connections and Cloud Run can start many
    # instances. Small pools, and let requests queue rather than exhaust the
    # server's connection slots.
    db_pool_timeout: int = Field(default=10, ge=1)
    db_echo: bool = False

    # --- http -----------------------------------------------------------
    api_prefix: str = "/api"
    cors_origins: list[str] = Field(default_factory=list)

    # --- background work -------------------------------------------------
    task_queue_backend: Literal["inline", "cloudtasks"] = "inline"
    cloud_tasks_queue: str = ""
    cloud_tasks_location: str = "asia-south1"
    task_handler_base_url: str = ""

    # --- google cloud -----------------------------------------------------
    google_cloud_project: str = ""
    gcs_bucket: str = ""

    @field_validator("secret_key")
    @classmethod
    def _reject_placeholder(cls, v: str) -> str:
        if v.startswith("change-me"):
            raise ValueError(
                "SECRET_KEY is still the placeholder from .env.example. "
                "Generate one: python -c 'import secrets; print(secrets.token_urlsafe(48))'"
            )
        return v

    @property
    def is_production(self) -> bool:
        return self.environment == "production"

    @property
    def sqlalchemy_url(self) -> str:
        """SQLAlchemy wants the driver in the scheme; psycopg does not."""
        url = str(self.database_url)
        if url.startswith("postgresql://"):
            return url.replace("postgresql://", "postgresql+psycopg://", 1)
        return url


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Cached so the environment is read once per process.

    Tests override this through FastAPI's dependency_overrides rather than by
    mutating the environment, which keeps them order-independent.
    """
    return Settings()  # type: ignore[call-arg]  # values come from the environment

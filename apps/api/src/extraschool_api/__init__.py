"""ExtraSchool FastAPI application.

The application itself is built in SH-011 following the layering in
DEVELOPMENT.md section 3.1: routers -> services -> repositories -> models.
Routers never touch SQLAlchemy directly.
"""

__version__ = "0.0.0"

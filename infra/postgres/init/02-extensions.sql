-- Extensions the application needs, created once when the data directory is
-- initialised, in BOTH the development and test databases. Cloud SQL enables
-- the same set through Terraform.
--
-- pg_trgm backs every free-text search in the platform: students by name and
-- school, and Spell Bee words by word and meaning. DEVELOPMENT.md section 3.2
-- forbids unindexed ILIKE '%q%'; trigram indexes are what make the indexed
-- form possible.
--
-- btree_gin lets one index cover a trigram predicate alongside an equality
-- filter such as evaluation_id.
--
-- uuid-ossp generates ids in the database, for rows that need an id before
-- they are returned.

\set ON_ERROR_STOP on

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

\connect extraschool_test

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gin;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Schema rights. Run once per database as the schema owner (on Neon, the
-- database's own setup login; locally, a superuser), after roles.sql and
-- before the first migration. Safe to run again.
--
-- The table rights are in grants.sql, which migrator runs after migrations.

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO migrator;
GRANT USAGE ON SCHEMA public TO app_rw;

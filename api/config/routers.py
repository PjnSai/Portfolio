"""For a job started with CLEANUP_DATABASE_URL and no DATABASE_URL (see
settings). Every query that names no connection goes to the clean-up one, so
a migration's data step runs on the same connection, in the same
transaction, as the migration around it."""

ALIAS = "cleanup"


class CleanupOnly:
    def db_for_read(self, model, **hints):
        return ALIAS

    def db_for_write(self, model, **hints):
        return ALIAS

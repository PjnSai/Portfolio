import logging

from django.core.management.base import BaseCommand, CommandError
from django.db import DatabaseError

from core import privileged_cleanup
from core.management.commands.run_retention import batch_size

log = logging.getLogger(__name__)

RULES = (
    ("cv_totals", "cv_totals_deleted", "daily CV view totals older than {} months"),
    ("alerts", "alerts_deleted", "old alerts"),
    ("audit", "audit_deleted", "audit log entries older than {} months"),
)
REASONS = {
    privileged_cleanup.NO_RIGHT: "this connection may not delete from the table",
    privileged_cleanup.NOT_OWNER: "this connection does not own the audit log",
    privileged_cleanup.NOT_ASKED: "not asked for (--prune-audit)",
    privileged_cleanup.CHAIN_BROKEN: "the audit chain does not verify; nothing removed",
}


class Command(BaseCommand):
    help = (
        "Delete old daily CV view totals and old alerts and, with --prune-audit, "
        "the oldest audit log entries. Run by the table owner, through "
        "CLEANUP_DATABASE_URL; rules this connection has no right to are "
        "skipped and reported."
    )

    def add_arguments(self, parser):
        parser.add_argument(
            "--dry-run",
            action="store_true",
            help="Count what would be deleted; delete nothing.",
        )
        parser.add_argument(
            "--batch-size",
            type=batch_size,
            default=privileged_cleanup.BATCH_SIZE,
            help="Rows deleted per statement.",
        )
        parser.add_argument(
            "--prune-audit",
            action="store_true",
            help="Also delete audit log entries past their period.",
        )

    def handle(self, *args, dry_run=False, prune_audit=False, **opts):
        size = opts.get("batch_size", privileged_cleanup.BATCH_SIZE)
        try:
            result = privileged_cleanup.run(
                dry_run=dry_run, batch_size=size, prune_audit=prune_audit
            )
        except privileged_cleanup.Busy:
            log.error("privileged_cleanup outcome=busy")
            raise CommandError(
                "Another run is in progress. Nothing was deleted."
            ) from None
        except DatabaseError as error:
            log.error(
                "privileged_cleanup outcome=database_error %s", type(error).__name__
            )
            raise CommandError("Database error. Nothing was deleted.") from None
        skipped = result["skipped"]
        log.info(
            "privileged_cleanup outcome=done cv_totals_deleted=%d "
            "alerts_deleted=%d audit_deleted=%d skipped=%s dry_run=%s",
            result["cv_totals_deleted"],
            result["alerts_deleted"],
            result["audit_deleted"],
            ",".join(f"{rule}:{why}" for rule, why in sorted(skipped.items())) or "-",
            dry_run,
        )
        verb = "Would delete" if dry_run else "Deleted"
        months = {
            "cv_totals": privileged_cleanup.CV_TOTAL_MONTHS,
            "audit": privileged_cleanup.AUDIT_MONTHS,
        }
        for rule, key, label in RULES:
            text = label.format(months.get(rule))
            if rule in skipped:
                self.stdout.write(f"Skipped {text}: {REASONS[skipped[rule]]}.")
            else:
                self.stdout.write(f"{verb} {result[key]} {text}.")
        self.stdout.write(
            "Skipped orphan files: deferred until storage can list files."
        )

-- Optional and weaker. Not part of grants.sql and not run by default.
--
-- Lets the app role delete alerts and daily CV view totals, so that
-- manage.py run_privileged_cleanup can remove old ones on the app's own
-- connection. The audit log is still left alone: only its owner can prune it.
--
-- What this gives up: the running website could then delete its own alerts
-- and view totals, so someone who took over the app could remove the alerts
-- that would show it. The preferred way is to run the command as the table
-- owner through CLEANUP_DATABASE_URL and leave this file unapplied.
--
-- Run as a superuser after grants.sql. Running grants.sql again takes these
-- rights away.

GRANT DELETE ON alerts, cv_day_counts TO app_rw;

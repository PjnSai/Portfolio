"""Every fixed number that limits what a visitor or the owner can do, in one
place. settings.py takes its values from here, so settings.X still works and a
test can still set it. The owner-editable bounds and the sign-in ladder stay in
core/limits.py.

tests/test_approved_limits.py pins each of these, so none changes by accident.
"""

# Request rates

# Requests a minute from the signed-in owner. With Redis down each server
# process counts on its own, so the real limit is this times the processes.
ADMIN_REQUESTS_PER_MINUTE = 120
# Public reads, per client, each with its own counter. The edge serves nearly
# all of these; the counters catch what gets past it.
PUBLIC_SITE_PER_MINUTE = 20
PUBLIC_MEDIA_PER_MINUTE = 60
CV_STATUS_PER_MINUTE = 10
CV_FILE_PER_MINUTE = 20
# Every POST to a public route, per client, counted before any other check.
PUBLIC_POST_PER_MINUTE = 6

# Redis down

# After a Redis failure the owner's request count skips Redis for this many
# seconds, then tries it again.
REDIS_BREAKER_SECONDS = 30
# How long a passkey challenge issued while Redis is down stays good, in seconds.
PASSKEY_FALLBACK_CHALLENGE_SECONDS = 90

# Contact form and CV copy requests

CONTACT_PER_ADDRESS_PER_HOUR = 3
CONTACT_PER_ADDRESS_PER_DAY = 6
CONTACT_PER_EMAIL_PER_DAY = 2
# Messages stored a day that are not spam, and spam stored a day. Past the spam
# cap, spam is answered as received but not stored.
CONTACT_DAILY_CAP = 15
CONTACT_SPAM_DAILY_CAP = 10
# A form filled in faster than this, in seconds, is not a person.
CONTACT_MIN_SECONDS = 4
CONTACT_MAX_LINKS = 2
# Score (0 to 100) from the bot checks at which a message is quarantined.
CONTACT_SPAM_THRESHOLD = 100
# Largest contact request body. A message at its longest is about 5 kB.
CONTACT_MAX_BODY_BYTES = 20_000

# CV view links and copies

# Link requests per client an hour, before the human check.
CV_VIEW_PER_ADDRESS_PER_HOUR = 5
# Views a day for the whole site, counting only visitors who passed the check.
CV_VIEW_DAILY_CAP = 100
# How many times one link works within its minute.
CV_LINK_USES = 3
# Uploaded CV versions kept at once.
CV_MAX_VERSIONS = 10

# What the owner can hold

ADMIN_MAX_PASSKEYS = 5
MAX_SECTIONS = 40
# Items in one section.
MAX_ITEMS = 200
MAX_CUSTOM_PALETTES = 12
# Entries in the contact blocklist that still block.
BLOCKLIST_MAX_ENTRIES = 500
# How long a blocked sender stays blocked unless the owner renews it, in months.
BLOCKLIST_MONTHS = 12
# Used until the owner saves their own in the admin (core.retention).
RETENTION_SPAM_DAYS = 14
RETENTION_MESSAGE_DAYS = 90

# What the daily job removes (core.retention)

# Raw CV view rows, in days; after that only each day's total is kept.
RETENTION_CV_VIEW_DAYS = 30
# Abuse counts (core.abuse), in days.
RETENTION_ABUSE_DAYS = 90
# Days after a session was revoked or expired before its row is deleted.
RETENTION_SESSION_DAYS = 7
# Days after a vital action was done, cancelled or expired before it is deleted.
RETENTION_VITAL_ACTION_DAYS = 90
# Revisions kept for each section and for the settings; older ones are deleted.
REVISIONS_KEPT = 20

# What the privileged clean-up removes (core.privileged_cleanup)

# Daily CV view totals, in calendar months.
RETENTION_CV_TOTAL_MONTHS = 12
# Alerts the owner has seen, in days after they were seen.
RETENTION_ALERT_SEEN_DAYS = 30
# Alerts never seen, in days after they were made.
RETENTION_ALERT_UNSEEN_DAYS = 90
# Audit log entries, in calendar months. Removed only when asked for, and only
# by the table owner.
RETENTION_AUDIT_MONTHS = 12

# Request bodies and uploads

# Any admin request body. The upload routes take a larger multipart body.
MAX_BODY_BYTES = 1_000_000
MEDIA_MAX_BYTES = 8 * 1024 * 1024
CV_MAX_BYTES = 2 * 1024 * 1024
# Uploads a day, images and CV files together.
MEDIA_DAILY_UPLOADS = 20
# Largest image, in pixels, for PNG and WebP.
MEDIA_MAX_PIXELS = 24_000_000
# Largest JPEG, in pixels. The owner may raise it later; it can never pass the
# ceiling below, whatever it is set to.
MEDIA_MAX_PIXELS_JPEG = 24_000_000
JPEG_PIXELS_CEILING = 50_000_000
# Images and CV versions together, trash included until it is purged. When an
# upload would pass it, the upload is refused; nothing is deleted for the owner.
LIBRARY_MAX_BYTES = 1024 * 1024 * 1024

# Alerts and notices

# Each kind of alert fires at most once inside its window, so no more than one
# alert of a kind per window, and never more than ALERT_DAILY_CAP a UTC day.
ALERT_SIGN_IN_FAILURES = 5
ALERT_SIGN_IN_WINDOW = 15 * 60
ALERT_RATE_LIMITED = 100
ALERT_RATE_LIMITED_WINDOW = 10 * 60
ALERT_SERVER_ERRORS = 20
ALERT_SERVER_ERRORS_WINDOW = 5 * 60
ALERT_DAILY_CAP = 5
# Emails a UTC day for notices that are not required. Resend's free plan allows
# 100 a day, so this leaves room for every required notice.
NOTICE_EMAIL_DAILY_BUDGET = 20
# Every email sent in a UTC day, required notices included. Resend's free plan
# allows 100 a day; at this count nothing more is sent.
EMAIL_DAILY_HARD_CAP = 100
# One alert when the day's emails reach this many.
EMAIL_DAILY_ALERT_AT = 50

# Site builds

# Builds a UTC month. Cloudflare Pages' free plan allows 500; this leaves room
# for builds started from Cloudflare itself. Staging and the live site share
# the account, so an environment can lower this with the BUILD_MONTHLY_CAP
# environment setting (settings.py), never raise it.
BUILD_MONTHLY_CAP = 400
# The most builds one UTC day can take, however much of the month is left.
BUILD_DAILY_CEILING = 30
# At least this many seconds between two calls to the deploy hook.
BUILD_MIN_GAP_SECONDS = 120
# The month is split into this many weeks of 7 or 8 days (core.build_pacing).
BUILD_WEEKS_PER_MONTH = 4

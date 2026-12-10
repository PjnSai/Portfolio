"""Every fixed number that limits what a visitor or the owner can do, in one
place. settings.py takes its values from here, so settings.X still works and a
test can still set it. The owner-editable bounds and the sign-in ladder stay in
core/limits.py.

tests/test_approved_limits.py pins each of these, so none changes by accident.
"""

# Request rates

# Requests a minute from the signed-in owner. Changes to 120 in the Redis
# fallback run.
ADMIN_REQUESTS_PER_MINUTE = 300
# Public reads, per client, each with its own counter. The edge serves nearly
# all of these; the counters catch what gets past it.
PUBLIC_SITE_PER_MINUTE = 20
PUBLIC_MEDIA_PER_MINUTE = 60
CV_STATUS_PER_MINUTE = 10
CV_FILE_PER_MINUTE = 20
# Every POST to a public route, per client, counted before any other check.
PUBLIC_POST_PER_MINUTE = 6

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
RETENTION_SPAM_DAYS = 30
RETENTION_MESSAGE_DAYS = 365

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

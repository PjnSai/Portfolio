import os
import re
from pathlib import Path
from urllib.parse import parse_qsl, unquote, urlsplit

from django.core.exceptions import ImproperlyConfigured

from config import app_secrets, limits

app_secrets.unpack()

BASE_DIR = Path(__file__).resolve().parent.parent


def required_env(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        raise ImproperlyConfigured(f"{name} is not set")
    return value


# Debian's bundle, named as a file: the libpq inside psycopg's wheel may not
# find the system store when given "system".
CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt"
SSL_OPTIONS = {
    None: {},
    "require": {"sslmode": "require"},
    "verify-full": {"sslmode": "verify-full", "sslrootcert": CA_BUNDLE},
}


def database_ssl(query: str, name: str, production: bool) -> dict:
    """No query (local and CI), sslmode=require, or sslmode=verify-full, which
    checks the certificate and host name. Errors never include the address."""
    try:
        pairs = parse_qsl(query, keep_blank_values=True, strict_parsing=bool(query))
    except ValueError:
        raise ImproperlyConfigured(f"{name} has a query that cannot be read") from None
    if len(pairs) > 1 or any(key != "sslmode" for key, _ in pairs):
        raise ImproperlyConfigured(f"{name} may set only sslmode in its query")
    mode = pairs[0][1] if pairs else None
    if mode not in SSL_OPTIONS:
        raise ImproperlyConfigured(f"{name} sslmode must be require or verify-full")
    if production and mode != "verify-full":
        raise ImproperlyConfigured(
            f"{name} must end with ?sslmode=verify-full in production"
        )
    return dict(SSL_OPTIONS[mode])


def database_from_url(
    url: str, name: str = "DATABASE_URL", *, production: bool = False
) -> dict:
    parts = urlsplit(url)
    if parts.scheme not in {"postgres", "postgresql"}:
        raise ImproperlyConfigured(f"{name} must be a postgres URL")
    options = database_ssl(parts.query, name, production)
    config = {
        # django.db.backends.postgresql with one more try of a failed connection.
        "ENGINE": "config.database",
        "NAME": unquote(parts.path.lstrip("/")),
        "USER": unquote(parts.username or ""),
        "PASSWORD": unquote(parts.password or ""),
        "HOST": parts.hostname or "",
        "PORT": str(parts.port or ""),
    }
    # Long enough for a sleeping Neon database to wake, short enough that a
    # request fails well inside gunicorn's 30-second timeout after one retry.
    options["connect_timeout"] = 10
    config["OPTIONS"] = options
    return config


# Cloud Run sets K_SERVICE in a service's containers and CLOUD_RUN_JOB in a
# job's. Nothing else here sets either, and local mode refuses to start with
# them set (devmode.guards). Jobs start with only CLEANUP_DATABASE_URL, so the
# checks that need the web service's own values use CLOUD_RUN_SERVICE.
CLOUD_RUN_SERVICE = bool(os.environ.get("K_SERVICE"))
CLOUD_RUN_JOB = bool(os.environ.get("CLOUD_RUN_JOB"))
PRODUCTION = CLOUD_RUN_SERVICE or CLOUD_RUN_JOB

SECRET_KEY = required_env("DJANGO_SECRET_KEY")
DEBUG = os.environ.get("DJANGO_DEBUG") == "1"
ALLOWED_HOSTS = [
    host for host in os.environ.get("DJANGO_ALLOWED_HOSTS", "").split(",") if host
]

# No django.contrib auth, sessions or admin: passkeys and sessions live in core.
INSTALLED_APPS = [
    "rest_framework",
    "core",
]

# Django sets HSTS, nosniff, Referrer-Policy, COOP and X-Frame-Options;
# core.headers adds only what Django lacks.
MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "core.alerts.ServerErrorMiddleware",
    "core.headers.SecurityHeadersMiddleware",
    "django.middleware.clickjacking.XFrameOptionsMiddleware",
    "django.middleware.common.CommonMiddleware",
    "core.cors.CorsMiddleware",
    "core.guard.GuardMiddleware",
    "django.middleware.csrf.CsrfViewMiddleware",
]

# Cloud Run ends TLS and sets this header itself, so a client cannot spoof it.
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_HSTS_SECONDS = 31536000
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "no-referrer"
SECURE_CROSS_ORIGIN_OPENER_POLICY = "same-origin"
X_FRAME_OPTIONS = "DENY"

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
APPEND_SLASH = False

DATABASES = {}
if os.environ.get("DATABASE_URL"):
    DATABASES["default"] = database_from_url(
        os.environ["DATABASE_URL"], "DATABASE_URL", production=PRODUCTION
    )
elif CLOUD_RUN_SERVICE:
    raise ImproperlyConfigured("DATABASE_URL is not set")
# Set only for the jobs that act as the table owner: the deploy's migrations
# (manage.py deploy_migrate) and the privileged clean-up (manage.py
# run_privileged_cleanup), with a login that is a member of migrator. The web
# process never has it.
if os.environ.get("CLEANUP_DATABASE_URL"):
    DATABASES["cleanup"] = database_from_url(
        os.environ["CLEANUP_DATABASE_URL"],
        "CLEANUP_DATABASE_URL",
        production=PRODUCTION,
    )
    # SET ROLE migrator on connecting, so what the migrations make belongs to
    # migrator, not to the login, which is replaced from time to time.
    DATABASES["cleanup"]["OPTIONS"]["assume_role"] = "migrator"
    if "default" not in DATABASES:
        # A job started with only this connection. Django needs a default one:
        # it is a dummy that refuses every query, and the router sends the
        # queries that name no connection, such as the data steps inside
        # migrations, to this one.
        DATABASES["default"] = {"ENGINE": "django.db.backends.dummy"}
        DATABASE_ROUTERS = ["config.routers.CleanupOnly"]

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

REDIS_URL = os.environ.get("REDIS_URL", "")
AUDIT_CHAIN_KEY = required_env("AUDIT_CHAIN_KEY")

# Admin guard. If any of these four is empty, every admin request is refused.
SITE_ORIGIN = os.environ.get("SITE_ORIGIN", "")
CF_ACCESS_TEAM_DOMAIN = os.environ.get("CF_ACCESS_TEAM_DOMAIN", "")
CF_ACCESS_AUD = os.environ.get("CF_ACCESS_AUD", "")
CF_ACCESS_EMAIL = os.environ.get("CF_ACCESS_EMAIL", "")

# CSRF token in a cookie, sent back in X-CSRF-Token. The cookie is HttpOnly:
# the page gets the token from the JSON body of GET /api/v1/admin/csrf.
CSRF_COOKIE_NAME = "__Host-csrf"
CSRF_COOKIE_SECURE = True
CSRF_COOKIE_HTTPONLY = True
CSRF_COOKIE_SAMESITE = "Strict"
CSRF_COOKIE_PATH = "/"
CSRF_COOKIE_DOMAIN = None
CSRF_COOKIE_AGE = None
CSRF_HEADER_NAME = "HTTP_X_CSRF_TOKEN"
CSRF_TRUSTED_ORIGINS = [SITE_ORIGIN] if SITE_ORIGIN else []
CSRF_FAILURE_VIEW = "core.responses.csrf_failure"

# SHA-256 of the one-time token that enrols the first passkey. Empty closes it.
BOOTSTRAP_TOKEN_SHA256 = os.environ.get("BOOTSTRAP_TOKEN_SHA256", "")

# The numbers below come from config/limits.py, which says what each is for.
ADMIN_REQUESTS_PER_MINUTE = limits.ADMIN_REQUESTS_PER_MINUTE
PUBLIC_SITE_PER_MINUTE = limits.PUBLIC_SITE_PER_MINUTE
PUBLIC_MEDIA_PER_MINUTE = limits.PUBLIC_MEDIA_PER_MINUTE
CV_STATUS_PER_MINUTE = limits.CV_STATUS_PER_MINUTE
CV_FILE_PER_MINUTE = limits.CV_FILE_PER_MINUTE
PUBLIC_POST_PER_MINUTE = limits.PUBLIC_POST_PER_MINUTE
REDIS_BREAKER_SECONDS = limits.REDIS_BREAKER_SECONDS
PASSKEY_FALLBACK_CHALLENGE_SECONDS = limits.PASSKEY_FALLBACK_CHALLENGE_SECONDS
# Passkeys the owner may hold at once. Adding one more is refused before its
# 24-hour wait starts; revoking one frees a place.
ADMIN_MAX_PASSKEYS = limits.ADMIN_MAX_PASSKEYS

# Contact form (core.contact). Its limits have their own Redis buckets, apart
# from the public read limits. The address is the client address from
# Cf-Connecting-Ip; see ratelimit.client_address for how far that is trusted.
# Used until the owner saves their own in the admin (core.retention).
RETENTION_SPAM_DAYS = limits.RETENTION_SPAM_DAYS
RETENTION_MESSAGE_DAYS = limits.RETENTION_MESSAGE_DAYS
CONTACT_SPAM_THRESHOLD = limits.CONTACT_SPAM_THRESHOLD
CONTACT_PER_ADDRESS_PER_HOUR = limits.CONTACT_PER_ADDRESS_PER_HOUR
# Fixed, not editable by the owner.
CONTACT_PER_ADDRESS_PER_DAY = limits.CONTACT_PER_ADDRESS_PER_DAY
CONTACT_PER_EMAIL_PER_DAY = limits.CONTACT_PER_EMAIL_PER_DAY
CONTACT_DAILY_CAP = limits.CONTACT_DAILY_CAP
CONTACT_SPAM_DAILY_CAP = limits.CONTACT_SPAM_DAILY_CAP
CONTACT_MIN_SECONDS = limits.CONTACT_MIN_SECONDS
CONTACT_MAX_LINKS = limits.CONTACT_MAX_LINKS
BLOCKLIST_MONTHS = limits.BLOCKLIST_MONTHS
# Cloudflare Turnstile (core.turnstile). With no secret key the form is
# refused (503), never open, and production does not start. Development and tests use
# Cloudflare's published dummy keys (see tests/settings.py and docker-compose).
TURNSTILE_SECRET_KEY = os.environ.get("TURNSTILE_SECRET_KEY", "")
TURNSTILE_VERIFIER = os.environ.get(
    "TURNSTILE_VERIFIER", "core.turnstile.CloudflareVerifier"
)
# Cloudflare's dummy secrets are 1x, 2x and 3x followed by zeros and AA.
TURNSTILE_DUMMY_SECRET = re.compile(r"[0-9]x0+AA")


def turnstile_problems(secret: str, verifier: str) -> list[str]:
    """Why these values cannot run in production; empty if they can."""
    problems = []
    if not secret:
        problems.append("TURNSTILE_SECRET_KEY is not set")
    elif TURNSTILE_DUMMY_SECRET.fullmatch(secret):
        problems.append("TURNSTILE_SECRET_KEY is a Cloudflare test secret")
    if verifier != "core.turnstile.CloudflareVerifier":
        problems.append("TURNSTILE_VERIFIER is not core.turnstile.CloudflareVerifier")
    return problems


# The web service refuses to start, rather than refuse every form later or
# accept them unchecked. Jobs take no forms and have no Turnstile key.
if CLOUD_RUN_SERVICE and (
    problems := turnstile_problems(TURNSTILE_SECRET_KEY, TURNSTILE_VERIFIER)
):
    raise ImproperlyConfigured("; ".join(problems))

# Dotted paths of classes with send(event, context), comma-separated, after the
# database notifier, which records alerts for the admin. That one does not count
# as telling the owner: with no other notifier configured, vital actions are
# refused because the owner could not be told.
NOTIFIERS = [
    "core.notify.DatabaseNotifier",
    *(path for path in os.environ.get("NOTIFIERS", "").split(",") if path),
]
# Email notices through Resend (core.notify.ResendNotifier), sent only when
# NOTIFIERS names it. With any of these empty it raises, so required notices
# are refused. The key can only send email.
RESEND_API_KEY = os.environ.get("RESEND_API_KEY", "")
NOTICE_EMAIL_FROM = os.environ.get("NOTICE_EMAIL_FROM", "")
NOTICE_EMAIL_TO = os.environ.get("NOTICE_EMAIL_TO", "")
# Not required: alerts, lockouts, revoked sessions. Required ones are never
# counted.
NOTICE_EMAIL_DAILY_BUDGET = limits.NOTICE_EMAIL_DAILY_BUDGET
# Every email in a UTC day, required ones too. At the cap nothing more is sent.
EMAIL_DAILY_HARD_CAP = limits.EMAIL_DAILY_HARD_CAP
EMAIL_DAILY_ALERT_AT = limits.EMAIL_DAILY_ALERT_AT


def build_monthly_cap(value: str | None) -> int:
    """The monthly build cap for this environment. Staging and the live site
    share one Cloudflare account's builds, so an environment may lower the cap,
    never raise it. Anything else stops start-up; the value is not echoed."""
    if value is None:
        return limits.BUILD_MONTHLY_CAP
    if (
        not re.fullmatch(r"[0-9]{1,9}", value)
        or not 1 <= int(value) <= limits.BUILD_MONTHLY_CAP
    ):
        raise ImproperlyConfigured(
            "BUILD_MONTHLY_CAP must be a whole number from 1 to "
            f"{limits.BUILD_MONTHLY_CAP}"
        )
    return int(value)


# Site builds (core.deploy, core.build_pacing).
BUILD_MONTHLY_CAP = build_monthly_cap(os.environ.get("BUILD_MONTHLY_CAP"))
BUILD_DAILY_CEILING = limits.BUILD_DAILY_CEILING
BUILD_MIN_GAP_SECONDS = limits.BUILD_MIN_GAP_SECONDS
BUILD_WEEKS_PER_MONTH = limits.BUILD_WEEKS_PER_MONTH

# Alerts (core.alerts). Each threshold is a count inside a window in seconds;
# reaching it raises one alert, and the same kind does not alert again inside
# its window. No kind raises more than ALERT_DAILY_CAP alerts a UTC day.
ALERT_SIGN_IN_FAILURES = limits.ALERT_SIGN_IN_FAILURES
ALERT_SIGN_IN_WINDOW = limits.ALERT_SIGN_IN_WINDOW
ALERT_RATE_LIMITED = limits.ALERT_RATE_LIMITED
ALERT_RATE_LIMITED_WINDOW = limits.ALERT_RATE_LIMITED_WINDOW
ALERT_SERVER_ERRORS = limits.ALERT_SERVER_ERRORS
ALERT_SERVER_ERRORS_WINDOW = limits.ALERT_SERVER_ERRORS_WINDOW
ALERT_DAILY_CAP = limits.ALERT_DAILY_CAP

# Request bodies. The media upload route alone takes a larger multipart body,
# held in memory only (nothing is written to a temporary file).
MAX_BODY_BYTES = limits.MAX_BODY_BYTES
MEDIA_MAX_BYTES = limits.MEDIA_MAX_BYTES
# PNG and WebP; JPEG has its own, read through core.media.max_pixels.
MEDIA_MAX_PIXELS = limits.MEDIA_MAX_PIXELS
MEDIA_MAX_PIXELS_JPEG = limits.MEDIA_MAX_PIXELS_JPEG
MEDIA_DAILY_UPLOADS = limits.MEDIA_DAILY_UPLOADS
# Images and CV versions together (core.library).
LIBRARY_MAX_BYTES = limits.LIBRARY_MAX_BYTES
# The public CV, a PDF (core.cv). Uploads count against MEDIA_DAILY_UPLOADS.
CV_MAX_BYTES = limits.CV_MAX_BYTES
# View links: per client an hour (before the human check), and for the whole
# site a day (only visitors who passed it). Copy requests share the contact
# form's limits.
CV_VIEW_PER_ADDRESS_PER_HOUR = limits.CV_VIEW_PER_ADDRESS_PER_HOUR
CV_VIEW_DAILY_CAP = limits.CV_VIEW_DAILY_CAP
FILE_UPLOAD_HANDLERS = ["django.core.files.uploadhandler.MemoryFileUploadHandler"]
FILE_UPLOAD_MAX_MEMORY_SIZE = MEDIA_MAX_BYTES + 65_536
DATA_UPLOAD_MAX_NUMBER_FILES = 1

# "local" in development and tests, "gcs" in production.
MEDIA_STORAGE = os.environ.get("MEDIA_STORAGE", "local")
MEDIA_ROOT = Path(os.environ.get("MEDIA_ROOT", BASE_DIR / ".media"))
GCS_MEDIA_BUCKET = os.environ.get("GCS_MEDIA_BUCKET", "")
# CV files: private, in a folder beside the media root in development and a
# bucket of their own in production (core.storage.cv_backend).
CV_ROOT = Path(os.environ.get("CV_ROOT", MEDIA_ROOT.parent / ".cv"))
GCS_CV_BUCKET = os.environ.get("GCS_CV_BUCKET", "")

# Dotted path of a class with purge(). The default only logs.
CACHE_PURGER = os.environ.get("CACHE_PURGER", "core.purge.LogPurger")
CLOUDFLARE_ZONE_ID = os.environ.get("CLOUDFLARE_ZONE_ID", "")
CLOUDFLARE_PURGE_TOKEN = os.environ.get("CLOUDFLARE_PURGE_TOKEN", "")

# Rebuilds the static site on Cloudflare Pages after a change goes live.
SITE_DEPLOYER = os.environ.get("SITE_DEPLOYER", "core.deploy.LogDeployer")
PAGES_DEPLOY_HOOK_URL = os.environ.get("PAGES_DEPLOY_HOOK_URL", "")

LANGUAGE_CODE = "en-gb"
TIME_ZONE = "UTC"
USE_I18N = False
USE_TZ = True


REST_FRAMEWORK = {
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "DEFAULT_PARSER_CLASSES": ["rest_framework.parsers.JSONParser"],
    "DEFAULT_AUTHENTICATION_CLASSES": [],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],
    "UNAUTHENTICATED_USER": None,
}

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "INFO"},
}

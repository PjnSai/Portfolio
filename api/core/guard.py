"""Request guard. Runs before any view.

1. State-changing requests must come from the site: exact Origin match and
   Sec-Fetch-Site same-origin or same-site (the site and the API are hosts of
   one domain). Admin reads may also come from the site, or from no browser
   page at all, but never from another origin.
2. Everything under /api/v1/admin/ needs a valid Cloudflare Access token, checked
   on every request and before the URL is resolved, so unknown paths look the
   same as known ones.
3. Admin requests are capped per client per minute.
4. Public POSTs are capped per client per minute, counted first, before
   any other check reads the request. Preflights and admin requests are not
   counted here.
5. Bodies over the size limit are refused before anything reads them. The
   limit is 1 MB, except for the media and CV upload routes.
6. If the database or Redis is down, admin requests and public POSTs get a
   plain 503: the forms fail closed. Public reads use neither in the guard,
   so they keep answering.
"""

import logging

import redis
from django.conf import settings
from django.db import DatabaseError, InterfaceError

from core import abuse, access, ratelimit, responses
from core.authz import SAFE_METHODS

log = logging.getLogger(__name__)

ADMIN_PREFIX = "/api/v1/admin"
UPLOAD_PATH = ADMIN_PREFIX + "/media"
CV_UPLOAD_PATH = ADMIN_PREFIX + "/cv/versions"
FORM_OVERHEAD = 65_536
UNAVAILABLE = (DatabaseError, InterfaceError, redis.RedisError)


def _is_admin(path):
    return path == ADMIN_PREFIX or path.startswith(ADMIN_PREFIX + "/")


FROM_SITE = ("same-origin", "same-site")


def _same_origin(request, admin):
    site = request.headers.get("Sec-Fetch-Site")
    origin = request.headers.get("Origin")
    if request.method in SAFE_METHODS:
        if not admin:
            return True
        # An image tag sends no Origin; a fetch from the site sends its own.
        return site in (None, *FROM_SITE) and origin in (None, settings.SITE_ORIGIN)
    if not settings.SITE_ORIGIN or site not in FROM_SITE:
        return False
    return origin == settings.SITE_ORIGIN


def _body_refusal(request):
    raw = request.META.get("CONTENT_LENGTH") or "0"
    if not raw.isdigit():
        return responses.bad_request()
    limit = settings.MAX_BODY_BYTES
    if request.path == UPLOAD_PATH:
        limit = settings.MEDIA_MAX_BYTES + FORM_OVERHEAD
    elif request.path == CV_UPLOAD_PATH:
        limit = settings.CV_MAX_BYTES + FORM_OVERHEAD
    return responses.too_large() if int(raw) > limit else None


class GuardMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self._respond(request)
        # After the view and any transaction it ran in; at most once a minute.
        abuse.flush_if_due()
        return response

    def _respond(self, request):
        try:
            refusal = self._check(request)
        except UNAVAILABLE as error:
            return self._unavailable(error)
        return refusal or self.get_response(request)

    def _check(self, request):
        admin = _is_admin(request.path)
        if not admin and request.method == "POST":
            wait = ratelimit.public_post_cap(request)
            if wait:
                return abuse.refused(abuse.RATE_LIMITED, responses.limited(wait))
        too_big = _body_refusal(request)
        if too_big:
            return abuse.refused(abuse.GUARD_REFUSED, too_big)
        if not _same_origin(request, admin):
            return abuse.refused(abuse.GUARD_REFUSED, responses.forbidden())
        if not admin:
            return None
        if not access.is_valid(request.headers.get(access.HEADER)):
            return abuse.refused(abuse.GUARD_REFUSED, responses.forbidden())
        request.access_verified = True
        wait = ratelimit.request_cap(request)
        if wait:
            return abuse.refused(abuse.RATE_LIMITED, responses.limited(wait))
        return None

    def process_view(self, request, view, args, kwargs):
        # Deny by default: an admin URL without a declared level is refused,
        # and a view with a level is refused if the guard did not vet it.
        declared = hasattr(view, "admin_level")
        vetted = getattr(request, "access_verified", False)
        if _is_admin(request.path) != declared or (declared and not vetted):
            return responses.forbidden()
        return None

    def process_exception(self, request, exception):
        # Admin only. Public routes are not turned into a 503 here.
        if _is_admin(request.path) and isinstance(exception, UNAVAILABLE):
            return self._unavailable(exception)
        return None

    def _unavailable(self, error):
        log.error("dependency unavailable: %s", type(error).__name__)
        return responses.unavailable()

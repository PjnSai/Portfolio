"""The public contact form route. It takes no cookie or session, so it needs
no CSRF token; the request guard still requires the site's own Origin on the
POST. The CV copy request (core.cv_views) goes through the same steps."""

import json
import logging
from contextlib import suppress

from django.conf import settings
from django.utils.module_loading import import_string
from django.views.decorators.csrf import csrf_exempt

from core import abuse, blocklist, contact, ratelimit, responses, turnstile
from core import limits as contact_limits
from core.guard import UNAVAILABLE
from core.models import ContactMessage

log = logging.getLogger(__name__)

FIELDS = {"name", "email", "reason", "body", "website", "elapsed", "turnstile"}
# A message at its longest is about 5 kB of JSON.
MAX_BODY_BYTES = 20_000


def _logged(outcome, message=None):
    if message is None:
        log.info("contact outcome=%s", outcome)
    else:
        log.info("contact id=%s outcome=%s", message.id, outcome)


@csrf_exempt
def submit(request):
    if request.method != "POST":
        return responses.method_not_allowed(("POST",))
    data, refusal = read_json(request)
    if refusal:
        return refusal
    values, errors = contact.clean(data)
    if errors:
        _logged("invalid")
        return abuse.refused(abuse.REJECTED_FORM, responses.invalid(errors))
    try:
        return accept(data, values, ratelimit.client_address(request))
    except contact.Limited as limit:
        _logged("rate_limited")
        return limited(limit)
    except (*UNAVAILABLE, turnstile.Unavailable) as error:
        return unavailable(error)


def limited(limit):
    """The refusal for a contact.Limited, from this form or a CV request."""
    full = isinstance(limit, contact.InboxFull)
    detail = responses.INBOX_FULL if full else responses.TOO_MANY_MESSAGES
    return abuse.refused(abuse.RATE_LIMITED, responses.limited(limit.seconds, detail))


def read_json(request, fields=FIELDS):
    """(the JSON object sent, None), or (None, the refusal to send). A
    refusal is counted as a rejected form."""
    data, refusal = _read_json(request, fields)
    if refusal:
        abuse.count(abuse.REJECTED_FORM)
    return data, refusal


def _read_json(request, fields):
    length = request.META.get("CONTENT_LENGTH") or "0"
    if not length.isdigit() or int(length) > MAX_BODY_BYTES:
        return None, responses.too_large()
    if request.content_type != "application/json":
        return None, responses.bad_request()
    try:
        data = json.loads(request.body)
    except ValueError:
        return None, responses.bad_request()
    if not isinstance(data, dict) or set(data) - fields:
        return None, responses.bad_request()
    return data, None


def passes_turnstile(token):
    """True if Turnstile says this token is good. Raises Unavailable if it could
    not be asked."""
    if not isinstance(token, str) or not 0 < len(token) <= turnstile.TOKEN_MAX:
        return False
    return bool(import_string(settings.TURNSTILE_VERIFIER)().verify(token))


def accept(
    data,
    values,
    address,
    kind=ContactMessage.Kind.MESSAGE,
    repeat=None,
    sent=responses.contact_sent,
):
    """Every check and limit, then store. repeat is the text whose repeat
    within a day counts as spam; the body unless given. sent makes the answer
    once Turnstile and the limits have passed: the same one whether the
    message was stored, quarantined, dropped as spam or from a blocked or
    held sender."""
    limits = contact_limits.effective()
    contact.count_attempt(address, limits)
    contact.check_inbox(limits)
    if not passes_turnstile(data.get("turnstile")):
        _logged("bad_challenge")
        return abuse.refused(abuse.TURNSTILE_FAILED, responses.bad_challenge())
    # Before any cap is counted, so a blocked sender uses none of them, and
    # answered like dropped spam, so they cannot tell they are blocked. If the
    # check itself fails the error reaches the handler: 503, nothing stored.
    if blocklist.hit(values["email"]):
        _logged("blocked_dropped")
        abuse.count(abuse.BLOCKED_SENDER)
        return sent()
    contact.count_email(values["email"], limits)
    sender = contact.email_hash(values["email"])
    # After the per-email limit, so a held sender still uses it; before the
    # marker and the daily caps, so a dropped message touches neither.
    left = contact.hold_left(sender)
    if left is not None:
        contact.count_dropped(sender, left)
        _logged("held_dropped")
        abuse.count(abuse.HELD_DROPPED)
        return sent()
    seconds = contact.seconds_open(data.get("elapsed"))
    honeypot = data.get("website", "")
    repeat = values["body"] if repeat is None else repeat
    first_sender = contact.claim_body(repeat, sender)
    repeated = first_sender is not None
    # From here on, a message that is not stored gives its body's marker back,
    # so sending it again later is not taken for a repeat.
    try:
        score, outcome = contact.spam_score(values, honeypot, seconds, repeated, limits)
        spam = outcome is not None
        if spam:
            abuse.count(abuse.kind_of_spam(outcome))
        # Only messages earn strikes, never a request for the CV alone. A
        # strike counts even if the spam cap then drops the message.
        if (
            spam
            and kind == ContactMessage.Kind.MESSAGE
            and contact.is_strike(
                values, honeypot, seconds, first_sender == sender, limits
            )
        ):
            contact.strike(sender)
        if not contact.count_daily(spam, limits):
            _release(repeat, repeated)
            _logged("spam_dropped")
            return sent()
        message = contact.store(values, address, score, spam=spam, kind=kind)
    except Exception:
        _release(repeat, repeated)
        raise
    _logged(outcome or "stored", message)
    return sent()


def _release(text, repeated):
    # A repeat's marker belongs to the message stored earlier, so it stays.
    if not repeated:
        with suppress(*UNAVAILABLE):
            contact.release_body(text)


def unavailable(error):
    log.error("contact unavailable: %s", type(error).__name__)
    return responses.unavailable()

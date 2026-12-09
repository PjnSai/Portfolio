"""Rate limits. Counters and sign-in cool-downs live in Redis, each with an
expiry.

Addresses are only ever handled as a keyed hash. If Redis is down these
functions raise, and the request guard answers 503, except
public_cap: public reads fail static, so it lets the request through.
"""

import hashlib
import hmac
import ipaddress
import logging
import math
import time

import redis
from django.conf import settings

from core import audit, cache, notify
from core.limits import SIGN_IN_ALERT_STEPS, SIGN_IN_KEEP, SIGN_IN_LADDER

log = logging.getLogger(__name__)


def keyed(value):
    key = settings.SECRET_KEY.encode()
    return hmac.new(key, f"rate:{value}".encode(), hashlib.sha256).hexdigest()


def client_key(request):
    # Admin requests reach this point only with a valid Cloudflare Access token,
    # so Cloudflare's client address header can be used here. For public reads
    # it is trusted only as far as the edge is: the edge limit comes first.
    # A value that is not an address is ignored, so a client cannot pick a
    # fresh key per request by sending any string it likes.
    return keyed(f"ip:{client_address(request)}")


def client_address(request):
    """The address every per-address limit counts, and the one hashed into a
    stored message. An IPv6 address stands for its /64 network, which one
    visitor usually holds whole, so changing address inside it gives no fresh
    limits."""
    header = request.headers.get("Cf-Connecting-Ip", "").strip()
    try:
        return _grouped(ipaddress.ip_address(header))
    except ValueError:
        pass
    remote = request.META.get("REMOTE_ADDR", "")
    try:
        return _grouped(ipaddress.ip_address(remote))
    except ValueError:
        return remote


def _grouped(address):
    if address.version == 4:
        return str(address)
    # An IPv4 address written as IPv6 is that IPv4 address; its /64 would be
    # one network shared by every such address.
    if address.ipv4_mapped is not None:
        return str(address.ipv4_mapped)
    network = int(address) >> 64 << 64
    return str(ipaddress.IPv6Network((network, 64)))


def _increment(name, seconds):
    # The key is created with its expiry first, so a counter can never outlive
    # its window.
    client = cache.client()
    client.set(name, 0, ex=seconds, nx=True)
    return client.incr(name)


def hit(name, seconds):
    """Count one use of a bucket and return the count so far in its window."""
    return _increment(name, seconds)


def request_cap(request):
    """Seconds to wait if this client is over the per-minute cap, else None."""
    now = time.time()
    count = _increment(f"requests:{client_key(request)}:{int(now // 60)}", 60)
    if count > settings.ADMIN_REQUESTS_PER_MINUTE:
        return 60 - int(now % 60)
    return None


def public_post_cap(request):
    """Seconds to wait if this client has sent too many public POSTs this
    minute, else None. Counted before anything reads the request, so junk
    costs one count and nothing more. Raises if Redis is down."""
    now = time.time()
    count = _increment(f"post:{client_key(request)}:{int(now // 60)}", 60)
    if count > settings.PUBLIC_POST_PER_MINUTE:
        return 60 - int(now % 60)
    return None


def public_cap(request, route, limit):
    """Seconds to wait if this client is over a public read's per-minute cap,
    else None. Each route has its own counter. With Redis down there is no
    count, and the read goes ahead."""
    now = time.time()
    try:
        count = _increment(f"public:{route}:{client_key(request)}:{int(now // 60)}", 60)
    except redis.RedisError as error:
        log.warning("public rate limit skipped: %s", type(error).__name__)
        return None
    if count > limit:
        return 60 - int(now % 60)
    return None


# Failed recovery-key and bootstrap-token attempts from one address climb the
# steps in limits.SIGN_IN_LADDER. One hash per address: the step it is on, the
# failures so far on that step, and when its cool-down ends (Unix seconds, 0
# for none). A failure that arrives while a cool-down runs is not counted, so
# nothing can make a cool-down longer. The hash goes 7 days after the last
# failure. ARGV: now, seconds to keep, then failures and seconds for each step.
_FAILURE = """
local now = tonumber(ARGV[1])
local held = redis.call('HMGET', KEYS[1], 'step', 'failures', 'until')
local step = tonumber(held[1]) or 1
local failures = (tonumber(held[2]) or 0) + 1
local ends = tonumber(held[3]) or 0
if ends > now then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
  return {0, ends}
end
local started = 0
if failures >= tonumber(ARGV[1 + 2 * step]) then
  started = step
  ends = now + tonumber(ARGV[2 + 2 * step])
  failures = 0
  if step < (#ARGV - 2) / 2 then
    step = step + 1
  end
end
redis.call('HSET', KEYS[1], 'step', step, 'failures', failures, 'until', ends)
redis.call('EXPIRE', KEYS[1], ARGV[2])
return {started, ends}
"""

_clock = time.time


def _ladder_key(request):
    return f"signin:{client_key(request)}"


def sign_in_wait(request):
    """Seconds left of this client's sign-in cool-down, else None. One HGET.
    Raises if Redis is down, and the guard answers 503."""
    ends = cache.client().hget(_ladder_key(request), "until")
    if ends is None:
        return None
    left = math.ceil(int(ends) - _clock())
    return left if left > 0 else None


def sign_in_failed(request):
    """Count one failed recovery-key or bootstrap-token attempt."""
    steps = [n for step in SIGN_IN_LADDER for n in (step.failures, step.seconds)]
    script = cache.client().register_script(_FAILURE)
    started, _ = script(
        keys=[_ladder_key(request)],
        args=[int(_clock()), int(SIGN_IN_KEEP.total_seconds()), *steps],
    )
    if started:
        _cool_down_started(int(started))


def sign_in_succeeded(request):
    """A passkey sign-in or a recovery went through: start this client again."""
    cache.client().delete(_ladder_key(request))


def _cool_down_started(step):
    scope = f"sign-in-step-{step}"
    audit.record("lockout", actor="system", scope=scope)
    if step not in SIGN_IN_ALERT_STEPS:
        return
    try:
        notify.send("lockout", scope=scope)
    except Exception:
        # The cool-down stands whether or not the owner could be told.
        log.exception("lockout notification failed")

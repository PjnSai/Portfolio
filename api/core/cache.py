from functools import lru_cache

import redis
from django.conf import settings


class NotConfigured(redis.ConnectionError):
    """REDIS_URL is empty. A misconfiguration, not an outage: no fallback
    accepts it, so it always fails closed."""


@lru_cache(maxsize=4)
def _connect(url):
    return redis.Redis.from_url(url, socket_connect_timeout=1, socket_timeout=1)


def client():
    """Redis connection. Raises when Redis is not configured, so callers fail closed."""
    if not settings.REDIS_URL:
        raise NotConfigured("REDIS_URL is not set")
    return _connect(settings.REDIS_URL)


def outage(error):
    """True when error means Redis is configured but cannot be reached."""
    return isinstance(error, redis.RedisError) and not isinstance(error, NotConfigured)

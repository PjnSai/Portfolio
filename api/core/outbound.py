"""Outbound HTTP calls to the services the API depends on.

None of them should ever answer with a redirect, so a redirect is a failure:
it raises HTTPError (an OSError) like any other answer outside 2xx, and no
request is made to the Location address. urllib would otherwise send the same
headers, including Authorization, on to wherever the redirect points.
"""

from urllib.request import HTTPRedirectHandler, build_opener


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def opener(*handlers):
    return build_opener(NoRedirect, *handlers)


_opener = opener()


def urlopen(request, timeout):
    return _opener.open(request, timeout=timeout)

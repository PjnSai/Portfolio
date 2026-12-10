import { describe, expect, it, vi } from "vitest";
import { RETRIES, secondsToWait, withRetries } from "@/lib/build-retry";
import { loadCvStatus } from "@/lib/public/cv-build";
import { loadSite } from "@/lib/site";

const SITE = { settings: {}, sections: [{ title: "Projects" }], palettes: [], media: {} };
const CV = { can_view: true, can_request: true, instant_download: true, updated: "2026-11-20" };
const ENV = { API_BASE_URL: "http://localhost:8100" };

const tooMany = (retryAfter?: string) =>
  new Response("slow down", { status: 429, headers: retryAfter === undefined ? {} : { "Retry-After": retryAfter } });

/** A fetch that answers from the list, in order, and counts its calls. */
function answers(...list: Array<() => Response>) {
  const fetcher = vi.fn(async () => {
    const next = list[Math.min(fetcher.mock.calls.length - 1, list.length - 1)];
    return next();
  });
  return fetcher as unknown as typeof fetch & { mock: { calls: unknown[][] } };
}

function waiting() {
  const lines: string[] = [];
  const waits: number[] = [];
  return {
    lines,
    waits,
    log: (line: string) => lines.push(line),
    wait: async (seconds: number) => {
      waits.push(seconds);
    },
  };
}

describe("secondsToWait", () => {
  it.each([
    ["7", 7],
    ["1", 1],
    ["59", 59],
    ["60", 60],
    ["61", 60],
    ["3600", 60],
    ["2.2", 3],
    [" 12 ", 12],
  ])("%s waits %s seconds", (header, seconds) => {
    expect(secondsToWait(header)).toBe(seconds);
  });

  it.each([null, "", "  ", "0", "-3", "soon", "NaN", "Infinity", "Wed, 21 Oct 2026 07:28:00 GMT"])(
    "%s waits the default 5 seconds",
    (header) => {
      expect(secondsToWait(header)).toBe(5);
    },
  );
});

describe("loadSite on a 429", () => {
  it("waits the told seconds, says so once, and tries again", async () => {
    const fetcher = answers(() => tooMany("7"), () => Response.json(SITE));
    const w = waiting();

    const site = await loadSite(ENV, fetcher, w);

    expect(site.sections).toEqual(SITE.sections);
    expect(fetcher.mock.calls).toHaveLength(2);
    expect(w.lines).toEqual(["waiting 7 seconds"]);
    expect(w.waits).toEqual([7]);
  });

  it("waits 5 seconds when the header is missing", async () => {
    const fetcher = answers(() => tooMany(), () => Response.json(SITE));
    const w = waiting();

    await loadSite(ENV, fetcher, w);

    expect(w.waits).toEqual([5]);
    expect(w.lines).toEqual(["waiting 5 seconds"]);
  });

  it("never waits more than 60 seconds", async () => {
    const fetcher = answers(() => tooMany("900"), () => Response.json(SITE));
    const w = waiting();

    await loadSite(ENV, fetcher, w);

    expect(w.waits).toEqual([60]);
    expect(w.lines).toEqual(["waiting 60 seconds"]);
  });

  it("goes on after four 429s in a row", async () => {
    const fetcher = answers(
      () => tooMany("1"),
      () => tooMany("2"),
      () => tooMany("3"),
      () => tooMany("4"),
      () => Response.json(SITE),
    );
    const w = waiting();

    await loadSite(ENV, fetcher, w);

    expect(fetcher.mock.calls).toHaveLength(5);
    expect(w.waits).toEqual([1, 2, 3, 4]);
    expect(w.lines).toEqual(["waiting 1 seconds", "waiting 2 seconds", "waiting 3 seconds", "waiting 4 seconds"]);
  });

  it("fails as it always has after five 429s", async () => {
    const fetcher = answers(() => tooMany("1"));
    const w = waiting();

    await expect(loadSite(ENV, fetcher, w)).rejects.toThrow("GET /api/v1/site answered 429.");

    expect(fetcher.mock.calls).toHaveLength(1 + RETRIES);
    expect(w.waits).toHaveLength(RETRIES);
  });

  it.each([503, 404, 500])("does not retry a %s", async (status) => {
    const fetcher = answers(() => new Response("no", { status }));
    const w = waiting();

    await expect(loadSite(ENV, fetcher, w)).rejects.toThrow(`answered ${status}`);

    expect(fetcher.mock.calls).toHaveLength(1);
    expect(w.lines).toEqual([]);
  });

  it("does not retry a network error", async () => {
    const fetcher = vi.fn(async () => Promise.reject(new TypeError("fetch failed")));
    const w = waiting();

    await expect(loadSite(ENV, fetcher as unknown as typeof fetch, w)).rejects.toThrow("fetch failed");

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(w.lines).toEqual([]);
  });

  it("asks again with a fresh timeout each time", async () => {
    const signals: AbortSignal[] = [];
    const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
      signals.push(init?.signal as AbortSignal);
      return signals.length === 1 ? tooMany("1") : Response.json(SITE);
    });

    await loadSite(ENV, fetcher as unknown as typeof fetch, waiting());

    expect(signals).toHaveLength(2);
    expect(signals[0]).not.toBe(signals[1]);
  });
});

describe("loadCvStatus on a 429", () => {
  it("waits the told seconds and reads the status", async () => {
    const fetcher = answers(() => tooMany("9"), () => Response.json(CV));
    const w = waiting();

    const status = await loadCvStatus(ENV, fetcher, w);

    expect(status).toEqual({ canView: true, canRequest: true, instantDownload: true, updated: "2026-11-20" });
    expect(w.lines).toEqual(["waiting 9 seconds"]);
  });

  it("uses 5 seconds without a header and 60 at most", async () => {
    const none = waiting();
    await loadCvStatus(ENV, answers(() => tooMany(), () => Response.json(CV)), none);
    const long = waiting();
    await loadCvStatus(ENV, answers(() => tooMany("120"), () => Response.json(CV)), long);

    expect(none.waits).toEqual([5]);
    expect(long.waits).toEqual([60]);
  });

  it("goes on after four 429s", async () => {
    const fetcher = answers(
      () => tooMany("1"),
      () => tooMany("1"),
      () => tooMany("1"),
      () => tooMany("1"),
      () => Response.json(CV),
    );

    expect(await loadCvStatus(ENV, fetcher, waiting())).not.toBeNull();
    expect(fetcher.mock.calls).toHaveLength(5);
  });

  it("fails the build after five 429s, not leaving the button out", async () => {
    const fetcher = answers(() => tooMany("1"));
    const w = waiting();

    await expect(loadCvStatus(ENV, fetcher, w)).rejects.toThrow("answered 429");

    expect(fetcher.mock.calls).toHaveLength(1 + RETRIES);
  });

  it.each([500, 503, 404])("still gives null for a %s", async (status) => {
    const fetcher = answers(() => new Response("no", { status }));
    const w = waiting();

    expect(await loadCvStatus(ENV, fetcher, w)).toBeNull();
    expect(fetcher.mock.calls).toHaveLength(1);
    expect(w.lines).toEqual([]);
  });

  it("still gives null for a network error and for an answer it cannot read", async () => {
    const offline = vi.fn(async () => Promise.reject(new TypeError("offline")));
    expect(await loadCvStatus(ENV, offline as unknown as typeof fetch, waiting())).toBeNull();
    expect(await loadCvStatus(ENV, answers(() => new Response("not json")), waiting())).toBeNull();
    expect(await loadCvStatus(ENV, answers(() => Response.json({})), waiting())).toBeNull();
  });
});

describe("withRetries", () => {
  it("returns an answer that is not a 429 without waiting", async () => {
    const w = waiting();
    const response = await withRetries(async () => new Response("ok"), w);

    expect(response.status).toBe(200);
    expect(w.lines).toEqual([]);
  });
});

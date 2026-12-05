// What the API's CV status says may be shown, and the one read of it a page
// visit makes. No imports: the hero's loader fetches this as a small chunk of
// its own at idle, after the first load.

export type CvStatus = {
  canView: boolean;
  canRequest: boolean;
  /** The API leaves the key out when it is off, so a missing key is off. */
  instantDownload: boolean;
  updated: string | null;
};

const DAY = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

export function parseStatus(body: unknown): CvStatus | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const data = body as Record<string, unknown>;
  if (typeof data.can_view !== "boolean" || typeof data.can_request !== "boolean") return null;
  return {
    canView: data.can_view,
    canRequest: data.can_request,
    instantDownload: data.instant_download === true,
    updated: typeof data.updated === "string" && DAY.test(data.updated) ? data.updated : null,
  };
}

/** Whether the site says anything about a CV: only if a button or the form would show. */
export function cvShown(status: CvStatus | null): boolean {
  return Boolean(status && (status.canView || status.canRequest));
}

type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

/** The status, or null if it cannot be had: then the site shows nothing. */
export async function fetchStatus(fetcher: Fetcher, origin: string): Promise<CvStatus | null> {
  try {
    const response = await fetcher(`${origin}/api/v1/cv`, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "default",
    });
    if (!response.ok) return null;
    return parseStatus(await response.json().catch(() => null));
  } catch {
    return null;
  }
}

let once: Promise<CvStatus | null> | null = null;

/** Resolves once the page's load event has fired. */
export function loaded(): Promise<void> {
  if (document.readyState === "complete") return Promise.resolve();
  return new Promise((done) => window.addEventListener("load", () => done(), { once: true }));
}

/**
 * The status for this page visit, asked for once, after the page has loaded,
 * and shared by the hero's Preview CV button and the contact form. It also
 * wakes an API that has gone to sleep before anyone sends.
 */
export function pageStatus(origin: string): Promise<CvStatus | null> {
  once ??= loaded().then(() => fetchStatus((url, init) => fetch(url, init), origin));
  return once;
}

/** For tests: forget the read. */
export function resetPageStatus(): void {
  once = null;
}

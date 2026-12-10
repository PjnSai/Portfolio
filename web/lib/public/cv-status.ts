// What the API's CV status says may be shown. It is read at build time only
// (cv-build); the browser never asks for it.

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

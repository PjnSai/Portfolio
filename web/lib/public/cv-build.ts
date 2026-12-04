// The CV status as the build sees it, so the contact form's CV option is
// written into the page only while requests are on. A switch changes nothing
// until the next build; the browser's own read decides whether the option
// shows (see ContactApp). Fail static: if the API cannot be read, the option
// is left out and the build goes on.

import { apiOrigin } from "@/lib/api-base";
import { type CvStatus, parseStatus } from "@/lib/public/cv-status";

const TIMEOUT_MS = 15_000;

export async function loadCvStatus(
  env: Record<string, string | undefined> = process.env,
  fetcher: typeof fetch = fetch,
): Promise<CvStatus | null> {
  const origin = apiOrigin(env.API_BASE_URL);
  if (!origin || env.SKIP_SITE_FETCH === "1") return null;
  try {
    const response = await fetcher(`${origin}/api/v1/cv`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: "force-cache",
    });
    return response.ok ? parseStatus(await response.json()) : null;
  } catch {
    return null;
  }
}

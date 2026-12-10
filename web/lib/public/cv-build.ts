// The CV status as the build sees it. The hero's Preview CV button is written
// into the page only while viewing is on, and the contact form's CV option only
// while requests are on; the browser does not ask again. The API rebuilds the
// site when a switch changes or a version goes live, and refuses a view or a
// request while its switch is off, so a page built before the change only gets
// a refusal. Fail static: if the API cannot be read, neither is written and the
// build goes on.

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

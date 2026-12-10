// Reading the API while the site builds. A build calls the API a few times in
// a row and the API may answer 429 (too many requests) to the last of them.
// The answer says how long to wait; the build waits that long and asks again,
// rather than fail or leave something out. Build code only: nothing here is
// sent to the browser.

export const RETRIES = 4;
const DEFAULT_SECONDS = 5;
const MAX_SECONDS = 60;

export type Waiting = {
  /** Resolves after the given number of seconds. Replaced in tests. */
  wait?: (seconds: number) => Promise<void>;
  /** Prints one line to the build log. Replaced in tests. */
  log?: (line: string) => void;
};

const pause = (seconds: number) => new Promise<void>((done) => setTimeout(done, seconds * 1000));

/** Seconds from a Retry-After header: 5 if it is missing or not a positive
 *  number, and never more than 60. */
export function secondsToWait(header: string | null): number {
  const seconds = header === null || header.trim() === "" ? Number.NaN : Number(header);
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_SECONDS;
  return Math.min(Math.ceil(seconds), MAX_SECONDS);
}

/** Runs the request; on a 429 waits as told and runs it again, up to RETRIES
 *  more times. Returns the last answer, which is still a 429 if the API never
 *  let up. Any other answer, and any error from the request, is returned or
 *  thrown as it is. */
export async function withRetries(
  request: () => Promise<Response>,
  { wait = pause, log = console.log }: Waiting = {},
): Promise<Response> {
  let response = await request();
  for (let retry = 0; retry < RETRIES && response.status === 429; retry += 1) {
    const seconds = secondsToWait(response.headers.get("Retry-After"));
    await response.body?.cancel().catch(() => undefined);
    log(`waiting ${seconds} seconds`);
    await wait(seconds);
    response = await request();
  }
  return response;
}

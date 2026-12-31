// Load test for the staging API. How to run it: docs/DEPLOY.md, section 7.5.
// It only sends GET requests to public routes, about 3,000 in five minutes,
// and it stops early if the API starts to fail.
import { check, sleep } from "k6";
import exec from "k6/execution";
import http from "k6/http";
import { Counter, Trend } from "k6/metrics";

// Fixed on purpose, so this file cannot be pointed at the live site.
const API = "https://api-staging.pujanshahi.co.uk";

// Requests a minute from one address, as in api/config/limits.py.
const LIMITS = [
  { name: "site", path: "/api/v1/site", perMinute: 20 },
  { name: "cv-status", path: "/api/v1/cv", perMinute: 10 },
  // No image has this name. The limit is counted before the lookup, so the
  // answer is 404 up to the limit and 429 after it.
  { name: "media", path: "/api/v1/media/load-test", perMinute: 60 },
];

const answered = new Counter("answers_ok");
const refusedByApi = new Counter("answers_429_from_the_api");
const refusedAhead = new Counter("answers_429_from_google_or_cloudflare");
const failed = new Counter("answers_failed");
const healthTime = new Trend("time_health", true);
const readTime = new Trend("time_site_read", true);
const refusalTime = new Trend("time_site_refused", true);

export const options = {
  userAgent: "portfolio-staging-load-test",
  setupTimeout: "90s",
  scenarios: {
    // Each public read stops at exactly its own limit.
    limits: {
      executor: "per-vu-iterations",
      exec: "limits",
      vus: LIMITS.length,
      iterations: 1,
      maxDuration: "130s",
    },
    // Requests that reach the API but not the database or Redis.
    health: {
      executor: "ramping-arrival-rate",
      exec: "health",
      startTime: "135s",
      startRate: 5,
      timeUnit: "1s",
      preAllocatedVUs: 30,
      maxVUs: 30,
      stages: [{ target: 30, duration: "60s" }],
    },
    // One address flooding a route that is limited.
    flood: {
      executor: "ramping-arrival-rate",
      exec: "flood",
      startTime: "200s",
      startRate: 5,
      timeUnit: "1s",
      preAllocatedVUs: 40,
      maxVUs: 40,
      stages: [{ target: 40, duration: "80s" }],
    },
  },
  thresholds: {
    checks: ["rate==1"],
    answers_failed: [{ threshold: "count<25", abortOnFail: true }],
    time_health: ["p(95)<1500"],
    time_site_refused: ["p(95)<3000"],
  },
  summaryTrendStats: ["min", "med", "p(95)", "max"],
};

// A refusal is an expected answer here, so k6 does not count it as a failure.
http.setResponseCallback(http.expectedStatuses(200, 404, 429));

function get(path) {
  return http.get(API + path, { redirects: 0, timeout: "20s" });
}

function isApiRefusal(response) {
  return (
    response.status === 429 &&
    String(response.body).includes("rate_limited") &&
    Number(response.headers["Retry-After"]) >= 1
  );
}

function record(response, okStatus) {
  if (response.status === okStatus) answered.add(1);
  else if (isApiRefusal(response)) refusedByApi.add(1);
  else if (response.status === 429) refusedAhead.add(1);
  else failed.add(1);
}

// Wakes the API and the database, so the test does not measure a cold start.
export function setup() {
  for (const path of ["/health", "/api/v1/site"]) {
    let status = 0;
    for (let tries = 0; tries < 4 && status !== 200; tries += 1) {
      status = get(path).status;
      if (status !== 200) sleep(3);
    }
    if (status !== 200) exec.test.abort(`${path} answered ${status}, not 200. Nothing was tested.`);
  }
}

export function limits() {
  const limit = LIMITS[exec.scenario.iterationInTest];
  // The API counts by the clock minute, so start just after one begins, by
  // the server's clock.
  const now = new Date(get("/health").headers.Date);
  sleep(62 - now.getUTCSeconds());

  const okStatus = limit.name === "media" ? 404 : 200;
  let allowed = 0;
  let refused = 0;
  for (let sent = 0; sent < limit.perMinute + 5; sent += 1) {
    const response = get(limit.path);
    record(response, okStatus);
    if (response.status === okStatus) allowed += 1;
    if (isApiRefusal(response)) refused += 1;
  }
  console.log(`${limit.name}: ${allowed} allowed, ${refused} refused (limit ${limit.perMinute} a minute)`);
  check(null, {
    [`${limit.name} stops at its limit`]: () => allowed === limit.perMinute && refused === 5,
  });
}

export function health() {
  const response = get("/health");
  record(response, 200);
  if (response.status === 200) healthTime.add(response.timings.duration);
}

export function flood() {
  const response = get("/api/v1/site");
  record(response, 200);
  if (response.status === 200) readTime.add(response.timings.duration);
  if (isApiRefusal(response)) refusalTime.add(response.timings.duration);
}

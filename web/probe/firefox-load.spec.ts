import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type Browser, type BrowserContext, firefox as firefoxBrowser, type Page, test } from "@playwright/test";
import { API } from "../e2e/fixtures/contact";
import { OUT } from "./setup";

// Loads the pages that time out in the Firefox matrix job, over and over, and
// writes one JSON line per load to test-results/firefox-probe. Nothing here
// retries or waits longer than the matrix: a load that misses its load event
// within 30 s is recorded, inspected and counted, then the loop goes on.

const LOADS = Number(process.env.PROBE_LOADS ?? 400);
const CHUNK = 10;
// Only for checking the timeout path locally; the matrix waits 30 s.
const GOTO_TIMEOUT = Number(process.env.PROBE_GOTO_TIMEOUT || 30_000);
const BUSY = process.env.PROBE_MODE === "busy";
// One change per run, to find what the missing load event depends on:
//   PROBE_PAUSE_MS            wait this long after every load
//   PROBE_FRESH_BROWSER=1     start a new Firefox for every chunk of 10 loads
//   PROBE_WARMUP_MS           with PROBE_FRESH_BROWSER: wait this long after each launch, before the first load
//   PROBE_WAIT_MODE=commit-ready  goto with waitUntil "commit", then wait for document.readyState to be "complete"
//                             in the page (does not rely on Firefox reporting load to Playwright)
//   PROBE_ROUTE=1             give public pages the same request routing /desk pages have
//   PROBE_SKIP_SECOND=1       skip the second-page domcontentloaded check (saves 30 s per timeout)
const PAUSE_MS = Number(process.env.PROBE_PAUSE_MS || 0);
const FRESH_BROWSER = process.env.PROBE_FRESH_BROWSER === "1";
const WARMUP_MS = Number(process.env.PROBE_WARMUP_MS || 0);
const WAIT_MODE = process.env.PROBE_WAIT_MODE === "commit-ready" ? "commit-ready" : "load";
const ROUTE = process.env.PROBE_ROUTE === "1";
const SKIP_SECOND = process.env.PROBE_SKIP_SECOND === "1";
const PAGES = ["/", "/projects", "/projects/task-board", "/desk/settings"];
const WIDTHS = [320, 390, 768, 1024, 1280, 1920];
const heightFor = (width: number) => (width < 760 ? 740 : width < 1280 ? 900 : 1080);

type Plan = { path: string; width: number; scheme: "light" | "dark"; motion: "reduce" | "no-preference"; js: boolean };

function plan(index: number): Plan {
  const path = PAGES[index % PAGES.length];
  const width = WIDTHS[Math.floor(index / PAGES.length) % WIDTHS.length];
  const turn = Math.floor(index / (PAGES.length * WIDTHS.length));
  // Every eighth public load runs without JavaScript, as the no-js projects do.
  const js = path.startsWith("/desk") || turn % 8 !== 7;
  return {
    path,
    width,
    js,
    scheme: turn % 2 ? "dark" : "light",
    motion: turn % 4 < 2 ? "no-preference" : "reduce",
  };
}

const readToken = (name: string) => readFileSync(resolve(__dirname, "../../api", name), "utf8").trim();

/** The owner's session, as matrix/inbox.spec.ts sets it (no sign-in flow). */
async function signIn(context: BrowserContext, worker: number) {
  const access = readToken(".e2e-access-token");
  await context.route(`${API}/**`, (route) =>
    route.continue({
      headers: {
        ...route.request().headers(),
        "cf-access-jwt-assertion": access,
        "cf-connecting-ip": `127.0.0.${worker + 2}`,
      },
    }),
  );
  await context.addCookies([
    {
      name: "__Host-session",
      value: readToken(".e2e-session-token"),
      domain: "localhost",
      path: "/",
      httpOnly: true,
      secure: false,
      sameSite: "Strict",
    },
  ]);
}

/** Resolves with the value, or with a marker if it has not settled in time. */
function within<T>(ms: number, work: Promise<T>): Promise<T | { timedOut: number } | { error: string }> {
  return Promise.race([
    work.catch((error: unknown) => ({ error: String(error).slice(0, 300) })),
    new Promise<{ timedOut: number }>((done) => setTimeout(() => done({ timedOut: ms }), ms)),
  ]);
}

// Runs in the page; records when the page itself sees its events, and counts
// connections a resource list would not show.
const INIT = () => {
  const w = window as unknown as { __probe: { events: [string, number][]; sockets: string[] } };
  w.__probe = { events: [], sockets: [] };
  const note = (name: string) => w.__probe.events.push([name, Math.round(performance.now())]);
  document.addEventListener("readystatechange", () => note(`readystate:${document.readyState}`));
  document.addEventListener("DOMContentLoaded", () => note("DOMContentLoaded"));
  window.addEventListener("load", () => note("load"));
  window.addEventListener("pageshow", () => note("pageshow"));
  for (const name of ["EventSource", "WebSocket"] as const) {
    const Original = window[name] as unknown as new (...args: unknown[]) => object;
    if (!Original) continue;
    (window as unknown as Record<string, unknown>)[name] = new Proxy(Original, {
      construct(target, args) {
        w.__probe.sockets.push(`${name} ${String(args[0])}`);
        return new target(...args);
      },
    });
  }
};

/** What the page holds when its load event has not come. Each read has its own limit. */
async function inspect(page: Page) {
  const state = await within(
    3000,
    page.evaluate(async () => {
      const probe = (window as unknown as { __probe?: unknown }).__probe ?? null;
      const resources = performance.getEntriesByType("resource").map((entry) => {
        const r = entry as PerformanceResourceTiming;
        return {
          name: r.name.replace(location.origin, ""),
          type: r.initiatorType,
          start: Math.round(r.startTime),
          end: Math.round(r.responseEnd),
          size: r.transferSize,
        };
      });
      const images = Array.from(document.images)
        .filter((img) => !img.complete)
        .map((img) => img.currentSrc || img.src);
      const frames = Array.from(document.querySelectorAll("iframe")).map((frame) => {
        let ready = "cross-origin";
        try {
          ready = frame.contentDocument?.readyState ?? "none";
        } catch {}
        return { src: frame.src, ready };
      });
      const preloads = Array.from(document.querySelectorAll("link[rel=preload],link[rel=modulepreload],link[rel=prefetch]")).map(
        (link) => `${link.getAttribute("rel")} ${link.getAttribute("as") ?? ""} ${link.getAttribute("href")}`,
      );
      const stylesheets = Array.from(document.querySelectorAll("link[rel=stylesheet]")).map((link) => ({
        href: link.getAttribute("href"),
        loaded: Boolean((link as HTMLLinkElement).sheet),
      }));
      const scripts = Array.from(document.scripts).map((script) => ({
        src: script.src.replace(location.origin, "") || "(inline)",
        async: script.async,
        defer: script.defer,
        type: script.type,
      }));
      let workers: string[] | string = "unavailable";
      if ("serviceWorker" in navigator) {
        workers = await Promise.race([
          navigator.serviceWorker.getRegistrations().then((list) => list.map((r) => r.scope)),
          new Promise<string>((done) => setTimeout(() => done("timed out"), 1000)),
        ]);
      }
      return {
        readyState: document.readyState,
        url: location.href,
        navigation: performance.getEntriesByType("navigation").map((entry) => entry.toJSON()),
        resources,
        pendingImages: images,
        frames,
        preloads,
        stylesheets,
        scripts,
        fonts: document.fonts ? { status: document.fonts.status, size: document.fonts.size } : null,
        serviceWorkers: workers,
        probe,
      };
    }),
  );
  const readyState = await within(2000, page.evaluate(() => document.readyState));
  return { readyState, state };
}

/** Diagnostic only: does the same URL reach DOMContentLoaded on a second page? */
async function tryDomContentLoaded(context: BrowserContext, path: string) {
  const second = await context.newPage();
  const started = Date.now();
  try {
    await second.goto(path, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const dcl = Date.now() - started;
    const load = await within(5000, second.waitForLoadState("load").then(() => Date.now() - started));
    return { ok: true, dcl, loadAfter: load };
  } catch (error) {
    return { ok: false, ms: Date.now() - started, error: String(error).split("\n")[0] };
  } finally {
    await within(5000, second.close());
  }
}

async function loadOnce(browser: Browser, index: number, worker: number, firefox: string) {
  const p = plan(index);
  const context = await browser.newContext({
    ...test.info().project.use,
    viewport: { width: p.width, height: heightFor(p.width) },
    colorScheme: p.scheme,
    reducedMotion: p.motion,
    javaScriptEnabled: p.js,
  });
  if (p.path.startsWith("/desk")) await signIn(context, worker);
  else if (ROUTE) await context.route(`${API}/**`, (route) => route.continue());
  await context.addInitScript(INIT);
  const page = await context.newPage();
  const t0 = Date.now();
  const at = () => Date.now() - t0;
  const events: [number, string, string?][] = [];
  const pending = new Map<string, number>();
  const requests: [number, string, string, number | string][] = [];
  const messages: string[] = [];
  const errors: string[] = [];
  let count = 0;
  page.on("load", () => events.push([at(), "load"]));
  page.on("domcontentloaded", () => events.push([at(), "domcontentloaded"]));
  page.on("framenavigated", (frame) => events.push([at(), "framenavigated", frame === page.mainFrame() ? "main" : frame.url()]));
  page.on("request", (request) => {
    count++;
    pending.set(request.url(), at());
  });
  page.on("requestfinished", async (request) => {
    pending.delete(request.url());
    const response = await within(1000, request.response());
    const status = response && "status" in response ? response.status() : "?";
    requests.push([at(), "finished", request.url().replace(/^https?:\/\/localhost:\d+/, ""), status]);
  });
  page.on("requestfailed", (request) => {
    pending.delete(request.url());
    requests.push([at(), "failed", request.url(), request.failure()?.errorText ?? "?"]);
  });
  page.on("console", (message) => messages.push(`${at()} ${message.type()}: ${message.text().slice(0, 300)}`));
  page.on("pageerror", (error) => errors.push(`${at()} ${String(error).slice(0, 300)}`));

  const record: Record<string, unknown> = { index, worker, firefox, ...p, started: new Date(t0).toISOString() };
  let step = "goto";
  try {
    if (WAIT_MODE === "commit-ready") {
      await page.goto(p.path, { waitUntil: "commit", timeout: GOTO_TIMEOUT });
      step = "readyState";
      await page.waitForFunction(() => document.readyState === "complete", undefined, { timeout: GOTO_TIMEOUT });
    } else {
      await page.goto(p.path, { waitUntil: "load", timeout: GOTO_TIMEOUT });
    }
    record.ok = true;
    record.ms = at();
    record.readyState = await within(2000, page.evaluate(() => document.readyState));
  } catch (error) {
    record.ok = false;
    record.step = step;
    record.ms = at();
    record.error = String(error).split("\n")[0];
    record.pendingAtTimeout = [...pending].map(([url, started]) => ({ url, started }));
    record.diagnostics = await inspect(page);
    const shot = resolve(OUT, `timeout-${index}.png`);
    const taken = await within(5000, page.screenshot({ path: shot, timeout: 4000 }));
    record.screenshot = taken && typeof taken === "object" && "timedOut" in taken ? taken : shot;
    record.domContentLoadedOnSecondPage = SKIP_SECOND
      ? { ok: false, skipped: true }
      : await tryDomContentLoaded(context, p.path);
    // Any load event that arrived while the checks above ran.
    record.lateEvents = events.filter(([t]) => t > GOTO_TIMEOUT);
  }
  record.events = events;
  record.requestCount = count;
  record.requests = requests;
  record.console = messages;
  record.pageErrors = errors;
  appendFileSync(resolve(OUT, `loads-${worker}.jsonl`), JSON.stringify(record) + "\n");
  await within(10_000, context.close());
  return record.ok as boolean;
}

for (let chunk = 0; chunk * CHUNK < LOADS; chunk++) {
  test(`loads ${chunk * CHUNK} to ${Math.min(LOADS, (chunk + 1) * CHUNK) - 1}`, async ({ browser }) => {
    const worker = test.info().workerIndex;
    const own = FRESH_BROWSER ? await firefoxBrowser.launch(test.info().project.use.launchOptions) : undefined;
    if (own && WARMUP_MS) await new Promise((done) => setTimeout(done, WARMUP_MS));
    const target = own ?? browser;
    const version = target.version();
    let background: BrowserContext | undefined;
    if (BUSY) {
      // The 3D showcase animating, as the matrix's motion projects leave it.
      background = await target.newContext({ ...test.info().project.use, viewport: { width: 1280, height: 1080 } });
      await within(30_000, background.newPage().then((page) => page.goto("/")));
    }
    for (let index = chunk * CHUNK; index < Math.min(LOADS, (chunk + 1) * CHUNK); index++) {
      await loadOnce(target, index, worker, version);
      if (PAUSE_MS) await new Promise((done) => setTimeout(done, PAUSE_MS));
    }
    if (background) await within(10_000, background.close());
    if (own) await within(10_000, own.close());
  });
}

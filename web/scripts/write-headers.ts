// Runs after `next build`: writes out/_redirects and out/_headers for Cloudflare Pages, with each
// page's own Content-Security-Policy (hashes of that page's inline scripts).
// Fails the build if the home page's initial JS is over the allowed figure or a
// _headers line is too long; only then writes the build report for /desk.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { apiOrigin } from "../lib/api-base.ts";
import { allowedBytes, buildReport, checkHomeJs, REPORT_FILE } from "../lib/build-report.ts";
import { initialJsBytes } from "../lib/js-budget.ts";
import {
  buildRules,
  measureRules,
  type Page,
  routeOf,
  writeRedirects,
  writeRules,
} from "../lib/pages-headers.ts";

const OUT = "out";
const allowed = allowedBytes(process.env);

function htmlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "_next" ? [] : htmlFiles(path);
    return entry.name.endsWith(".html") ? [path] : [];
  });
}

const pages: Page[] = [];
let notFound: Page | undefined;
for (const file of htmlFiles(OUT)) {
  const name = relative(OUT, file);
  // Next writes the not-found page twice; Pages serves 404.html.
  if (name.replace(/\\/g, "/").startsWith("_not-found")) continue;
  const page = { route: routeOf(name) ?? "", html: readFileSync(file, "utf8") };
  if (routeOf(name) === null) notFound = page;
  else pages.push(page);
}
if (!notFound) throw new Error("out/404.html is missing.");
const home = pages.find((page) => page.route === "/");
if (!home) throw new Error("out/index.html is missing.");

const homeJs = initialJsBytes(home.html, (src) => {
  const path = join(OUT, src.split("?")[0]);
  return existsSync(path) ? readFileSync(path) : Buffer.alloc(0);
});
checkHomeJs(homeJs, allowed);

const text = writeRules(buildRules(pages, notFound, apiOrigin(process.env.API_BASE_URL)));
writeFileSync(join(OUT, "_headers"), text);
writeFileSync(join(OUT, "_redirects"), writeRedirects());
const { rules, longest } = measureRules(text);
console.log(`_headers: ${rules} rules for ${pages.length + 1} pages, longest line ${longest}`);

const report = buildReport({ homeJs, allowed, headers: text, homeHtml: home.html, builtAt: new Date() });
mkdirSync(join(OUT, dirname(REPORT_FILE)), { recursive: true });
writeFileSync(join(OUT, REPORT_FILE), `${JSON.stringify(report, null, 2)}\n`);
console.log(`Home initial JS: ${(homeJs / 1000).toFixed(1)} kB gzipped, ${(allowed / 1000).toFixed(1)} kB allowed`);

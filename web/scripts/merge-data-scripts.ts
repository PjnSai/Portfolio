// Runs after flatten-segments.ts and before write-headers.ts: joins each run of
// page-data scripts in every exported page into one (lib/merge-data-scripts.ts),
// so write-headers.ts hashes the final HTML. A page it cannot check fails the build.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { mergeDataScripts } from "../lib/merge-data-scripts.ts";

const OUT = "out";

function htmlFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "_next" ? [] : htmlFiles(path);
    return entry.name.endsWith(".html") ? [path] : [];
  });
}

let pages = 0;
let before = 0;
let after = 0;
for (const file of htmlFiles(OUT)) {
  const html = readFileSync(file, "utf8");
  const merged = mergeDataScripts(html, relative(OUT, file).replace(/\\/g, "/"));
  if (merged.html !== html) writeFileSync(file, merged.html);
  pages += 1;
  before += merged.pushes;
  after += merged.runs;
}
console.log(`page data scripts joined: ${before} into ${after} on ${pages} pages`);

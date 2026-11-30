// Fails if a security document names a test file that does not exist.
// Usage: node check-doc-refs.mjs [document.md ...]
// With no arguments it checks the documents below that exist and skips the
// others with a note. A backticked token counts as a test file when it looks
// like test_*.py, *.test.ts, *.test.tsx or *.spec.ts, or is a path under
// web/e2e, web/matrix or api/tests. A path is looked up from the repository
// root; a bare file name may be anywhere in the repository.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DOCS = ["docs/OWASP-MAP.md", "docs/API-TOP10-MAP.md", "docs/ASVS-L2.md", "docs/FEATURE-TESTS.md"];
const SKIP_DIRS = new Set([".git", "node_modules", ".venv", "venv", "out", ".next", "test-results", "__pycache__"]);

const looksLikeTest = (token) =>
  /(^|\/)test_[\w-]*\.py$/.test(token) ||
  /\.test\.tsx?$/.test(token) ||
  /\.spec\.ts$/.test(token) ||
  /^(web\/e2e|web\/matrix|api\/tests)(\/|$)/.test(token);

let names;
function fileNames() {
  if (names) return names;
  names = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(join(dir, entry.name));
      } else {
        names.add(entry.name);
      }
    }
  };
  walk(root);
  return names;
}

const exists = (token) => (token.includes("/") ? existsSync(join(root, token)) : fileNames().has(basename(token)));

const given = process.argv.slice(2);
const documents = given.length > 0 ? given.map((path) => resolve(path)) : DOCS.map((path) => join(root, path));

let checked = 0;
const missing = [];
for (const document of documents) {
  if (!existsSync(document)) {
    console.log(`skipped (not here): ${document}`);
    continue;
  }
  const text = readFileSync(document, "utf8");
  for (const [, raw] of text.matchAll(/`([^`\n]+)`/g)) {
    const token = raw.trim().replace(/\/$/, "");
    if (/[*${}<>\s]/.test(token) || !looksLikeTest(token)) continue;
    checked += 1;
    if (!exists(token)) missing.push(`${document}: ${token}`);
  }
}
for (const line of missing) console.error(`no such file: ${line}`);
console.log(`${checked} test file references checked, ${missing.length} missing.`);
process.exit(missing.length > 0 ? 1 : 0);

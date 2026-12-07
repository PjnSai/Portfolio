// Runs each new browser spec many times in a row, to catch a test that passes
// only when its events happen in one order. With scope "new" (the default) a
// spec counts when it was added since the base (default origin/main) or is
// untracked; a renamed or modified spec is changed, not new. With scope
// "changed" every added, modified or renamed spec counts. There is no CPU
// slowdown: under taskset a repeated spec failed for a reason that was not a
// bug (docs/DECISIONS.md).
//
//   node scripts/e2e-repeat.ts            find the specs and repeat them
//   node scripts/e2e-repeat.ts --find     only list them (and set CI outputs)
//   node scripts/e2e-repeat.ts e2e/x.spec.ts ...   repeat the files named, whatever the scope
//
// E2E_REPEAT_EACH (default 20), E2E_REPEAT_BASE (default origin/main) and
// E2E_REPEAT_SCOPE (new or changed, default new).
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";

// Specs that cannot pass a second time on the same database, for a reason that
// is not a bug. They run once, in the full browser suite. The admin suite
// enrols the first passkey in its first test. The contact spec sends real
// messages from one address, and from its third run the per-address limit
// answers instead (measured, with and without a CPU slowdown); the CV preview
// spec meets the per-address view limit from its 19th run.
const NOT_REPEATABLE = new Map([
  ["e2e/admin.spec.ts", "enrols the first passkey of a fresh database"],
  ["e2e/contact.spec.ts", "sends real messages from one address, so from its third run the form's limit answers"],
  ["e2e/cv-preview.spec.ts", "asks for CV views from one address, so from its 19th run the view limit answers"],
]);
const SPEC = /^e2e\/[a-z0-9-]+\.spec\.ts$/;

const args = process.argv.slice(2);
const findOnly = args[0] === "--find";
const named = findOnly ? [] : args;
const each = Number(process.env.E2E_REPEAT_EACH ?? "20");
const base = process.env.E2E_REPEAT_BASE ?? "origin/main";
const scope = process.env.E2E_REPEAT_SCOPE ?? "new";
if (!Number.isInteger(each) || each < 1) throw new Error("E2E_REPEAT_EACH must be a whole number above 0");
if (scope !== "new" && scope !== "changed") {
  throw new Error(`E2E_REPEAT_SCOPE must be "new" or "changed", not "${scope}"`);
}

function git(...gitArgs: string[]): string[] {
  const result = spawnSync("git", gitArgs, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

function specsOnly(paths: string[]): string[] {
  return [...new Set(paths.map((path) => path.replaceAll("\\", "/")))].filter((path) => SPEC.test(path)).sort();
}

function diffSpecs(filter: string): string[] {
  return git("diff", "--name-only", `--diff-filter=${filter}`, "--relative", base, "--", "e2e/");
}

let candidates: string[];
let notNew: string[] = [];
if (named.length > 0) {
  candidates = named.map((path) => path.replaceAll("\\", "/"));
} else {
  const untracked = git("ls-files", "--others", "--exclude-standard", "--", "e2e/");
  const changed = specsOnly([...diffSpecs("AMR"), ...untracked]);
  if (scope === "changed") {
    candidates = changed;
  } else {
    candidates = specsOnly([...diffSpecs("A"), ...untracked]);
    notNew = changed.filter((path) => !candidates.includes(path));
  }
}
const files = candidates.filter((path) => !NOT_REPEATABLE.has(path));
const excluded = [...candidates, ...notNew].filter((path) => NOT_REPEATABLE.has(path)).sort();
notNew = notNew.filter((path) => !NOT_REPEATABLE.has(path));

const lines = [
  files.length > 0
    ? `Repeating ${files.length} spec file(s) ${each} times each:`
    : named.length > 0
      ? "No repeatable spec files named."
      : `No ${scope === "new" ? "new" : "new or changed"} spec files since ${base}.`,
  ...files.map((path) => `- ${path}`),
  ...excluded.map((path) => `- ${path} not repeated: it ${NOT_REPEATABLE.get(path)}; it runs once in the full suite.`),
  ...notNew.map((path) => `- ${path} not repeated: changed, not new (scope is new); it runs once in the full suite.`),
];
console.log(lines.join("\n"));
if (findOnly && process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## Repeated specs\n\n${lines.join("\n")}\n`);
}
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `count=${files.length}\n`);
if (findOnly || files.length === 0) process.exit(0);

// Retries stay off: a pass on a second try is what this run is here to catch.
const command = ["playwright", "test", ...files, `--repeat-each=${each}`, "--retries=0", "--workers=1"];
const run = spawnSync("npx", command, { stdio: "inherit", shell: process.platform === "win32" });
process.exit(run.status ?? 1);

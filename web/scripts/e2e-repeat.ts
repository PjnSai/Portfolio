// Runs each new or changed browser spec many times in a row, to catch a test
// that passes only when its events happen in one order. A spec counts when it
// differs from the base (default origin/main), including uncommitted and new
// files. There is no CPU slowdown: under taskset a repeated spec failed for a
// reason that was not a bug (docs/DECISIONS.md).
//
//   node scripts/e2e-repeat.ts            find the specs and repeat them
//   node scripts/e2e-repeat.ts --find     only list them (and set CI outputs)
//   node scripts/e2e-repeat.ts e2e/x.spec.ts ...   repeat the files named
//
// E2E_REPEAT_EACH (default 20) and E2E_REPEAT_BASE (default origin/main).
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
if (!Number.isInteger(each) || each < 1) throw new Error("E2E_REPEAT_EACH must be a whole number above 0");

function git(...gitArgs: string[]): string[] {
  const result = spawnSync("git", gitArgs, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")} failed: ${result.stderr.trim()}`);
  return result.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
}

function changedSpecs(): string[] {
  const changed = git("diff", "--name-only", "--diff-filter=AMR", "--relative", base, "--", "e2e/");
  const untracked = git("ls-files", "--others", "--exclude-standard", "--", "e2e/");
  return [...new Set([...changed, ...untracked].map((path) => path.replaceAll("\\", "/")))]
    .filter((path) => SPEC.test(path))
    .sort();
}

const candidates = named.length > 0 ? named.map((path) => path.replaceAll("\\", "/")) : changedSpecs();
const files = candidates.filter((path) => !NOT_REPEATABLE.has(path));
const excluded = candidates.filter((path) => NOT_REPEATABLE.has(path));

const lines = [
  files.length > 0
    ? `Repeating ${files.length} spec file(s) ${each} times each:`
    : named.length > 0
      ? "No repeatable spec files named."
      : `No new or changed spec files since ${base}.`,
  ...files.map((path) => `- ${path}`),
  ...excluded.map((path) => `- ${path} not repeated: it ${NOT_REPEATABLE.get(path)}; it runs once in the full suite.`),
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

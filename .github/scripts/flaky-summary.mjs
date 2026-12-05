// Lists every browser test that failed and then passed on its retry, from
// Playwright's JSON report, in the job summary and as a warning on the test's
// line. Such a test lets the job pass, so it must never pass unnoticed.
//
//   node .github/scripts/flaky-summary.mjs web/test-results/e2e.json
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const report = process.argv[2];
const out = (text) => {
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
};

if (!report || !existsSync(report)) {
  out(`## Passed only on retry\n\nNo report at ${report ?? "(no path given)"}: the browser tests did not finish, so nothing can be listed.`);
  process.exit(0);
}

const flaky = [];
function walk(suite, path) {
  const titles = suite.title && !suite.title.endsWith(".ts") ? [...path, suite.title] : path;
  for (const spec of suite.specs ?? []) {
    for (const test of spec.tests ?? []) {
      if (test.status !== "flaky") continue;
      const failure = (test.results ?? []).find((result) => result.status !== "passed");
      flaky.push({
        file: spec.file,
        line: spec.line,
        title: [...titles, spec.title].join(" > "),
        project: test.projectName,
        error: (failure?.error?.message ?? "").split("\n")[0].slice(0, 200),
      });
    }
  }
  for (const child of suite.suites ?? []) walk(child, titles);
}
const data = JSON.parse(readFileSync(report, "utf8"));
for (const suite of data.suites ?? []) walk(suite, []);

if (flaky.length === 0) {
  out("## Passed only on retry\n\nNone: no test needed a retry.");
  process.exit(0);
}
const cell = (text) => String(text).replaceAll("|", "\\|").replaceAll("\n", " ");
out(`## Passed only on retry\n\n${flaky.length} test(s) failed once and passed on the retry. Treat each as a bug to look into.\n`);
out("| Test | Where | First failure |\n| --- | --- | --- |");
for (const test of flaky) {
  out(`| ${cell(`[${test.project}] ${test.title}`)} | web/e2e/${cell(test.file)}:${test.line} | ${cell(test.error)} |`);
  const message = `Passed only on retry: ${test.title}`.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
  console.log(`::warning file=web/e2e/${test.file},line=${test.line}::${message}`);
}

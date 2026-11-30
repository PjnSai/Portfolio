// Fails unless every licence in the given Trivy JSON reports is on the allowed
// list. Usage: node check-licences.mjs <allowed.txt> <report.json>...
// "A OR B" passes if either is allowed; "A AND B" needs both.
import { readFileSync } from "node:fs";

const [listFile, ...reports] = process.argv.slice(2);
if (!listFile || reports.length === 0) {
  console.error("usage: check-licences.mjs <allowed.txt> <report.json>...");
  process.exit(2);
}
const allowed = new Set(
  readFileSync(listFile, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#")),
);

const ok = (expression) =>
  expression
    .replace(/[()]/g, " ")
    .split(/\s+OR\s+/)
    .some((alternative) => alternative.split(/\s+AND\s+/).every((name) => allowed.has(name.trim())));

let checked = 0;
const refused = [];
for (const report of reports) {
  const results = JSON.parse(readFileSync(report, "utf8")).Results ?? [];
  for (const result of results) {
    for (const licence of result.Licenses ?? []) {
      checked += 1;
      if (!ok(licence.Name)) refused.push(`${licence.PkgName}: ${licence.Name} (${report})`);
    }
  }
}
if (checked === 0) {
  console.error("No licences found in the reports; the scan did not run.");
  process.exit(1);
}
for (const line of refused) console.error(`not allowed: ${line}`);
console.log(`${checked} licences checked, ${refused.length} not allowed.`);
process.exit(refused.length ? 1 : 0);

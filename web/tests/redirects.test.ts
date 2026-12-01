import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { ADMIN } from "@/components/admin/AdminApp";

// The site never reads a next, return or redirect value, and every navigation
// the code starts goes to a fixed path on this site.
const root = join(__dirname, "..");
const SOURCES = ["app", "components", "lib"];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const sources = SOURCES.flatMap((dir) => files(join(root, dir))).map((path) => ({
  name: relative(root, path).replace(/\\/g, "/"),
  text: readFileSync(path, "utf8"),
}));

const NAVIGATION =
  /\b(?:redirect|router\.push|router\.replace|location\.assign|location\.replace|window\.open)\(\s*([^\n]*)|location\.href\s*=\s*([^\n]*)/g;

// A literal path on this site, the admin base, or a builder given the page's own base.
const INTERNAL = [/^"\/[A-Za-z0-9]/, /^`\$\{(?:ADMIN|BASE)\}[/?]/, /^(?:contactsHref|tabHref)\(BASE,/];

const targets = sources.flatMap(({ name, text }) =>
  [...text.matchAll(NAVIGATION)].map((match) => ({ name, target: (match[1] ?? match[2]).trim() })),
);

describe("navigation targets", () => {
  it("finds the redirects the code makes", () => {
    expect(targets.some((t) => t.name === "app/desk/page.tsx" && t.target.startsWith('"/desk/sections"'))).toBe(true);
    expect(targets.length).toBeGreaterThanOrEqual(5);
  });

  it("only ever go to a fixed path on this site", () => {
    const outside = targets.filter(({ target }) => !INTERNAL.some((pattern) => pattern.test(target)));
    expect(outside).toEqual([]);
    expect(ADMIN).toBe("/desk");
  });

  it("never come from a next, return or redirect value", () => {
    const reads = sources.filter(({ text }) =>
      /\.get\(\s*["'](?:next|return|returnTo|return_to|redirect|redirect_uri|continue|url)["']\s*\)/.test(text),
    );
    expect(reads.map(({ name }) => name)).toEqual([]);
  });
});

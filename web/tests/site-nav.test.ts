import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupNav } from "@/lib/public/site-nav";

describe("the lazy nav code", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does nothing and leaves nothing to undo on a page with no nav", () => {
    vi.stubGlobal("document", { querySelector: () => null });
    expect(setupNav()).toBeUndefined();
  });

  it("is fetched by NavEnhancer with a dynamic import, never imported up front", () => {
    const source = readFileSync(resolve(__dirname, "../components/public/NavEnhancer.tsx"), "utf8");
    expect(source).toContain('import("@/lib/public/site-nav")');
    expect(source).not.toMatch(/^import [^\n]*site-nav/m);
    expect(source).not.toMatch(/^import [^\n]*\/sections"/m);
  });
});

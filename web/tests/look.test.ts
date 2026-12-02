import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { LOOK_CHOICES, lookAttributes, lookFrom, type LookChoice } from "@/lib/public/look";
import type { PublicSite } from "@/lib/site";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site", async (original) => ({ ...(await original<object>()), loadSite: load }));

const NO_CHOICES = {
  font_pair: "default",
  heading_weight: "default",
  text_size: "default",
  border_weight: "default",
  section_label: "numbered",
  hero_text: "default",
  show_stat_tiles: true,
  show_skills_ticker: true,
  show_side_tabs: true,
};

describe("lookFrom", () => {
  it("gives today's look for a site that was never published (no settings at all)", () => {
    expect(lookFrom({})).toEqual(NO_CHOICES);
  });

  it("gives today's look for every key that is missing, whatever else is set", () => {
    expect(lookFrom({ title: "A site", palette_mode: "pick", text_size: "large" })).toEqual({
      ...NO_CHOICES,
      text_size: "large",
    });
  });

  const choices = Object.entries(LOOK_CHOICES).flatMap(([name, values]) =>
    values.map((value) => [name, value] as const),
  );
  it.each(choices)("takes %s = %s as written", (name, value) => {
    expect(lookFrom({ [name]: value })[name as LookChoice]).toBe(value);
  });

  it.each(Object.keys(LOOK_CHOICES))("falls back to the default for an unknown %s", (name) => {
    const first = LOOK_CHOICES[name as LookChoice][0];
    for (const odd of ["huge", "", " large", "Large", "LARGE", null, 1, true, {}, ["large"]]) {
      expect(lookFrom({ [name]: odd })[name as LookChoice]).toBe(first);
    }
  });

  it.each(["show_stat_tiles", "show_skills_ticker", "show_side_tabs"])("%s is off only for a real false", (name) => {
    expect(lookFrom({ [name]: false })).toEqual({ ...NO_CHOICES, [name]: false });
    expect(lookFrom({ [name]: true })).toEqual(NO_CHOICES);
    for (const odd of ["false", "", 0, null, undefined, "no"]) {
      expect(lookFrom({ [name]: odd })).toEqual(NO_CHOICES);
    }
  });

  it("ignores prototype keys", () => {
    expect(lookFrom(JSON.parse('{"__proto__":{"text_size":"large"},"constructor":"x"}'))).toEqual(NO_CHOICES);
  });
});

describe("lookAttributes", () => {
  it("names the six choices and leaves the switches out", () => {
    expect(lookAttributes(lookFrom({ font_pair: "hanken-plex", section_label: "none", show_side_tabs: false }))).toEqual({
      "data-font-pair": "hanken-plex",
      "data-heading-weight": "default",
      "data-text-size": "default",
      "data-border-weight": "default",
      "data-section-label": "none",
      "data-hero-text": "default",
    });
  });
});

describe("font pairs", () => {
  const dir = new URL("../lib/font-pairs/", import.meta.url);
  const modules = readdirSync(dir)
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
    .map((file) => file.slice(0, -3))
    .sort();

  it("has one module for each pair the API allows, and no other", () => {
    expect(modules).toEqual([...LOOK_CHOICES.font_pair].sort());
  });

  it.each(LOOK_CHOICES.font_pair)("%s names itself and sets all three font variables", (pair) => {
    const source = readFileSync(new URL(`${pair}.ts`, dir), "utf8");
    expect(source).toContain(`export const FONT_PAIR = "${pair}";`);
    for (const variable of ["--font-display-face", "--font-sans-face", "--font-mono-face"]) {
      expect(source).toContain(`variable: "${variable}"`);
    }
  });

  it("never lets one pair's module import another's", () => {
    for (const pair of modules) {
      const source = readFileSync(new URL(`${pair}.ts`, dir), "utf8");
      expect(source).not.toContain("font-pairs");
    }
  });
});

describe("the stylesheet", () => {
  const css = readFileSync(new URL("../app/(site)/site.css", import.meta.url), "utf8");

  it.each([
    ['html[data-heading-weight="medium"] .site {', "--w-display: 600;"],
    ['html[data-heading-weight="light"] .site {', "--w-display: 400;"],
    ['html[data-text-size="large"] .site {', "--t-scale: 1.125;"],
    ['html[data-border-weight="fine"] .site {', "--line: 1px;"],
    ['html[data-border-weight="bold"] .site {', "--line: 3px;"],
    ['html[data-hero-text="compact"] .site {', "--hero-scale: 0.8;"],
    ['html[data-hero-text="large"] .site {', "--hero-scale: 1.06;"],
    ['html[data-section-label="none"] .section-header h2 {', "margin-top: 0;"],
  ])("has a rule for %s", (selector, declaration) => {
    const start = css.indexOf(selector);
    expect(start).toBeGreaterThan(-1);
    expect(css.slice(start, css.indexOf("}", start))).toContain(declaration);
  });

  it("changes nothing without a choice: the scales are 1 and the weights and lines are today's", () => {
    expect(css).toContain("--t-scale: 1;");
    expect(css).toContain("--line: 2px;");
    expect(css).toContain("--line-thin: 1.5px;");
    expect(css).toContain("calc(var(--t-h1) * var(--hero-scale, 1))");
  });

  it("sets every size token as a multiple of the one scale", () => {
    for (const token of ["--t-small", "--t-body", "--t-h3", "--t-h2", "--t-h1"]) {
      const line = css.split("\n").find((row) => row.trim().startsWith(`${token}:`));
      expect(line).toContain("* var(--t-scale))");
    }
  });
});

describe("the build's font choice (next.config.ts)", () => {
  const aliasFor = async (settings: Record<string, unknown>) => {
    load.mockResolvedValue({ settings, sections: [], palettes: [], media: {} } satisfies PublicSite);
    const { default: config } = await import("../next.config");
    return (await config()).turbopack?.resolveAlias?.["chosen-font-pair"];
  };

  it("points the alias at the pair the settings name", async () => {
    expect(await aliasFor({ font_pair: "fraunces-geist" })).toBe("./lib/font-pairs/fraunces-geist.ts");
    expect(await aliasFor({ font_pair: "schibsted-jetbrains" })).toBe("./lib/font-pairs/schibsted-jetbrains.ts");
    expect(await aliasFor({ font_pair: "hanken-plex" })).toBe("./lib/font-pairs/hanken-plex.ts");
  });

  it("uses the default pair when the key is missing or the site was never published", async () => {
    expect(await aliasFor({})).toBe("./lib/font-pairs/default.ts");
    expect(await aliasFor({ font_pair: "default" })).toBe("./lib/font-pairs/default.ts");
  });

  it("never builds a path from a value that is not a listed pair", async () => {
    for (const odd of ["../../secret", "hanken-plex/../x", "Hanken-Plex", "", 5, null]) {
      expect(await aliasFor({ font_pair: odd })).toBe("./lib/font-pairs/default.ts");
    }
  });
});

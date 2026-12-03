import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RootDocument } from "@/components/public/RootDocument";
import { SiteNav } from "@/components/public/SiteNav";
import { buildRules, headersFor, parseRules, writeRules } from "@/lib/pages-headers";
import {
  PALETTE_NAMES_FILE,
  paletteFileExists,
  paletteHref,
  writePaletteFile,
  writePaletteNames,
} from "@/lib/public/palette-file";
import { FALLBACK, paletteCss, pickablePalettes } from "@/lib/public/tokens";
import { ASSET_CACHE } from "@/lib/security-headers";
import type { PublicSite } from "@/lib/site";

const load = vi.hoisted(() => vi.fn());
vi.mock("@/lib/site", async (original) => ({ ...(await original<object>()), loadSite: load }));
vi.mock("chosen-font-pair", () => ({ FONT_PAIR: "default", fontVariables: "face-a face-b face-c" }));

const A = "0c63ed98-cf1f-4c4d-945f-8725c81ab5b4";
const E = "b399fb8f-5de4-462d-98f5-a81bf8046a6f";
const palette = (id: string, name: string, bg: string) => ({
  id,
  name,
  light: { ...FALLBACK.light, bg },
  dark: { ...FALLBACK.dark },
});
const PALETTES = [palette(A, "Ink and signal red", "#F4F2EE"), palette(E, "Original", "#F3EBDD")];

const site = (mode: string): PublicSite => ({
  // Any text, as an unknown mode must be read as fixed.
  settings: { palette_mode: mode as PublicSite["settings"]["palette_mode"], default_palette_id: A },
  palettes: PALETTES,
  media: {},
  sections: [],
});

const folders: string[] = [];
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "palette-file-"));
  folders.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the palette file's name", () => {
  it("is /palettes/ and sixteen hex characters of the CSS's hash", () => {
    expect(paletteHref("a{}")).toMatch(/^\/palettes\/[0-9a-f]{16}\.css$/);
  });

  it("is the same for the same CSS and different for other CSS", () => {
    expect(paletteHref(paletteCss(PALETTES))).toBe(paletteHref(paletteCss(PALETTES)));
    expect(paletteHref(paletteCss(PALETTES))).not.toBe(paletteHref(paletteCss([])));
  });
});

describe("writePaletteFile", () => {
  it("writes the CSS exactly as given, under public/, and nothing else", () => {
    const root = scratch();
    const css = paletteCss(PALETTES);
    const href = writePaletteFile(css, root);
    expect(href).toBe(paletteHref(css));
    expect(readFileSync(join(root, "public", ...href.split("/").filter(Boolean)), "utf8")).toBe(css);
    expect(readdirSync(join(root, "public", "palettes"))).toEqual([href.split("/").at(-1)]);
    expect(paletteFileExists(href, root)).toBe(true);
  });

  it("leaves an unchanged file alone when run again (Next loads its configuration more than once)", () => {
    const root = scratch();
    const css = paletteCss(PALETTES);
    const path = join(root, "public", ...writePaletteFile(css, root).split("/").filter(Boolean));
    expect(readFileSync(path, "utf8")).toBe(css);
    const first = statSync(path).mtimeMs;
    writePaletteFile(css, root);
    expect(statSync(path).mtimeMs).toBe(first);
  });

  it("keeps only the newest file, with no temporary file left over", () => {
    const root = scratch();
    const old = writePaletteFile(paletteCss([]), root);
    const now = writePaletteFile(paletteCss(PALETTES), root);
    expect(readdirSync(join(root, "public", "palettes"))).toEqual([now.split("/").at(-1)]);
    expect(paletteFileExists(old, root)).toBe(false);
  });
});

describe("writePaletteNames", () => {
  it("writes the id and name of each palette, in order, and nothing else of them", () => {
    const root = scratch();
    writePaletteNames(pickablePalettes(site("pick")), root);
    expect(JSON.parse(readFileSync(join(root, PALETTE_NAMES_FILE), "utf8"))).toEqual([
      { id: A, name: "Ink and signal red" },
      { id: E, name: "Original" },
    ]);
  });

  it("leaves an unchanged file alone when run again", () => {
    const root = scratch();
    writePaletteNames(pickablePalettes(site("pick")), root);
    const first = statSync(join(root, PALETTE_NAMES_FILE)).mtimeMs;
    writePaletteNames(pickablePalettes(site("pick")), root);
    expect(statSync(join(root, PALETTE_NAMES_FILE)).mtimeMs).toBe(first);
  });
});

describe("pickablePalettes", () => {
  it("lists the palettes only in visitor picks mode", () => {
    expect(pickablePalettes(site("pick")).map((option) => option.id)).toEqual([A, E]);
    for (const mode of ["fixed", "rotate", "anything"]) expect(pickablePalettes(site(mode))).toEqual([]);
  });
});

describe("the document head", () => {
  const head = () => {
    const html = renderToStaticMarkup(
      <RootDocument site={site("pick")}>
        <p>x</p>
      </RootDocument>,
    );
    return html.slice(0, html.indexOf("</head>"));
  };

  it("links the palette file by its CSS's name, before the boot script, with no inline style", () => {
    const text = head();
    const link = `<link rel="stylesheet" href="${paletteHref(paletteCss(PALETTES))}" data-precedence="palette"/>`;
    expect(text).toContain(link);
    expect(text.indexOf(link)).toBeLessThan(text.indexOf("<script>"));
    expect(text).not.toContain("<style");
    expect(text).not.toContain("--c-bg");
  });
});

describe("the palette file's cache rule", () => {
  it("is cached for good, like Next's own hashed files, while pages keep revalidating", () => {
    const page = { route: "/", html: "<script>self.a=1</script>" };
    const notFound = { route: "/404", html: "<script>self.c=3</script>" };
    const rules = parseRules(writeRules(buildRules([page], notFound, "")));
    const file = headersFor(rules, "/palettes/0123456789abcdef.css");
    expect(file.get("cache-control")).toBe(ASSET_CACHE);
    expect(headersFor(rules, "/").get("cache-control")).not.toBe(ASSET_CACHE);
  });
});

describe("the build's palette names (next.config.ts)", () => {
  it("points the alias at the generated file", async () => {
    load.mockResolvedValue(site("pick"));
    const { default: config } = await import("../next.config");
    const alias = (await config()).turbopack?.resolveAlias?.["chosen-palette-names"];
    expect(alias).toBe(`./${PALETTE_NAMES_FILE}`);
  });
});

describe("the Theme menu in the page", () => {
  it("carries no palette names, radios or legends, even in visitor picks mode", () => {
    const html = renderToStaticMarkup(<SiteNav name="N" sections={[]} palettes={pickablePalettes(site("pick"))} />);
    expect(html).not.toContain("Ink and signal red");
    expect(html).not.toContain("Original");
    expect(html).not.toContain('type="radio"');
    expect(html).not.toContain("<legend");
    expect(html).toMatch(/<div class="display__panel" id="display-panel" hidden=""><div class="display__groups" data-display-groups="true"><\/div>/);
  });
});

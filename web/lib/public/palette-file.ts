// The published palettes as a stylesheet file, so their CSS is not repeated in
// every page's inline data. next.config.ts writes it into public/ before
// anything is compiled, and RootDocument links it. It is a plain file, not
// imported, so Next's CSS minifier leaves the colour values exactly as written.
// Relative imports only: next.config.ts loads this file.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PALETTE_DIR } from "../security-headers.ts";

/** "/palettes/<first 16 hex of the SHA-256>.css": a new name for new CSS. */
export function paletteHref(css: string): string {
  const digest = createHash("sha256").update(css, "utf8").digest("hex").slice(0, 16);
  return `/${PALETTE_DIR}/${digest}.css`;
}

const fileOf = (href: string, root: string) => join(root, "public", ...href.split("/").filter(Boolean));

/** Whether the build wrote the file `href` names (RootDocument checks before linking it). */
export function paletteFileExists(href: string, root = process.cwd()): boolean {
  return existsSync(fileOf(href, root));
}

/**
 * Next loads its configuration more than once per build: unchanged text is
 * left alone, and new text goes to a temporary name first and is renamed into
 * place, so a reader never sees half of it.
 */
function writeIfChanged(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) && readFileSync(path, "utf8") === text) return;
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, text, "utf8");
  renameSync(temp, path);
}

/**
 * Writes `css` to its file and removes older palette files, so a build ships
 * only the one its pages link. The same CSS always gives the same name.
 */
export function writePaletteFile(css: string, root = process.cwd()): string {
  const href = paletteHref(css);
  const dir = join(root, "public", PALETTE_DIR);
  writeIfChanged(fileOf(href, root), css);
  const keep = href.split("/").at(-1);
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".css") && name !== keep) rmSync(join(dir, name), { force: true });
  }
  return href;
}

/** The palette names for the Theme menu, from the web folder. Git-ignored. */
export const PALETTE_NAMES_FILE = "generated/palette-names.json";

/**
 * Writes the palettes a visitor may pick from (id and name, in order) as
 * JSON. "chosen-palette-names" points at it, and only the Theme menu's lazy
 * code and its build-time check import it, so the names are not in the page.
 */
export function writePaletteNames(options: readonly { id: string; name: string }[], root = process.cwd()) {
  const text = JSON.stringify(options.map(({ id, name }) => ({ id, name })));
  writeIfChanged(join(root, PALETTE_NAMES_FILE), text);
}

// The published palettes as a stylesheet file, so their CSS is not repeated in
// every page's inline data. next.config.ts writes it into public/ before
// anything is compiled, and RootDocument links it. It is a plain file, not
// imported, so Next's CSS minifier leaves the colour values exactly as written.
// Relative imports only: next.config.ts loads this file.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
 * Writes `css` to its file and removes older palette files, so a build ships
 * only the one its pages link. Next loads its configuration more than once per
 * build: the same CSS gives the same name, which is then left alone, and a new
 * file goes to a temporary name first and is renamed into place, so a reader
 * never sees half of it.
 */
export function writePaletteFile(css: string, root = process.cwd()): string {
  const href = paletteHref(css);
  const path = fileOf(href, root);
  const dir = join(root, "public", PALETTE_DIR);
  mkdirSync(dir, { recursive: true });
  if (!existsSync(path) || readFileSync(path, "utf8") !== css) {
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, css, "utf8");
    renameSync(temp, path);
  }
  const keep = href.split("/").at(-1);
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".css") && name !== keep) rmSync(join(dir, name), { force: true });
  }
  return href;
}

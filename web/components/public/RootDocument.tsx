import type { ReactNode } from "react";
import { FONT_PAIR, fontVariables } from "chosen-font-pair";
import { BOOT_SCRIPT } from "@/lib/public/boot-script";
import { lookAttributes, lookFrom } from "@/lib/public/look";
import { paletteFileExists, paletteHref } from "@/lib/public/palette-file";
import { defaultPalette, paletteCss, paletteMode, validPalettes } from "@/lib/public/tokens";
import type { PublicSite } from "@/lib/site";

// The document every public page and the 404 page share. The policy in
// out/_headers lists the hashes of each page's inline scripts (see
// scripts/write-headers.ts). The palette CSS is a file on this site
// (lib/public/palette-file.ts), linked before the boot script: the browser
// paints nothing until it has loaded, and runs the boot script only after it, so
// the colours are in place before the body is parsed. Its precedence puts it
// straight after Next's stylesheets, ahead of the scripts, so it is requested
// with them rather than last. The boot script picks the
// visitor's palette and theme, so it changes attributes React rendered on
// <html>; suppressHydrationWarning covers that element only.
export function RootDocument({ site, children }: { site: PublicSite; children: ReactNode }) {
  const palettes = validPalettes(site.palettes);
  const start = defaultPalette(palettes, site.settings.default_palette_id);
  const look = lookFrom(site.settings);
  // next.config.ts built in the pair the settings named when the build began;
  // if they have changed since, stop rather than ship fonts that do not match.
  if (look.font_pair !== FONT_PAIR) {
    throw new Error(`The settings name the "${look.font_pair}" font pair but the build has "${FONT_PAIR}". Build again.`);
  }
  // The same for the palettes: the file is named by its CSS, so if next.config.ts
  // wrote other CSS there is no file by this name. Unit tests write no file.
  const palettesHref = paletteHref(paletteCss(palettes));
  if (process.env.NODE_ENV !== "test" && !paletteFileExists(palettesHref)) {
    throw new Error("The published palettes have changed since the build began. Build again.");
  }
  return (
    <html
      lang="en-GB"
      className={fontVariables}
      data-palette={start?.id}
      data-palette-mode={paletteMode(site.settings.palette_mode)}
      data-palettes={palettes.map((palette) => palette.id).join(" ")}
      {...lookAttributes(look)}
      suppressHydrationWarning
    >
      <head>
        <link rel="stylesheet" href={palettesHref} precedence="palette" />
        <script dangerouslySetInnerHTML={{ __html: BOOT_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}

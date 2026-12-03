import PALETTE_NAMES from "chosen-palette-names";
import type { PaletteOption } from "@/components/public/DisplayPanel";

export type { PaletteOption };

type Props = {
  /** The palettes a visitor may pick from; empty unless the owner chose "visitor picks". */
  palettes: readonly PaletteOption[];
};

// Prerendered hidden: without JavaScript nothing could apply a choice, and
// the theme follows the device. DisplayEnhancer shows it and builds the
// choices (DisplayPanel) into [data-display-groups], so they are not in the
// page; the names come from "chosen-palette-names", which next.config.ts wrote
// from the same settings. The button, the panel it controls and the live line
// are here from the start, so the button holds its place and nothing points at
// nothing.
export function DisplayMenu({ palettes }: Props) {
  // As with the font pair and the palette file: stop rather than build a page
  // whose menu would offer other palettes. Unit tests write no file.
  if (process.env.NODE_ENV !== "test" && JSON.stringify(palettes) !== JSON.stringify(PALETTE_NAMES)) {
    throw new Error("The published palettes have changed since the build began. Build again.");
  }
  return (
    <div className="display" data-display hidden>
      <button
        type="button"
        className="display__toggle"
        aria-expanded="false"
        aria-controls="display-panel"
        data-display-toggle
      >
        Theme
      </button>
      <div className="display__panel" id="display-panel" hidden>
        <div className="display__groups" data-display-groups />
        <p className="visually-hidden" aria-live="polite" data-display-status />
      </div>
    </div>
  );
}

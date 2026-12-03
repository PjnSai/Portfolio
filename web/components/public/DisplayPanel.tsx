import { THEMES, type Theme } from "@/lib/public/boot-script";

export type PaletteOption = { id: string; name: string };

type Props = {
  /** The palettes a visitor may pick from; empty unless the owner chose "visitor picks". */
  palettes: readonly PaletteOption[];
  /** The theme and palette now on <html>, checked when the menu is built. */
  theme?: string;
  palette?: string;
};

const THEME_LABELS: Record<Theme, string> = {
  system: "Match my device",
  light: "Light",
  dark: "Dark",
};

// The Theme menu's choices. Built in the browser by lib/public/display-menu.ts,
// which is fetched after the page is up, so this markup is not in the page.
export function DisplayPanel({ palettes, theme = "system", palette }: Props) {
  return (
    <>
      <fieldset className="display__group">
        <legend className="label">Light or dark</legend>
        {THEMES.map((value) => (
          <label className="display__option" key={value}>
            <input type="radio" name="theme" value={value} defaultChecked={value === theme} />
            {THEME_LABELS[value]}
          </label>
        ))}
      </fieldset>
      {palettes.length > 1 ? (
        <fieldset className="display__group" data-palette-picker>
          <legend className="label">Colours</legend>
          {palettes.map((option) => (
            <label className="display__option" key={option.id}>
              <input type="radio" name="palette" value={option.id} defaultChecked={option.id === palette} />
              <span className="swatch" data-palette={option.id} aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
              {option.name}
            </label>
          ))}
        </fieldset>
      ) : null}
    </>
  );
}

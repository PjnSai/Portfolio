// The controls for the site look options (api/core/site_options.py). The allowed
// values come from LOOK_CHOICES, the list the public build reads, so the desk
// and the site cannot disagree. The first value of each list is today's look.

import { LOOK_CHOICES, type Look, type LookChoice, lookFrom } from "@/lib/public/look";
import type { Option } from "./content-types";

export type LookChoiceField = {
  name: LookChoice;
  label: string;
  options: readonly Option[];
};

export type LookSwitchName = "show_stat_tiles" | "show_skills_ticker" | "show_side_tabs";

export type LookSwitchField = { name: LookSwitchName; label: string };

const choice = <K extends LookChoice>(
  name: K,
  label: string,
  words: Record<(typeof LOOK_CHOICES)[K][number], string>,
): LookChoiceField => ({
  name,
  label,
  options: LOOK_CHOICES[name].map((value) => [value, words[value as keyof typeof words]] as const),
});

export const LOOK_CHOICE_FIELDS: readonly LookChoiceField[] = [
  choice("font_pair", "Font pair", {
    default: "Default (Bricolage Grotesque and Instrument Sans)",
    "fraunces-geist": "Fraunces and Geist",
    "schibsted-jetbrains": "Schibsted Grotesk and JetBrains Mono",
    "hanken-plex": "Hanken Grotesk and IBM Plex Sans",
  }),
  choice("heading_weight", "Heading weight", {
    default: "Default",
    medium: "Medium",
    light: "Light",
  }),
  choice("text_size", "Text size", { default: "Default", large: "Large" }),
  choice("border_weight", "Border thickness", { default: "Default", fine: "Fine", bold: "Bold" }),
  choice("section_label", "Section labels", {
    numbered: 'Numbered ("01 / ABOUT")',
    plain: 'Name only ("ABOUT")',
    none: "None",
  }),
  choice("hero_text", "Hero text", { default: "Default", compact: "Compact", large: "Large" }),
];

export const LOOK_SWITCH_FIELDS: readonly LookSwitchField[] = [
  { name: "show_stat_tiles", label: "Show the stat tiles in About" },
  { name: "show_skills_ticker", label: "Show the scrolling skills strip" },
  { name: "show_side_tabs", label: "Show the section tabs at the side" },
];

export const LOOK_KEYS: readonly (LookChoice | LookSwitchName)[] = [
  ...LOOK_CHOICE_FIELDS.map((field) => field.name),
  ...LOOK_SWITCH_FIELDS.map((field) => field.name),
];

/** The value that is today's look for a choice: the first one in its list. */
export const todaysChoice = (field: LookChoiceField) => field.options[0][0];

/** What the form shows for a stored draft. This is the rule the public build
    uses (lookFrom): a missing key is today's look, which for a switch is ON.
    toForm cannot be used here because it reads a missing flag as off. */
export function lookValues(draft: Readonly<Record<string, unknown>>): Look {
  return lookFrom(draft);
}

/** Only the nine look keys, ready for PATCH /settings. */
export function lookChanges(values: Look): Record<string, string | boolean> {
  return Object.fromEntries(LOOK_KEYS.map((key) => [key, values[key]]));
}

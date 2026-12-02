// The owner's look options (api/core/site_options.py), read from the published
// settings at build time and written on <html> as data attributes, the same way
// the palette choice is. CSS reads the attributes; nothing is fetched in the
// browser. Every missing or unknown value falls back to the look the site had
// before the options existed, so a site that was never published is unchanged.

export const LOOK_CHOICES = {
  font_pair: ["default", "fraunces-geist", "schibsted-jetbrains", "hanken-plex"],
  heading_weight: ["default", "medium", "light"],
  text_size: ["default", "large"],
  border_weight: ["default", "fine", "bold"],
  section_label: ["numbered", "plain", "none"],
  hero_text: ["default", "compact", "large"],
} as const;

export type LookChoice = keyof typeof LOOK_CHOICES;
export type FontPair = (typeof LOOK_CHOICES.font_pair)[number];
export type SectionLabel = (typeof LOOK_CHOICES.section_label)[number];

export type Look = {
  [K in LookChoice]: (typeof LOOK_CHOICES)[K][number];
} & {
  show_stat_tiles: boolean;
  show_skills_ticker: boolean;
  show_side_tabs: boolean;
};

const choose = <K extends LookChoice>(name: K, value: unknown): Look[K] => {
  const allowed: readonly string[] = LOOK_CHOICES[name];
  return (typeof value === "string" && allowed.includes(value) ? value : allowed[0]) as Look[K];
};

// Only a real false turns a switch off; a missing or odd value keeps it on.
const flag = (value: unknown) => value !== false;

export function lookFrom(settings: Readonly<Record<string, unknown>>): Look {
  return {
    font_pair: choose("font_pair", settings.font_pair),
    heading_weight: choose("heading_weight", settings.heading_weight),
    text_size: choose("text_size", settings.text_size),
    border_weight: choose("border_weight", settings.border_weight),
    section_label: choose("section_label", settings.section_label),
    hero_text: choose("hero_text", settings.hero_text),
    show_stat_tiles: flag(settings.show_stat_tiles),
    show_skills_ticker: flag(settings.show_skills_ticker),
    show_side_tabs: flag(settings.show_side_tabs),
  };
}

/** The six choices as attributes for <html>. The switches are not attributes:
    an element that is off is not built at all. */
export function lookAttributes(look: Look) {
  return {
    "data-font-pair": look.font_pair,
    "data-heading-weight": look.heading_weight,
    "data-text-size": look.text_size,
    "data-border-weight": look.border_weight,
    "data-section-label": look.section_label,
    "data-hero-text": look.hero_text,
  };
}

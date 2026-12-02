import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LookFormView } from "@/components/admin/LookForm";
import {
  fromForm,
  SETTINGS_FIELDS,
  toForm,
} from "@/lib/admin/content-types";
import {
  LOOK_CHOICE_FIELDS,
  LOOK_KEYS,
  LOOK_SWITCH_FIELDS,
  lookChanges,
  lookValues,
  todaysChoice,
} from "@/lib/admin/look-fields";
import { settingsSchema } from "@/lib/admin/schemas";
import { LOOK_CHOICES, lookFrom } from "@/lib/public/look";

const TODAY = lookFrom({});
const noop = () => {};
const PALETTE = "3f2c8a9e-1b7d-4c55-9a0e-6d1f2b3c4d5e";

function view(over: Partial<Parameters<typeof LookFormView>[0]> = {}) {
  return renderToStaticMarkup(
    <LookFormView prefix="t" values={TODAY} errors={{}} onChange={noop} onSubmit={noop} {...over} />,
  );
}

describe("the look field list", () => {
  it("has one control for each of the nine keys and no other", () => {
    expect([...LOOK_KEYS].sort()).toEqual(
      [...Object.keys(LOOK_CHOICES), "show_stat_tiles", "show_skills_ticker", "show_side_tabs"].sort(),
    );
    expect(LOOK_KEYS).toHaveLength(9);
  });

  it("offers exactly the values in LOOK_CHOICES, in the same order", () => {
    for (const field of LOOK_CHOICE_FIELDS) {
      expect(field.options.map(([value]) => value)).toEqual([...LOOK_CHOICES[field.name]]);
    }
  });

  it("gives every control and every choice words", () => {
    for (const field of [...LOOK_CHOICE_FIELDS, ...LOOK_SWITCH_FIELDS]) {
      expect(field.label.trim(), field.name).not.toBe("");
    }
    for (const field of LOOK_CHOICE_FIELDS) {
      for (const [value, label] of field.options) {
        expect(label.trim(), `${field.name}/${value}`).not.toBe("");
      }
    }
  });

  it("words the choices as the owner asked", () => {
    const labels = Object.fromEntries(
      LOOK_CHOICE_FIELDS.map((field) => [field.name, [field.label, field.options.map(([, label]) => label)]]),
    );
    expect(labels).toEqual({
      font_pair: [
        "Font pair",
        [
          "Default (Bricolage Grotesque and Instrument Sans)",
          "Fraunces and Geist",
          "Schibsted Grotesk and JetBrains Mono",
          "Hanken Grotesk and IBM Plex Sans",
        ],
      ],
      heading_weight: ["Heading weight", ["Default", "Medium", "Light"]],
      text_size: ["Text size", ["Default", "Large"]],
      border_weight: ["Border thickness", ["Default", "Fine", "Bold"]],
      section_label: ["Section labels", ['Numbered ("01 / ABOUT")', 'Name only ("ABOUT")', "None"]],
      hero_text: ["Hero text", ["Default", "Compact", "Large"]],
    });
    expect(LOOK_SWITCH_FIELDS.map((field) => [field.name, field.label])).toEqual([
      ["show_stat_tiles", "Show the stat tiles in About"],
      ["show_skills_ticker", "Show the scrolling skills strip"],
      ["show_side_tabs", "Show the section tabs at the side"],
    ]);
  });

  it("marks the first choice of each list as today's look, which is the default", () => {
    for (const field of LOOK_CHOICE_FIELDS) {
      expect(todaysChoice(field)).toBe(LOOK_CHOICES[field.name][0]);
      expect(TODAY[field.name]).toBe(todaysChoice(field));
    }
    for (const field of LOOK_SWITCH_FIELDS) expect(TODAY[field.name]).toBe(true);
  });

  it("is accepted by the strict settings schema", () => {
    const base = {
      title: "A site",
      description: "",
      contact_form: true,
      showcase_layout: "ring",
      layout_switcher: true,
      palette_mode: "fixed",
      default_palette_id: PALETTE,
      enabled_palette_ids: [PALETTE],
    };
    const parsed = settingsSchema.safeParse({ ...base, ...lookChanges(TODAY) });
    expect(parsed.success, parsed.error?.message).toBe(true);
    expect(settingsSchema.safeParse({ ...base, ...lookChanges(TODAY), font_pair: "comic" }).success).toBe(false);
  });
});

describe("a draft with missing keys", () => {
  it("shows every switch ON and every choice at its default when no key is stored", () => {
    expect(lookValues({})).toEqual(TODAY);
    expect(lookValues({ title: "A site", contact_form: false })).toEqual(TODAY);
  });

  it("shows a switch off only for a stored false", () => {
    expect(lookValues({ show_stat_tiles: false })).toEqual({ ...TODAY, show_stat_tiles: false });
    expect(lookValues({ show_skills_ticker: null, show_side_tabs: "no" })).toEqual(TODAY);
  });

  it("keeps stored choices and falls back to the default for an unknown one", () => {
    expect(lookValues({ font_pair: "hanken-plex", text_size: "huge" })).toEqual({
      ...TODAY,
      font_pair: "hanken-plex",
    });
  });

  it("never sends a switch as off unless the owner turned it off", () => {
    const sent = lookChanges(lookValues({}));
    expect(Object.keys(sent).sort()).toEqual([...LOOK_KEYS].sort());
    expect(sent.show_stat_tiles).toBe(true);
    expect(sent.show_skills_ticker).toBe(true);
    expect(sent.show_side_tabs).toBe(true);
  });

  it("renders the missing switches as checked", () => {
    const html = view({ values: lookValues({}) });
    expect(html.match(/type="checkbox"/g)).toHaveLength(3);
    expect(html.match(/type="checkbox"[^>]*checked=""/g)).toHaveLength(3);
  });

  it("renders a stored false as unchecked", () => {
    const html = view({ values: lookValues({ show_side_tabs: false }) });
    expect(html.match(/type="checkbox"[^>]*checked=""/g)).toHaveLength(2);
  });
});

describe("the other settings flags are unchanged", () => {
  const FLAGS = SETTINGS_FIELDS.filter((field) => field.kind === "flag").map((field) => field.name);

  it("still has the two flags it had", () => {
    expect(FLAGS).toEqual(["contact_form", "layout_switcher"]);
  });

  it("still reads a missing flag as off and only a stored true as on", () => {
    const form = toForm(SETTINGS_FIELDS, {});
    for (const name of FLAGS) expect(form[name]).toBe(false);
    const stored = toForm(SETTINGS_FIELDS, { contact_form: true, layout_switcher: "yes" });
    expect(stored.contact_form).toBe(true);
    expect(stored.layout_switcher).toBe(false);
  });

  it("leaves the look keys alone when the general form saves", () => {
    const draft = { show_stat_tiles: false, font_pair: "fraunces-geist" };
    const saved = fromForm(SETTINGS_FIELDS, toForm(SETTINGS_FIELDS, draft), draft);
    expect(saved.show_stat_tiles).toBe(false);
    expect(saved.font_pair).toBe("fraunces-geist");
    expect("show_side_tabs" in saved).toBe(false);
  });
});

describe("the look form markup", () => {
  it("groups each set of choices in a fieldset with a legend", () => {
    const html = view();
    expect(html.match(/<fieldset/g)).toHaveLength(LOOK_CHOICE_FIELDS.length + 1);
    for (const field of LOOK_CHOICE_FIELDS) expect(html).toContain(`<legend class="px-1 font-bold">${field.label}</legend>`);
    expect(html).toContain('<legend class="px-1 font-bold">Parts of the page</legend>');
  });

  it("gives every radio and checkbox a visible label", () => {
    const html = view();
    const inputs = html.match(/<input/g)?.length ?? 0;
    expect(inputs).toBe(LOOK_CHOICE_FIELDS.reduce((n, f) => n + f.options.length, 0) + 3);
    expect(html.match(/<label/g)).toHaveLength(inputs);
    for (const field of LOOK_SWITCH_FIELDS) expect(html).toContain(`<span>${field.label}</span>`);
  });

  it("checks one radio per group", () => {
    const html = view({ values: { ...TODAY, border_weight: "bold" } });
    expect(html.match(/type="radio"[^>]*checked=""/g)).toHaveLength(LOOK_CHOICE_FIELDS.length);
    expect(html).toContain('name="t-border_weight" checked="" value="bold"');
  });

  it("says which choice is today's look in every group", () => {
    const html = view();
    expect(html.match(/Today&#x27;s look<\/span>/g)).toHaveLength(LOOK_CHOICE_FIELDS.length);
    expect(html.match(/Today&#x27;s look: on/g)).toHaveLength(3);
  });

  it("shows an API error next to the control it belongs to", () => {
    const html = view({ errors: { font_pair: ["Not an allowed choice."], show_side_tabs: ["Must be true or false."] } });
    expect(html).toMatch(/<fieldset[^>]*aria-describedby="t-font_pair-error"/);
    expect(html).toMatch(/id="t-font_pair-error"><span class="[^"]*text-danger[^"]*">Not an allowed choice\./);
    expect(html).toMatch(/aria-invalid="true"[^>]*aria-describedby="t-show_side_tabs-error"/);
    expect(html).toContain("Must be true or false.");
    expect(html.match(/aria-describedby=/g)).toHaveLength(2);
  });

  it("has a Save look button", () => {
    expect(view()).toContain(">Save look</button>");
  });
});

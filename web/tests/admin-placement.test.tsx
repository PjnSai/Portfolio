import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import Guide from "@/app/desk/guide/page";
import { ContentForm } from "@/components/admin/ContentForm";
import { fromForm, SECTION_TYPES, sectionFields, toForm } from "@/lib/admin/content-types";
import { SECTION_SCHEMAS } from "@/lib/admin/schemas";

const loaded = vi.hoisted(() => vi.fn());
vi.mock("@/lib/admin/use-loaded", () => ({ useLoaded: loaded }));
vi.mock("@/components/admin/AdminApp", () => ({ useAdmin: () => ({ refreshCache: async () => undefined }) }));

const PLACED = ["about", "experience", "education", "skills", "text", "gallery"];
const field = (type: string) => sectionFields(type).find((entry) => entry.name === "placement");

describe("the Where to show it field", () => {
  it.each(SECTION_TYPES.map(([type]) => type))("%s has it only if the API takes it", (type) => {
    const has = PLACED.includes(type);
    expect(Boolean(field(type))).toBe(has);
    for (const placement of ["home", "page", "page_link"]) {
      expect(SECTION_SCHEMAS[type].safeParse({ title: "T", body: "", placement }).success).toBe(has);
    }
    expect(SECTION_SCHEMAS[type].safeParse({ title: "T", body: "", placement: "menu" }).success).toBe(false);
  });

  it("offers the three choices, with its sentence tied to the control", () => {
    const html = renderToStaticMarkup(
      <ContentForm fields={sectionFields("experience")} data={{ title: "T", body: "" }} schema={SECTION_SCHEMAS.experience}
        submitLabel="Save" onSave={async () => ({ ok: true, fields: {} })} />,
    );
    expect(html).toContain("Where to show it");
    expect(html).toContain('<option value="home" selected="">On the home page</option>');
    expect(html).toContain('<option value="page">On its own page, in the menu only</option>');
    expect(html).toContain('<option value="page_link">On its own page, with a small link on the home page</option>');
    expect(html).toContain('aria-describedby="choice-placement-note"');
    expect(html).toMatch(/id="choice-placement-note"[^>]*>Changes when you publish and build the site\.<\/p>/);
  });

  it("says that a text section's address follows its title, and only there", () => {
    expect(field("text")?.note).toContain("renaming the section changes the address");
    expect(field("experience")?.note).toBe("Changes when you publish and build the site.");
  });

  it("adds nothing to a section that never had it", () => {
    const fields = sectionFields("experience");
    const stored = { title: "T", body: "" };
    expect(fromForm(fields, toForm(fields, stored), stored)).toEqual(stored);
    expect(fromForm(fields, { ...toForm(fields, stored), placement: "page" }, stored)).toEqual({ ...stored, placement: "page" });
  });

  it("sends home when a section comes back from its own page", () => {
    const fields = sectionFields("experience");
    const stored = { title: "T", body: "", placement: "page" };
    expect(fromForm(fields, { ...toForm(fields, stored), placement: "home" }, stored)).toEqual({ ...stored, placement: "home" });
  });
});

it("the section list marks the sections with a page of their own", async () => {
  const row = { type: "text", visible: true, position: 0, published_at: null };
  loaded.mockReturnValue({
    data: [
      { ...row, id: "1", title: "A", placement: "page" },
      { ...row, id: "2", title: "B", placement: "page_link" },
      { ...row, id: "3", title: "C", placement: "home" },
      { ...row, id: "4", title: "D", placement: null },
    ],
    error: null,
    reload: async () => undefined,
  });
  const { default: Sections } = await import("@/app/desk/sections/page");
  const rows = renderToStaticMarkup(<Sections />).split("<li").slice(1);
  expect(rows.map((html) => html.includes("Own page"))).toEqual([true, true, false, false]);
});

it("the guide explains the choice", () => {
  const text = renderToStaticMarkup(<Guide />).replace(/\s+/g, " ");
  expect(text).toContain("Where to show it: on the home page, or on a page of their own");
});

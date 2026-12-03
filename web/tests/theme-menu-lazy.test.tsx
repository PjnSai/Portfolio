import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { DisplayMenu } from "@/components/public/DisplayMenu";
import { DisplayPanel } from "@/components/public/DisplayPanel";
import { paletteOptions } from "@/lib/public/display-menu";

const A = { id: "0c63ed98-cf1f-4c4d-945f-8725c81ab5b4", name: "Ink and signal red" };
const B = { id: "bf7b0ec6-833c-4f4c-be66-03ce086e298a", name: "Forest green and ink" };
const E = { id: "b399fb8f-5de4-462d-98f5-a81bf8046a6f", name: "Original" };

const checked = (html: string, name: string) =>
  [...html.matchAll(/<input [^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => tag.includes(`name="${name}"`) && tag.includes('checked=""'))
    .map((tag) => /value="([^"]*)"/.exec(tag)?.[1]);

describe("the menu shell in the page", () => {
  it("keeps the button, the panel it controls and the live line, with no choices in it", () => {
    const html = renderToStaticMarkup(<DisplayMenu palettes={[A, E]} />);
    expect(html).toContain('aria-controls="display-panel"');
    expect(html).toContain('id="display-panel" hidden=""');
    expect(html).toContain(">Theme</button>");
    expect(html).toContain('aria-live="polite"');
    expect(html).toContain('data-display-groups="true"');
    expect(html).not.toContain("<fieldset");
    expect(html).not.toContain("<input");
    expect(html).not.toContain(A.name);
  });
});

describe("the choices the lazy menu builds", () => {
  it("checks the theme now on the page, and the device setting when there is none", () => {
    expect(checked(renderToStaticMarkup(<DisplayPanel palettes={[]} theme="dark" />), "theme")).toEqual(["dark"]);
    expect(checked(renderToStaticMarkup(<DisplayPanel palettes={[]} />), "theme")).toEqual(["system"]);
  });

  it("checks the palette now on the page and no other", () => {
    const html = renderToStaticMarkup(<DisplayPanel palettes={[A, B, E]} palette={B.id} />);
    expect(checked(html, "palette")).toEqual([B.id]);
  });

  it("names each palette in the label of its radio, in the order given", () => {
    const html = renderToStaticMarkup(<DisplayPanel palettes={[E, A]} />);
    const labels = [...html.matchAll(/<label class="display__option">[\s\S]*?<\/label>/g)]
      .map((match) => match[0])
      .filter((label) => label.includes('name="palette"'))
      .map((label) => label.slice(label.lastIndexOf("</span>") + "</span>".length, label.lastIndexOf("</label>")));
    expect(labels).toEqual([E.name, A.name]);
  });

  it("carries no style attributes (the policy allows none)", () => {
    expect(renderToStaticMarkup(<DisplayPanel palettes={[A, E]} palette={A.id} />)).not.toMatch(/\sstyle=/);
  });
});

describe("paletteOptions", () => {
  it("follows the order of the ids on <html>", () => {
    expect(paletteOptions(`${E.id} ${A.id}`, [A, E])).toEqual([E, A]);
  });

  it("gives no picker if an id has no name or the lists differ in length", () => {
    expect(paletteOptions(`${A.id} ${B.id}`, [A, E])).toEqual([]);
    expect(paletteOptions(`${A.id}`, [A, E])).toEqual([]);
    expect(paletteOptions(`${A.id} ${E.id}`, [A])).toEqual([]);
    expect(paletteOptions(undefined, [A])).toEqual([]);
  });

  it("passes on only the id and the name", () => {
    const extra = { ...A, light: { bg: "#000000" } };
    expect(paletteOptions(A.id, [extra])).toEqual([A]);
  });
});

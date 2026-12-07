import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ProjectCard } from "@/components/public/ProjectCard";
import { Hero, SectionBlock } from "@/components/public/Sections";
import { pageModel } from "@/lib/public/content";
import type { PublicSite } from "@/lib/site";

// The static lists of the public pages use index keys: they are rendered once
// at build time and never changed in the browser. React's development renderer
// reports a list child without a key; none may be reported, and every item,
// including repeated values, must still be written.

const project = (id: string, title: string) => ({
  id,
  data: {
    title,
    summary: "One.",
    body: "",
    status: "live",
    colour: "pink",
    tags: ["Python", "Flask", "Python"],
    links: [
      { kind: "repository", label: "Code", url: "https://example.com/code" },
      { kind: "demo", label: "Demo", url: "https://example.com/code" },
    ],
    fields: [
      { label: "Team", value: "3" },
      { label: "Team", value: "4" },
    ],
    images: [{ media: null, alt: "" }],
  },
});

const SITE: PublicSite = {
  settings: { show_stat_tiles: true },
  palettes: [],
  media: {},
  sections: [
    { type: "hero", title: "Hero", role: "Engineer", body: "Hi.", items: [] },
    { type: "about", title: "About me", body: "About.", items: [] },
    { type: "projects", title: "Selected work", items: [project("p1", "Task board"), project("p2", "Log parser")] },
    {
      type: "experience",
      title: "Work history",
      items: [
        { id: "e1", data: { organisation: "A", role: "R1", start: "2024-01", summary: "S", tags: ["Go", "Go"] } },
        { id: "e2", data: { organisation: "B", role: "R2", start: "2023-01", summary: "S", tags: ["Rust"] } },
      ],
    },
    {
      type: "education",
      title: "Study",
      items: [{ id: "d1", data: { institution: "U", qualification: "BSc", start: "2020-09", summary: "" } }],
    },
    {
      type: "skills",
      title: "Toolkit",
      items: [
        { id: "s1", data: { name: "Languages", skills: ["Python", "TypeScript"] } },
        { id: "s2", data: { name: "Languages", skills: ["SQL"] } },
      ],
    },
    {
      type: "links",
      title: "Links",
      items: [
        { id: "l1", data: { label: "GitHub", url: "https://github.com/example" } },
        { id: "l2", data: { label: "Mirror", url: "https://github.com/example" } },
      ],
    },
    {
      type: "gallery",
      title: "Gallery",
      items: [
        { id: "g1", data: { media: null, alt: "", caption: "One" } },
        { id: "g2", data: { media: null, alt: "", caption: "Two" } },
      ],
    },
    { type: "contact", title: "Contact me", body: "", items: [] },
  ],
} as unknown as PublicSite;

const model = pageModel(SITE);

function render(node: React.ReactElement): { html: string; keyWarnings: string[] } {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const html = renderToStaticMarkup(node);
  const keyWarnings = error.mock.calls.map((call) => String(call[0])).filter((text) => text.includes('"key"'));
  return { html, keyWarnings };
}

afterEach(() => vi.restoreAllMocks());

describe("index keys in the static lists", () => {
  it("the renderer used here does report a list child with no key", () => {
    // The missing key is the point of this check.
    // eslint-disable-next-line react/jsx-key
    expect(render(<ul>{["a", "b"].map((item) => <li>{item}</li>)}</ul>).keyWarnings).toHaveLength(1);
  });

  it("the home page sections and the hero: no key warning", () => {
    const { html, keyWarnings } = render(
      <>
        <Hero site={SITE} model={model} />
        {model.sections.map((entry) => (
          <SectionBlock key={entry.anchor} entry={entry} site={SITE} model={model} />
        ))}
      </>,
    );
    expect(keyWarnings).toEqual([]);
    expect(html).toContain('class="timeline"');
    expect(html).toContain('class="skill-groups"');
    expect(html).toContain('class="link-list"');
    expect(html).toContain('class="gallery"');
    expect(html).toContain('class="tiles"');
  });

  it("a project card with its detail: no key warning, and repeated values all written", () => {
    const { html, keyWarnings } = render(<ProjectCard project={model.projects[0]} site={SITE} detail />);
    expect(keyWarnings).toEqual([]);
    expect(html.match(/<li class="tag">Python<\/li>/g)).toHaveLength(2);
    expect(html.match(/<dt>Team<\/dt>/g)).toHaveLength(2);
    expect(html.match(/href="https:\/\/example\.com\/code"/g)).toHaveLength(2);
  });

  it("repeated tags in a timeline entry and repeated skill group names are all written", () => {
    const { html } = render(
      <>
        {model.sections.map((entry) => (
          <SectionBlock key={entry.anchor} entry={entry} site={SITE} model={model} />
        ))}
      </>,
    );
    expect(html.match(/<li class="tag">Go<\/li>/g)).toHaveLength(2);
    expect(html.match(/<h3>Languages<\/h3>/g)).toHaveLength(2);
    expect(html.match(/<figcaption>/g)).toHaveLength(2);
  });
});

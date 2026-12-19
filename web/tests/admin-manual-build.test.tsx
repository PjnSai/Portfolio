import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type DeployStatus, DeployState } from "@/components/admin/AdminApp";
import { AutoBuildSwitch } from "@/components/admin/AutoBuildCard";
import { buildsLeftLine } from "@/lib/admin/build-cap";

const status = (over: Partial<DeployStatus>): DeployStatus => ({
  called_at: "2026-12-10T09:00:00.000Z",
  result: "ok",
  pending: false,
  retry_after: 0,
  builds_left_today: 5,
  builds_left_month: 300,
  auto_build: true,
  ...over,
});
const words = (over: Partial<DeployStatus>) =>
  renderToStaticMarkup(<DeployState deploy={status(over)} onDeploy={async () => undefined} />)
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("the build banner with automatic builds off", () => {
  it("says changes are waiting, with the builds left and the button", () => {
    const text = words({ auto_build: false, pending: true });

    expect(text).toContain("Changes waiting to go live.");
    expect(text).toContain("Builds left: 5 today, 300 this month.");
    expect(text).toContain("Build the site now");
    expect(text).not.toContain("A later change waits for the next build");
  });

  it("shows no waiting notice and no button when nothing waits", () => {
    const text = words({ auto_build: false });

    expect(text).not.toContain("Changes waiting to go live");
    expect(text).not.toContain("Build the site now");
  });

  it("still shows the limit when none is left", () => {
    const text = words({ auto_build: false, pending: true, builds_left_today: 0, builds_left_month: 12 });

    expect(text).toContain("Changes waiting to go live.");
    expect(text).toContain("Build limit for today reached. 12 left this month.");
  });
});

describe("the build banner with automatic builds on", () => {
  it("keeps the words it always had", () => {
    const text = words({ pending: true });

    expect(text).toContain("A later change waits for the next build.");
    expect(text).not.toContain("Changes waiting to go live");
    expect(text).not.toContain("Builds left:");
  });

  it("treats a missing setting as automatic", () => {
    expect(words({ auto_build: undefined, pending: true })).toContain(
      "A later change waits for the next build.",
    );
  });
});

describe("the builds left line", () => {
  it("names both figures, or nothing without them", () => {
    expect(buildsLeftLine({ builds_left_today: 1, builds_left_month: 2 })).toBe(
      "Builds left: 1 today, 2 this month.",
    );
    expect(buildsLeftLine({})).toBe("");
  });
});

describe("the automatic builds switch", () => {
  const html = (on: boolean) =>
    renderToStaticMarkup(<AutoBuildSwitch on={on} onChange={async () => undefined} />);

  it("is a labelled checkbox with one plain sentence under it", () => {
    const out = html(true);

    expect(out).toContain("Build the site automatically after publishing");
    expect(out).toContain("When off, published changes wait until you press");
    expect(out).toContain("Build the site now");
    expect(out).toContain('type="checkbox"');
    expect(out).toContain('aria-describedby="auto-build-hint"');
  });

  it("is checked when on and unchecked when off", () => {
    expect(html(true)).toContain('checked=""');
    expect(html(false)).not.toContain('checked=""');
  });
});

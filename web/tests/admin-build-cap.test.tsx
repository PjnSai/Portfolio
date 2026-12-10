import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type DeployStatus, DeployState } from "@/components/admin/AdminApp";
import { kindWords } from "@/lib/admin/alerts";
import { buildCapNotice, publishedText } from "@/lib/admin/build-cap";

describe("the build limit notice", () => {
  it("says nothing while a build is left today", () => {
    expect(buildCapNotice({ builds_left_today: 3, builds_left_month: 300 })).toBeNull();
    expect(buildCapNotice({ builds_left_today: 1, builds_left_month: 1 })).toBeNull();
  });

  it("says how many are left this month when today's are used", () => {
    expect(buildCapNotice({ builds_left_today: 0, builds_left_month: 385 })).toBe(
      "Build limit for today reached. 385 left this month.",
    );
  });

  it("says the month is used up, and when it resets", () => {
    expect(buildCapNotice({ builds_left_today: 0, builds_left_month: 0 })).toBe(
      "Build limit for this month reached. It resets on the 1st (UTC).",
    );
  });

  it("says nothing when the API sends no figures", () => {
    expect(buildCapNotice({})).toBeNull();
    expect(buildCapNotice({ builds_left_today: 0 })).toBeNull();
  });
});

describe("the build line on every /desk page", () => {
  const status = (over: Partial<DeployStatus>): DeployStatus => ({
    called_at: "2026-12-10T09:00:00.000Z",
    result: "ok",
    pending: false,
    retry_after: 0,
    builds_left_today: 5,
    builds_left_month: 300,
    ...over,
  });
  const words = (over: Partial<DeployStatus>) =>
    renderToStaticMarkup(<DeployState deploy={status(over)} onDeploy={async () => undefined} />)
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ");

  it("shows no limit while builds are left", () => {
    expect(words({})).not.toContain("Build limit");
  });

  it("shows the limit, keeps the button and says a build is waiting", () => {
    const html = words({ result: "capped", pending: true, builds_left_today: 0, builds_left_month: 385 });

    expect(html).toContain("Build limit for today reached. 385 left this month.");
    expect(html).toContain("A later change waits for the next build.");
    expect(html).toContain("Build the site now");
  });

  it("shows the month's limit when the month is used up", () => {
    const html = words({ builds_left_today: 0, builds_left_month: 0 });

    expect(html).toContain("Build limit for this month reached. It resets on the 1st (UTC).");
  });
});

describe("what a publish says", () => {
  it("keeps the words it always had", () => {
    expect(publishedText("Published.", { cache_purged: true })).toBe("Published.");
    expect(publishedText("Settings published.", { cache_purged: false })).toBe(
      "Settings published. The cache could not be cleared yet: see the notice above.",
    );
  });

  it("blames the build limit, not the cache, when no build was left", () => {
    const text = publishedText("Published.", { cache_purged: false, build_capped: true });

    expect(text).toContain("build limit");
    expect(text).not.toContain("cache");
  });
});

describe("the many-emails alert", () => {
  it("has plain words", () => {
    expect(kindWords("many_emails")).toBe("Many emails sent today");
  });
});

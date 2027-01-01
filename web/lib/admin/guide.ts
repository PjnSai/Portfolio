// The figures the admin guide quotes. Card sizes come from CARD_PLAN and text
// lengths from the editor's field definitions. The counts and the build limits
// cannot be read from schemas.ts or the build scripts here (the first holds
// them inside zod rules, the second imports Node modules), so
// tests/admin-guide.test.ts checks each one against its source.
// The guide never says how many projects the home page shows.

import { CARD_PLAN } from "./card-size";
import { ITEM_FIELDS, SECTION_FIELDS } from "./content-types";
import { SCRIPT_HASH_CHARS } from "./build-report";
import type { TabPath } from "./nav";

export { CARD_PLAN };

function max(fields: Record<string, { name: string; max?: number }[]>, type: string, name: string): number {
  const found = fields[type]?.find((field) => field.name === name)?.max;
  if (!found) throw new Error(`No limit for ${type}.${name}`);
  return found;
}

export const TEXT_LIMITS = {
  projectTitle: max(ITEM_FIELDS, "projects", "title"),
  projectSummary: max(ITEM_FIELDS, "projects", "summary"),
  projectCaseStudy: max(ITEM_FIELDS, "projects", "body"),
  projectCategory: max(ITEM_FIELDS, "projects", "category"),
  altText: max(ITEM_FIELDS, "gallery", "alt"),
  caption: max(ITEM_FIELDS, "gallery", "caption"),
  sectionTitle: max(SECTION_FIELDS, "about", "title"),
  aboutText: max(SECTION_FIELDS, "about", "body"),
} as const;

/** What one project allows, as the API checks it. */
export const COUNT_LIMITS = { tags: 30, links: 10, extraFields: 20, images: 8 } as const;

/** The build limits (lib/js-budget.ts, lib/build-report.ts, lib/pages-headers.ts). */
export const BUILD_LIMITS = {
  homeJsKb: 150,
  allowedMaxKb: 200,
  headerLine: 2000,
  inlineScriptChars: SCRIPT_HASH_CHARS,
} as const;

export const ALLOWED_VARIABLE = "HOME_JS_ALLOWED_KB";

/** What each tab is for, by path. A tab without a line here fails the type check. */
export const TAB_HELP: Record<TabPath, string> = {
  sections:
    "Your content. Open a section to edit its text and items. Order, showing and hiding apply at once; changes inside a section stay a draft until you press Publish on that section.",
  messages: "Messages sent through the contact form. Read them, keep a sender as a contact, or block one.",
  contacts: "Senders you chose to keep a record of. They stay until you delete them.",
  blocklist: "Senders whose messages are not stored.",
  cv: "The CV visitors can preview on the site, and the one they get when they ask for a copy.",
  abuse: "Counts of refused and suspicious requests, by day and kind. Counts only, no personal details.",
  alerts: "Security alerts. Mark each as seen once you have looked at it.",
  access: "Everything that can reach this site, what each can and cannot do, and when it was last used.",
  media: "Your uploaded photos and project images. An image appears on the site only once a section that uses it is published.",
  settings:
    "Site title and description, the look, palettes, search text, contact form limits, and Site limits, which shows how the last build compares with its limits.",
  trash: "Deleted items, which can be restored for 30 days.",
  pending: "Vital actions that wait 24 hours before they run. Cancel anything you did not ask for.",
  audit: "A record of what was changed and when.",
  security: "Sign out, sign out everywhere, and your passkeys.",
  guide: "This page.",
};

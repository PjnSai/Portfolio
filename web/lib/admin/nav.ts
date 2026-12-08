// The tabs in the admin menu, in order. The guide page lists each of them.

export const NAV = [
  ["sections", "Sections"],
  ["messages", "Messages"],
  ["contacts", "Contacts"],
  ["blocklist", "Blocklist"],
  ["cv", "CV"],
  ["abuse", "Abuse"],
  ["alerts", "Alerts"],
  ["access", "Access"],
  ["media", "Media"],
  ["settings", "Settings"],
  ["trash", "Trash"],
  ["pending", "Pending actions"],
  ["audit", "Audit log"],
  ["security", "Security"],
  ["guide", "Guide"],
] as const;

export type TabPath = (typeof NAV)[number][0];

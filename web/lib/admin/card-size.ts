// The size of project card the home page limits are planned for, with the
// home page's cards (HOME_PROJECTS; DECISIONS, build limits). The API's field limits are larger and stay
// as they are; a bigger card can still be saved, the editor only says so.

import type { ItemData } from "@/lib/admin/content-types";

export const CARD_PLAN = { summary: 200, tags: 5, links: 2 } as const;

const many = (value: unknown) => (Array.isArray(value) ? value.length : 0);

/** What makes this card bigger than planned, in plain words; empty if nothing. */
export function cardSizeNotes(data: ItemData): string[] {
  const notes: string[] = [];
  const summary = typeof data.summary === "string" ? data.summary.trim().length : 0;
  if (summary > CARD_PLAN.summary) {
    notes.push(`The short description is ${summary} characters; about ${CARD_PLAN.summary} or fewer is planned for.`);
  }
  const tags = many(data.tags);
  if (tags > CARD_PLAN.tags) notes.push(`It has ${tags} tags; ${CARD_PLAN.tags} or fewer is planned for.`);
  const links = many(data.links);
  if (links > CARD_PLAN.links) notes.push(`It has ${links} links; ${CARD_PLAN.links} or fewer is planned for.`);
  return notes;
}

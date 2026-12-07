import { safeHref } from "@/lib/markdown";
import type { Link } from "@/lib/public/content";

/** How many of the owner's links the hero and the footer show. The contact area shows them all. */
export const PROFILE_MAX = 4;

/** The owner's links as entered in /desk, in their order: https only, at most `max`. */
export function profileLinks(links: readonly Link[], max: number = PROFILE_MAX): Link[] {
  return links.filter((link) => safeHref(link.url)?.startsWith("https:")).slice(0, max);
}

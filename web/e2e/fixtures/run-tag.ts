import { randomBytes } from "node:crypto";

/**
 * A tag that marks one test module's data in the shared test database, so a
 * search for it finds that module's rows only. Modules of the admin suite load
 * within a millisecond of each other, so a tag taken from the clock can repeat.
 * The prefix keeps one tag from ever containing another (fixed length, letters
 * that differ); the random part keeps runs apart.
 */
export function runTag(prefix: string): string {
  if (!/^[a-z]+$/.test(prefix)) throw new Error("runTag prefix must be lower-case letters");
  return `${prefix}${randomBytes(6).toString("hex")}`;
}

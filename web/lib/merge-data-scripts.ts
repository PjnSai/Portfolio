// Next.js writes an exported page's data as inline scripts, one
// self.__next_f.push(...) call each, side by side at the end of <body>. Every
// inline script is one more hash on the page's line in out/_headers, which
// Pages caps at 2000 characters, so the build joins each run of them into one
// script, in the same order. Every other script is left as it was.
// A page whose scripts are not in the expected shape, or whose joined scripts
// do not make the same calls, fails the build rather than ship a broken page.
// Relative imports only: the build scripts load this file with Node directly.

import vm from "node:vm";

// The end tag may carry whitespace or stray attributes (</script >), as the HTML spec allows.
const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script\b[^>]*>/gi;
const PUSH = "self.__next_f.push(";
/** The script that starts the page data; it stays on its own. */
export const DATA_INIT = "(self.__next_f=self.__next_f||[]).push([0])";

export class PageDataError extends Error {
  constructor(page: string, problem: string) {
    super(
      `${page}: ${problem}. Next.js may have changed how it writes page data; ` +
        "lib/merge-data-scripts.ts must be checked before the site can build.",
    );
    this.name = "PageDataError";
  }
}

type Tag = { start: number; end: number; attrs: string; body: string };

function tagsOf(html: string): Tag[] {
  return [...html.matchAll(SCRIPT)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    attrs: match[1],
    body: match[2],
  }));
}

/** Each self.__next_f.push call the code makes, as JSON, in order; null if it cannot run alone. */
function callsOf(code: string): string[] | null {
  const calls: string[] = [];
  const push = (...args: unknown[]) => {
    calls.push(JSON.stringify(args));
  };
  try {
    vm.runInContext(code, vm.createContext({ self: { __next_f: { push } } }), { timeout: 1000 });
  } catch {
    return null;
  }
  return calls;
}

const isPush = (tag: Tag) => tag.body.startsWith(PUSH);
/** Everything outside the given script tags, joined; sliced around the tags, not stripped by pattern. */
function outsideScripts(html: string, list: Tag[]): string {
  let out = "";
  let from = 0;
  for (const tag of list) {
    out += html.slice(from, tag.start);
    from = tag.end;
  }
  return out + html.slice(from);
}

export type Merged = { html: string; pushes: number; runs: number };

/**
 * Joins each run of adjacent page-data scripts into one. `join` is how the
 * bodies of a run become one body; tests pass a wrong one to see the check fail.
 */
export function mergeDataScripts(
  html: string,
  page = "page",
  join: (bodies: string[]) => string = (bodies) => bodies.join(";"),
): Merged {
  const tags = tagsOf(html);
  const pushes = tags.filter(isPush);
  if (pushes.length === 0) {
    if (tags.some((tag) => tag.body.includes("__next_f"))) {
      throw new PageDataError(page, "page data without any self.__next_f.push script");
    }
    return { html, pushes: 0, runs: 0 };
  }

  const calls: string[] = [];
  tags.forEach((tag, index) => {
    if (isPush(tag)) {
      const made = callsOf(tag.body);
      const one = made?.length === 1 ? (JSON.parse(made[0]) as unknown[]) : null;
      const shaped =
        tag.attrs === "" &&
        tag.body.endsWith(")") &&
        one?.length === 1 &&
        Array.isArray(one[0]) &&
        typeof one[0][0] === "number";
      if (!shaped) throw new PageDataError(page, `script ${index} is not one self.__next_f.push call`);
      calls.push(made![0]);
    } else if (tag.body.includes("__next_f") && tag.body !== DATA_INIT) {
      throw new PageDataError(page, `script ${index} uses the page data in an unexpected way`);
    }
  });
  const init = tags.findIndex((tag) => tag.body === DATA_INIT);
  if (init < 0 || tags.findIndex(isPush) < init || tags.filter((tag) => tag.body === DATA_INIT).length > 1) {
    throw new PageDataError(page, "the page data does not start with one init script");
  }

  // A run: push scripts with nothing at all between one and the next.
  const runs: Tag[][] = [];
  for (const tag of pushes) {
    const run = runs.at(-1);
    if (run && run.at(-1)!.end === tag.start) run.push(tag);
    else runs.push([tag]);
  }

  let out = "";
  let from = 0;
  for (const run of runs) {
    const body = join(run.map((tag) => tag.body));
    if (/<\/script|<!--|<script/i.test(body)) {
      throw new PageDataError(page, "a joined script would hold a script tag or comment");
    }
    out += `${html.slice(from, run[0].start)}<script>${body}</script>`;
    from = run.at(-1)!.end;
  }
  out += html.slice(from);

  // The check: the same calls in the same order, one script per run, every
  // other script and all the markup exactly as before.
  const after = tagsOf(out);
  const afterPushes = after.filter(isPush);
  const afterCalls = afterPushes.flatMap((tag) => callsOf(tag.body) ?? ["(did not run)"]);
  const others = (list: Tag[]) => JSON.stringify(list.filter((tag) => !isPush(tag)).map((t) => [t.attrs, t.body]));
  const same =
    afterPushes.length === runs.length &&
    afterPushes.every((tag) => tag.attrs === "") &&
    JSON.stringify(afterCalls) === JSON.stringify(calls) &&
    others(after) === others(tags) &&
    outsideScripts(out, after) === outsideScripts(html, tags);
  if (!same) throw new PageDataError(page, "the joined page data does not match the original");
  return { html: out, pushes: pushes.length, runs: runs.length };
}

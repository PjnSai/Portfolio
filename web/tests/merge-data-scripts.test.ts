import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { DATA_INIT, mergeDataScripts, PageDataError } from "@/lib/merge-data-scripts";

// Next.js escapes "<" in page data, so a closing script tag can never end the script early.
const push = (text: string) => `self.__next_f.push(${JSON.stringify([1, text]).replace(/</g, "\\u003c")})`;
const tag = (body: string, attrs = "") => `<script${attrs}>${body}</script>`;

const BOOT = tag("(function(){document.documentElement.dataset.theme='light'})()");
const LD = tag('{"@context":"https://schema.org","@type":"Person","name":"A"}', ' type="application/ld+json"');
const BOOTSTRAP = tag('(globalThis["TURBOPACK"]||(globalThis["TURBOPACK"]=[])).push(["x",{}])', ' id="_R_"');
const EXTERNAL = '<script src="/_next/static/chunks/a.js" async=""></script>';

const page = (data: string) =>
  `<!DOCTYPE html><html><head>${BOOT}</head><body><main>${LD}<p>Hi</p></main>${BOOTSTRAP}${EXTERNAL}${tag(DATA_INIT)}${data}</body></html>`;
const pushes = (...texts: string[]) => texts.map((text) => tag(push(text))).join("");

/** The text of every data push the page makes, in order, run as a browser would. */
function texts(html: string): string[] {
  const found: string[] = [];
  const context = vm.createContext({ self: { __next_f: { push: (call: [number, string]) => found.push(call[1]) } } });
  for (const match of html.matchAll(/<script>(self\.__next_f\.push\([\s\S]*?)<\/script>/g)) {
    vm.runInContext(match[1], context);
  }
  return found;
}
const dataScripts = (html: string) => html.match(/<script>self\.__next_f\.push\(/g)?.length ?? 0;

describe("joining a page's data scripts", () => {
  it("joins a run into one script and keeps the order", () => {
    const html = page(pushes("1:a\n", "2:b\n", "3:c\n"));
    const merged = mergeDataScripts(html);
    expect(dataScripts(merged.html)).toBe(1);
    expect(texts(merged.html)).toEqual(["1:a\n", "2:b\n", "3:c\n"]);
    expect(merged).toMatchObject({ pushes: 3, runs: 1 });
  });

  it("leaves every other script and all the markup exactly as it was", () => {
    const html = page(pushes("1:a\n", "2:b\n"));
    const merged = mergeDataScripts(html).html;
    for (const kept of [BOOT, LD, BOOTSTRAP, EXTERNAL, tag(DATA_INIT), "<main>", "<p>Hi</p>"]) {
      expect(merged).toContain(kept);
    }
    const strip = (text: string) => text.split(/<script\b[^>]*>[\s\S]*?<\/script\b[^>]*>/i).join("");
    expect(strip(merged)).toBe(strip(html));
    expect(merged.indexOf(tag(DATA_INIT))).toBe(html.indexOf(tag(DATA_INIT)));
  });

  it("keeps a closing script tag, quotes, backslashes and non-ASCII text intact", () => {
    const hard = ['</script><script>alert(1)</script>', 'say "hi" and \'bye\'', "C:\\path\\n\\\\", "Zürich, 日本語, \u2028 end"];
    const html = page(pushes(...hard));
    const merged = mergeDataScripts(html).html;
    expect(texts(merged)).toEqual(hard);
    expect(merged.match(/<\/script>/g)).toHaveLength(html.match(/<\/script>/g)!.length - (hard.length - 1));
  });

  it("joins each run on its own when markup sits between two runs", () => {
    const html = page(`${pushes("1:a\n", "2:b\n")}<div>x</div>${pushes("3:c\n", "4:d\n", "5:e\n")}`);
    const merged = mergeDataScripts(html);
    expect(dataScripts(merged.html)).toBe(2);
    expect(merged.html).toContain("<div>x</div>");
    expect(texts(merged.html)).toEqual(["1:a\n", "2:b\n", "3:c\n", "4:d\n", "5:e\n"]);
    expect(merged).toMatchObject({ pushes: 5, runs: 2 });
  });

  it("leaves a page with one data script as it is", () => {
    const html = page(pushes("1:a\n"));
    expect(mergeDataScripts(html).html).toBe(html);
  });

  it("leaves a page with no data scripts unchanged", () => {
    const html = `<!DOCTYPE html><html><head>${BOOT}</head><body>${LD}<p>Hi</p>${EXTERNAL}</body></html>`;
    expect(mergeDataScripts(html)).toEqual({ html, pushes: 0, runs: 0 });
  });
});

describe("a page that is not in the expected shape fails the build", () => {
  it.each([
    ["a data script with an attribute", page(pushes("1:a\n") + tag(push("2:b\n"), ' nonce="x"'))],
    ["two calls in one script", page(tag(`${push("1:a\n")};${push("2:b\n")}`))],
    ["a call with something after it", page(tag(`${push("1:a\n")};window.x=1;self.__next_f.push([1,"b"])`))],
    ["a script that does not run", page(tag('self.__next_f.push([1,"a"'))],
    ["a first value that is not a number", page(tag('self.__next_f.push(["1","a"])'))],
    ["data scripts with no init script", page(pushes("1:a\n")).replace(tag(DATA_INIT), "")],
    ["the init script after the data", page(pushes("1:a\n")).replace(tag(DATA_INIT), "").replace("</body>", `${tag(DATA_INIT)}</body>`)],
    ["an init script Next.js writes another way", page(pushes("1:a\n")).replace(DATA_INIT, "self.__next_f=[];self.__next_f.push([0])")],
    ["the page data read by another script", page(pushes("1:a\n") + tag("console.log(self.__next_f.length)"))],
    ["page data with no push script", `<html><body>${tag(DATA_INIT)}</body></html>`],
  ])("%s", (_, html) => {
    expect(() => mergeDataScripts(html, "index.html")).toThrow(PageDataError);
    expect(() => mergeDataScripts(html, "index.html")).toThrow("index.html: ");
  });

  it.each([
    ["one call dropped", (bodies: string[]) => bodies.slice(1).join(";")],
    ["the order changed", (bodies: string[]) => [...bodies].reverse().join(";")],
    ["a call added", (bodies: string[]) => [...bodies, bodies[0]].join(";")],
    ["a body that does not run", (bodies: string[]) => bodies.join(",;")],
  ])("a failed check (%s) throws and says why", (_, join) => {
    const html = page(pushes("1:a\n", "2:b\n", "3:c\n"));
    expect(() => mergeDataScripts(html, "index.html", join)).toThrow(
      "index.html: the joined page data does not match the original. Next.js may have changed how it writes page data",
    );
  });

  it("refuses to write a joined script that would hold a script tag", () => {
    const html = page(pushes("1:a\n", "2:b\n"));
    expect(() => mergeDataScripts(html, "index.html", (bodies) => bodies.join(";<!--"))).toThrow(PageDataError);
  });
});

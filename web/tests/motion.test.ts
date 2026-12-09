import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RELEASE_LIMIT_MS, setupSectionMotion } from "@/lib/public/motion";

// The section reveal's handling of a pointer press, with a stand-in page: one
// section below the fold, its transitions as stand-in Animation objects.

class FakeElement {
  dataset: Record<string, string> = {};
  animations: FakeAnimation[] = [];
  getBoundingClientRect() {
    return { top: 5000 };
  }
  contains() {
    return false;
  }
  getAnimations() {
    return this.animations;
  }
  closest(selector: string) {
    if (selector === '[data-reveal="in"]') return this.dataset.reveal === "in" ? this : null;
    if (selector === "[data-reveal]") return this.dataset.reveal ? this : null;
    return null;
  }
}

class FakeAnimation {
  constructor(public playState: string) {}
  pause() {
    this.playState = "paused";
  }
  play() {
    this.playState = "running";
  }
}

class FakeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

type Listener = (event: unknown) => void;

function page() {
  const section = new FakeElement();
  const outside = new FakeElement();
  const listeners = { doc: new Map<string, Listener[]>(), win: new Map<string, Listener[]>() };
  const on = (where: Map<string, Listener[]>) => (type: string, listener: Listener) => {
    where.set(type, [...(where.get(type) ?? []), listener]);
  };
  const off = (where: Map<string, Listener[]>) => (type: string, listener: Listener) => {
    where.set(type, (where.get(type) ?? []).filter((one) => one !== listener));
  };
  const win = {
    innerHeight: 900,
    location: { hash: "" },
    IntersectionObserver: FakeObserver,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    setTimeout: (callback: () => void, ms?: number) => setTimeout(callback, ms),
    clearTimeout: (id: number) => clearTimeout(id),
    addEventListener: on(listeners.win),
    removeEventListener: off(listeners.win),
  };
  const doc = {
    defaultView: win,
    querySelectorAll: () => [section],
    getElementById: () => null,
    addEventListener: on(listeners.doc),
    removeEventListener: off(listeners.doc),
  };
  const fire = (where: "doc" | "win", type: string, event: unknown = {}) => {
    for (const listener of listeners[where].get(type) ?? []) listener(event);
  };
  const cleanup = setupSectionMotion(doc as unknown as Document);
  return { section, outside, fire, cleanup, listeners };
}

/** The section is revealing: both of its transitions are running. */
function revealing(section: FakeElement) {
  section.dataset.reveal = "in";
  section.animations = [new FakeAnimation("running"), new FakeAnimation("running")];
  return section.animations;
}

/** Runs the next timer: what the code leaves for after the click. */
const nextTask = () => vi.advanceTimersToNextTimer();

const states = (animations: FakeAnimation[]) => animations.map((animation) => animation.playState);

describe("a press while a section reveals", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("HTMLElement", FakeElement);
    vi.stubGlobal("IntersectionObserver", FakeObserver);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("pauses the section's running transitions until the click is over", () => {
    const { section, fire } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: section });
    expect(states(animations)).toEqual(["paused", "paused"]);
    fire("doc", "pointerup", { target: section });
    // Still paused while the click is dispatched; they play on the next task.
    expect(states(animations)).toEqual(["paused", "paused"]);
    nextTask();
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it("plays them again after a cancelled press", () => {
    const { section, fire } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: section });
    fire("doc", "pointercancel", {});
    nextTask();
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it("leaves a finished transition alone", () => {
    const { section, fire } = page();
    section.dataset.reveal = "in";
    section.animations = [new FakeAnimation("finished")];
    fire("doc", "pointerdown", { target: section });
    expect(states(section.animations)).toEqual(["finished"]);
  });

  it("pauses nothing for a press outside a revealing section", () => {
    const { section, outside, fire } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: outside });
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it(`plays them again after ${RELEASE_LIMIT_MS} ms when the release never arrives`, () => {
    const { section, fire } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: section });
    vi.advanceTimersByTime(RELEASE_LIMIT_MS - 1);
    expect(states(animations)).toEqual(["paused", "paused"]);
    vi.advanceTimersByTime(1);
    nextTask();
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it("starts the reveal of a section held back by the press when the release never arrives", () => {
    const { section, fire } = page();
    expect(section.dataset.reveal).toBe("pending");
    fire("doc", "pointerdown", { target: section });
    fire("doc", "focusin", { target: section });
    expect(section.dataset.reveal).toBe("pending");
    vi.advanceTimersByTime(RELEASE_LIMIT_MS);
    nextTask();
    expect(section.dataset.reveal).toBe("in");
  });

  it("plays them again when the page is hidden or shown", () => {
    const { section, fire } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: section });
    fire("doc", "visibilitychange");
    nextTask();
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it("plays them again when the window loses focus", () => {
    const { section, fire } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: section });
    fire("win", "blur");
    nextTask();
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it("does not pause again after the safety limit has played them", () => {
    const { section, fire } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: section });
    vi.advanceTimersByTime(RELEASE_LIMIT_MS);
    nextTask();
    // The late release finds nothing left to play and leaves them running.
    fire("doc", "pointerup", { target: section });
    nextTask();
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it("plays them again and stops listening when the page's motion is undone", () => {
    const { section, fire, cleanup, listeners } = page();
    const animations = revealing(section);
    fire("doc", "pointerdown", { target: section });
    cleanup();
    expect(states(animations)).toEqual(["running", "running"]);
    for (const type of ["pointerdown", "pointerup", "visibilitychange"]) expect(listeners.doc.get(type)).toEqual([]);
    expect(listeners.win.get("blur")).toEqual([]);
    vi.advanceTimersByTime(RELEASE_LIMIT_MS * 2);
    expect(states(animations)).toEqual(["running", "running"]);
  });

  it("holds back a reveal the observer starts during a press until the click is over", () => {
    let reveal: (entries: { isIntersecting: boolean; target: unknown }[]) => void = () => {};
    class WatchingObserver extends FakeObserver {
      constructor(callback: typeof reveal) {
        super();
        reveal = callback;
      }
    }
    vi.stubGlobal("IntersectionObserver", WatchingObserver);
    const { section, fire } = page();
    fire("doc", "pointerdown", { target: section });
    reveal([{ isIntersecting: true, target: section }]);
    expect(section.dataset.reveal).toBe("pending");
    fire("doc", "pointerup", { target: section });
    expect(section.dataset.reveal).toBe("pending");
    nextTask();
    expect(section.dataset.reveal).toBe("in");
  });
});

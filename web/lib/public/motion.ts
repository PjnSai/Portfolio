// Section enter transitions on the home page. Only sections below the fold
// when the script starts are marked pending; the stylesheet hides a pending
// section only under prefers-reduced-motion: no-preference, so without this
// script, or with reduced motion, nothing is ever hidden. A section that takes
// focus from the keyboard or is the target of a jump is shown at once, with no
// transition, so focus never lands in a hidden or half-drawn section. Focus
// from a pointer press does not move the section: the press would land on one
// element and the release on another, and the click would be lost. That
// section finishes its normal reveal after the pointer is released. A press on
// a section whose reveal is running pauses it until the release, and a reveal
// the observer would start during a press waits for the release, for the same
// reason.

/** The longest a press can keep a section paused or held back. */
export const RELEASE_LIMIT_MS = 1500;

export function setupSectionMotion(doc: Document = document): () => void {
  const win = doc.defaultView;
  if (!win || !("IntersectionObserver" in win)) return () => {};
  const reduce = win.matchMedia("(prefers-reduced-motion: reduce)");
  if (reduce.matches) return () => {};

  const hashTarget = () => {
    const id = decodeURIComponent(win.location.hash.slice(1));
    return id ? doc.getElementById(id) : null;
  };
  const target = hashTarget();
  const pending = Array.from(doc.querySelectorAll<HTMLElement>("[data-section]")).filter(
    (section) => section.getBoundingClientRect().top > win.innerHeight && !section.contains(target),
  );
  if (pending.length === 0) return () => {};

  const show = (section: Element | null | undefined, instant: boolean) => {
    if (!(section instanceof HTMLElement) || !section.dataset.reveal) return;
    if (instant) {
      if (section.dataset.reveal !== "now") section.dataset.reveal = "now";
    } else if (section.dataset.reveal === "pending") {
      section.dataset.reveal = "in";
    }
    if (instant || section.dataset.reveal === "in") observer.unobserve(section);
  };

  let pressed = false;
  const held = new Set<Element>();
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        if (pressed) held.add(entry.target);
        else show(entry.target, false);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  for (const section of pending) {
    section.dataset.reveal = "pending";
    observer.observe(section);
  }

  // A press inside a section that is still moving stops it until the click
  // is over, so press and release land on the same control.
  let paused: Animation[] = [];
  let safety = 0;
  const onPress = (event: PointerEvent) => {
    pressed = true;
    win.clearTimeout(safety);
    // If the release never arrives, nothing stays paused or held for long.
    safety = win.setTimeout(onRelease, RELEASE_LIMIT_MS);
    const section = (event.target as Element | null)?.closest?.('[data-reveal="in"]');
    if (!section || typeof section.getAnimations !== "function") return;
    for (const animation of section.getAnimations()) {
      if (animation.playState !== "running") continue;
      animation.pause();
      paused.push(animation);
    }
  };
  const onRelease = () => {
    pressed = false;
    win.clearTimeout(safety);
    const sections = Array.from(held);
    const stopped = paused;
    held.clear();
    paused = [];
    // After the click has been dispatched, so the box does not move under it.
    win.setTimeout(() => {
      for (const animation of stopped) if (animation.playState === "paused") animation.play();
      sections.forEach((section) => show(section, false));
    });
  };
  const onFocus = (event: FocusEvent) => {
    const section = (event.target as Element | null)?.closest?.("[data-reveal]");
    if (!pressed) show(section, true);
    else if (section) held.add(section);
  };
  const onHash = () => show(hashTarget()?.closest("[data-reveal]"), true);
  const onReduce = () => {
    if (reduce.matches) for (const section of pending) show(section, true);
  };
  doc.addEventListener("focusin", onFocus);
  doc.addEventListener("pointerdown", onPress, true);
  doc.addEventListener("pointerup", onRelease, true);
  doc.addEventListener("pointercancel", onRelease, true);
  doc.addEventListener("keydown", onRelease, true);
  doc.addEventListener("visibilitychange", onRelease);
  win.addEventListener("blur", onRelease);
  win.addEventListener("hashchange", onHash);
  reduce.addEventListener("change", onReduce);
  return () => {
    observer.disconnect();
    win.clearTimeout(safety);
    for (const animation of paused) if (animation.playState === "paused") animation.play();
    paused = [];
    doc.removeEventListener("visibilitychange", onRelease);
    win.removeEventListener("blur", onRelease);
    doc.removeEventListener("focusin", onFocus);
    doc.removeEventListener("pointerdown", onPress, true);
    doc.removeEventListener("pointerup", onRelease, true);
    doc.removeEventListener("pointercancel", onRelease, true);
    doc.removeEventListener("keydown", onRelease, true);
    win.removeEventListener("hashchange", onHash);
    reduce.removeEventListener("change", onReduce);
    for (const section of pending) delete section.dataset.reveal;
  };
}

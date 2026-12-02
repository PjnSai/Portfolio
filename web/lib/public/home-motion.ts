// Everything the home page's motion needs, in one module so HomeEnhancer can
// load it as one chunk after first paint. The skills strip's code is a chunk of
// its own, fetched only when the page has a strip (the owner can switch it off).
import { setupSectionMotion } from "./motion";
import { setupShowcase } from "./showcase";

export function setupHome(doc: Document = document): () => void {
  const cleanups = [
    setupSectionMotion(doc),
    ...Array.from(doc.querySelectorAll<HTMLElement>("[data-showcase]"), setupShowcase),
  ];
  const strips = Array.from(doc.querySelectorAll<HTMLElement>("[data-marquee]"));
  let stopped = false;
  if (strips.length > 0) {
    import("./marquee")
      .then(({ setupMarquee }) => {
        if (!stopped) cleanups.push(...strips.map(setupMarquee));
      })
      .catch(() => {
        // A failed chunk leaves the static strip, which is complete.
      });
  }
  return () => {
    stopped = true;
    for (const cleanup of cleanups) cleanup();
  };
}

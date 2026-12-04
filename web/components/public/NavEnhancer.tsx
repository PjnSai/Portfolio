"use client";

import { useEffect } from "react";

// Renders nothing. The nav's code (lib/public/site-nav.ts: burger menu, nav
// height, focus for jump links, pager, scroll snapping) is fetched after
// hydration, as HomeEnhancer fetches the home page's motion, so it stays out
// of the first load. Until it runs, and if it cannot be fetched, every link
// still works and the nav already has its final height.
export function NavEnhancer() {
  useEffect(() => {
    let cleanup: (() => void) | undefined;
    let stopped = false;
    import("@/lib/public/site-nav")
      .then(({ setupNav }) => {
        if (!stopped) cleanup = setupNav();
      })
      .catch(() => {
        // A failed chunk leaves the plain nav, which works.
      });
    return () => {
      stopped = true;
      cleanup?.();
    };
  }, []);
  return null;
}

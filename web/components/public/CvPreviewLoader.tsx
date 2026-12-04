"use client";

import { useEffect } from "react";
import { API_ORIGIN } from "@/lib/api-base";
import { SITE_KEY } from "@/lib/public/turnstile-key";

const OPEN_FAILED_TEXT = "The CV could not be opened. Reload the page and try again.";

/** Run once the page has loaded and the browser is idle, so it adds nothing to the first paint. */
function whenIdle(run: () => void): () => void {
  let cancelled = false;
  let idle: number | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const go = () => {
    if (cancelled) return;
    if ("requestIdleCallback" in window) idle = window.requestIdleCallback(() => !cancelled && run(), { timeout: 4000 });
    else timer = setTimeout(() => !cancelled && run(), 200);
  };
  if (document.readyState === "complete") go();
  else window.addEventListener("load", go, { once: true });
  return () => {
    cancelled = true;
    window.removeEventListener("load", go);
    if (idle !== undefined) window.cancelIdleCallback(idle);
    if (timer !== undefined) clearTimeout(timer);
  };
}

// Renders nothing. The hero's Preview CV button is in the page but hidden. When
// the browser is idle this asks the API (once, shared with the contact form)
// whether the CV can be viewed, and only then shows the button. A click fetches
// the human check and the viewer (CvPreview); pdf.js follows only after the check.
export function CvPreviewLoader() {
  useEffect(() => {
    const button = document.querySelector<HTMLButtonElement>("[data-cv-preview]");
    const note = document.querySelector<HTMLElement>("[data-cv-note]");
    const check = document.querySelector<HTMLElement>("[data-cv-check]");
    if (!button || !note || !check) return;
    const open = () => {
      import("@/components/public/CvPreview")
        .then(({ openPreview }) => openPreview({ button, note, check, origin: API_ORIGIN, siteKey: SITE_KEY }))
        .catch(() => {
          note.textContent = OPEN_FAILED_TEXT;
        });
    };
    let live = true;
    // The status code is fetched at idle too, so the first load carries none of it.
    const cancel = whenIdle(() => {
      void import("@/lib/public/cv-status")
        .then(({ pageStatus }) => pageStatus(API_ORIGIN))
        .then((status) => {
          if (!live || !status?.canView) return;
          button.dataset.ready = "";
          button.addEventListener("click", open);
        })
        .catch(() => undefined);
    });
    return () => {
      live = false;
      cancel();
      button.removeEventListener("click", open);
    };
  }, []);
  return null;
}

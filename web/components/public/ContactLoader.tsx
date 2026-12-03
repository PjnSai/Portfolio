"use client";

import { useEffect } from "react";
import { API_ORIGIN } from "@/lib/api-base";
import { armLazyLoad } from "@/lib/public/lazy";
import { SITE_KEY } from "@/lib/public/turnstile-key";

// Renders nothing. It watches the form's empty box and fetches the form, with
// Turnstile's script, only when the box is within a screen of the visible page.
// Until then there is no form to send. If the code cannot be fetched, the box
// says so. The inline boot script still stops any native submit of the form
// (lib/public/boot-script.ts).
export function ContactLoader() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>("[data-contact-root]");
    if (!root) return;
    const disarm = armLazyLoad(
      root,
      () => {
        import("@/components/public/ContactApp")
          .then(({ mountContact }) => {
            mountContact(root, { apiOrigin: API_ORIGIN, siteKey: SITE_KEY });
          })
          .catch(() => {
            const failed = document.querySelector<HTMLElement>("[data-contact-failed]");
            if (failed) failed.hidden = false;
          });
      },
      "IntersectionObserver" in window ? IntersectionObserver : undefined,
    );
    return () => {
      disarm();
    };
  }, []);
  return null;
}

"use client";

import { useEffect } from "react";
import { currentSection, nextStep } from "@/lib/public/sections";

/** Under this the links fold behind the Menu button (site.css uses the same 1280 px). */
const FOLDED = "(max-width: 1279.98px)";
/** Input that can scroll the page: the first one turns scroll snapping on. */
const SNAP_TRIGGERS = ["wheel", "touchstart", "keydown"] as const;

/** The heading to focus for a jump target: the target itself or its first heading. */
function focusable(target: HTMLElement): HTMLElement {
  if (target.matches("h1, h2, main")) return target;
  return target.querySelector<HTMLElement>("h1, h2") ?? target;
}

// The only script on the public pages until 3B. It renders nothing: it adds the
// burger menu, marks the section in view with aria-current, and moves focus to
// the heading a jump link points at. Without it every link still works.
export function NavEnhancer() {
  useEffect(() => {
    const nav = document.querySelector<HTMLElement>("[data-nav]");
    const menu = nav?.querySelector<HTMLElement>("nav");
    const burger = menu?.querySelector<HTMLButtonElement>("[data-burger]");
    if (!nav || !menu || !burger) return;
    nav.dataset.enhanced = "true";

    const isOpen = () => burger.getAttribute("aria-expanded") === "true";

    // The nav's real height for the stylesheet's scroll margins (a CSSOM
    // write, which the policy allows; no style attribute is written). Not
    // while the menu is open: it is taller then only for the moment.
    const root = document.documentElement;
    const measure = () => {
      if (!isOpen()) root.style.setProperty("--nav-measured", `${Math.ceil(nav.getBoundingClientRect().height)}px`);
    };
    measure();
    // A page opened at a #fragment was scrolled before the nav was measured.
    const landed = window.location.hash ? document.getElementById(decodeURIComponent(window.location.hash.slice(1))) : null;
    landed?.scrollIntoView({ behavior: "instant", block: "start" });
    const resize = "ResizeObserver" in window ? new ResizeObserver(measure) : null;
    resize?.observe(nav);
    const startSnap = () => {
      root.dataset.snap = "true";
      for (const type of SNAP_TRIGGERS) window.removeEventListener(type, startSnap);
    };
    for (const type of SNAP_TRIGGERS) window.addEventListener(type, startSnap, { passive: true });
    const setOpen = (open: boolean) => {
      burger.setAttribute("aria-expanded", String(open));
      nav.dataset.open = String(open);
    };
    setOpen(false);

    const onBurger = () => setOpen(!isOpen());
    const onKey = (event: KeyboardEvent) => {
      // An open Theme panel takes the first Escape (DisplayMenu closes it).
      if (event.key === "Escape" && isOpen() && !menu.querySelector('[data-display-toggle][aria-expanded="true"]')) {
        setOpen(false);
        burger.focus();
      }
    };
    // Tabbing out of the open menu closes it, so focus never sits in a hidden list.
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget;
      if (isOpen() && !(next instanceof Node && menu.contains(next))) setOpen(false);
    };
    const folded = window.matchMedia(FOLDED);
    const onResize = () => {
      if (!folded.matches) setOpen(false);
    };

    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.("a");
      if (!link || !link.hash) return;
      const url = new URL(link.href);
      if (url.pathname !== window.location.pathname) return;
      const target = document.getElementById(decodeURIComponent(url.hash.slice(1)));
      if (!target) return;
      if (nav.contains(link)) setOpen(false);
      // After the browser has scrolled to the fragment.
      requestAnimationFrame(() => focusable(target).focus({ preventScroll: true }));
    };

    const links = Array.from(document.querySelectorAll<HTMLAnchorElement>("[data-nav-link]"));
    const sections = Array.from(document.querySelectorAll<HTMLElement>("[data-section]"));
    const inView = new Map<string, boolean>();

    // The pager's Next section button: the section after the current one,
    // or back to the top from the last. It moves focus as the links do.
    const next = document.querySelector<HTMLButtonElement>("[data-pager-next]");
    const nextLabel = next?.querySelector<HTMLElement>("[data-pager-next-label]");
    // The pager button is also called Back to top at the bottom; the footer link keeps its words and gets its own name, which still contains them.
    if (next) document.querySelector(".footer a[href='#top']")?.setAttribute("aria-label", "Back to top of the page");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    let marked = -1;
    let jumped: { index: number; until: number } | null = null;
    const atBottom = () => window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
    const step = () => {
      const recent = jumped && performance.now() < jumped.until ? jumped.index : null;
      return nextStep(sections.length, currentSection(sections.length, marked, atBottom(), recent));
    };
    // aria-current on the nav and pager links: the section in view, or the
    // last one at the bottom of the page, where it may never reach the band.
    const paint = () => {
      const current = sections[currentSection(sections.length, marked, atBottom(), null)]?.id;
      for (const link of links) {
        if (current && link.hash === `#${current}`) link.setAttribute("aria-current", "location");
        else link.removeAttribute("aria-current");
      }
      paintNext();
    };
    const paintNext = () => {
      if (!next || !nextLabel) return;
      const found = step();
      next.hidden = found === null;
      nextLabel.textContent = found?.kind === "top" ? "Back to top" : "Next section";
      next.dataset.direction = found?.kind === "top" ? "up" : "down";
    };
    const onNext = () => {
      const found = step();
      const target = found?.kind === "section" ? sections[found.index] : document.getElementById("top");
      if (!found || !target) return;
      jumped = { index: found.kind === "section" ? found.index : -1, until: performance.now() + 1500 };
      target.scrollIntoView({ behavior: reduce.matches ? "instant" : "smooth", block: "start" });
      history.pushState(history.state, "", `#${target.id}`);
      focusable(target).focus({ preventScroll: true });
      paintNext();
    };
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(paint);
    };
    const observer =
      "IntersectionObserver" in window && sections.length > 0
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) inView.set(entry.target.id, entry.isIntersecting);
              marked = sections.findIndex((section) => inView.get(section.id));
              paint();
            },
            { rootMargin: "-30% 0px -60% 0px" },
          )
        : null;
    for (const section of sections) observer?.observe(section);
    paint();
    next?.addEventListener("click", onNext);
    window.addEventListener("scroll", onScroll, { passive: true });

    burger.addEventListener("click", onBurger);
    document.addEventListener("keydown", onKey);
    menu.addEventListener("focusout", onFocusOut);
    document.addEventListener("click", onClick);
    folded.addEventListener("change", onResize);
    return () => {
      burger.removeEventListener("click", onBurger);
      document.removeEventListener("keydown", onKey);
      menu.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("click", onClick);
      folded.removeEventListener("change", onResize);
      observer?.disconnect();
      next?.removeEventListener("click", onNext);
      window.removeEventListener("scroll", onScroll);
      cancelAnimationFrame(frame);
      if (next) next.hidden = true;
      resize?.disconnect();
      root.style.removeProperty("--nav-measured");
      for (const type of SNAP_TRIGGERS) window.removeEventListener(type, startSnap);
      delete root.dataset.snap;
      delete nav.dataset.enhanced;
    };
  }, []);
  return null;
}

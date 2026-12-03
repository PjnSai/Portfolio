// The theme menu's choices and behaviour. Fetched after the page is up
// (DisplayEnhancer), so neither the code nor the choices' markup is part of
// what the page needs to first paint.

import PALETTE_NAMES from "chosen-palette-names";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { DisplayPanel, type PaletteOption } from "@/components/public/DisplayPanel";
import { KEYS, THEMES } from "@/lib/public/boot-script";

/**
 * The palettes to offer: the ids on <html> (data-palettes), in that order,
 * each with its name from `named`. If any id has no name, or the lists differ,
 * there is no picker rather than a wrong name.
 */
export function paletteOptions(ids: string | undefined, named: readonly PaletteOption[]): PaletteOption[] {
  const idList = (ids ?? "").split(" ").filter(Boolean);
  if (idList.length !== named.length) return [];
  const options = idList.map((id) => named.find((option) => option.id === id));
  return options.every((option) => option !== undefined) ? options.map(({ id, name }) => ({ id, name })) : [];
}

// One React root per container: the menu is built once and reused if the
// enhancer runs again (React runs effects twice in development).
const roots = new WeakMap<Element, Root>();

function save(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage is off: the choice still applies to this page.
  }
}

/**
 * Builds the theme menu's choices, shows it and applies a choice at once. The
 * inline script has already set data-palette and data-theme on <html>; the
 * radios start on those and change them when the visitor does. Returns what
 * undoes it.
 */
export function setupDisplayMenu(): (() => void) | undefined {
  const root = document.documentElement;
  const menu = document.querySelector<HTMLElement>("[data-display]");
  const toggle = menu?.querySelector<HTMLButtonElement>("[data-display-toggle]");
  const panel = toggle && document.getElementById(toggle.getAttribute("aria-controls") ?? "");
  const status = menu?.querySelector<HTMLElement>("[data-display-status]");
  const groups = menu?.querySelector<HTMLElement>("[data-display-groups]");
  if (!menu || !toggle || !panel || !status || !groups) return undefined;

  // The picker is only built in "visitor picks" mode; never offer it otherwise.
  const palettes =
    root.dataset.paletteMode === "pick" ? paletteOptions(root.dataset.palettes, PALETTE_NAMES) : [];
  const tree = roots.get(groups) ?? createRoot(groups);
  roots.set(groups, tree);
  flushSync(() =>
    tree.render(createElement(DisplayPanel, { palettes, theme: root.dataset.theme, palette: root.dataset.palette })),
  );

  const labelOf = (input: HTMLInputElement) => input.parentElement?.textContent?.trim() ?? "";
  menu.hidden = false;

  const setOpen = (open: boolean) => {
    toggle.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
  };
  const onToggle = () => setOpen(panel.hidden);
  const onChange = (event: Event) => {
    const input = event.target as HTMLInputElement;
    if (input.name === "theme" && (THEMES as readonly string[]).includes(input.value)) {
      root.dataset.theme = input.value;
      save(KEYS.theme, input.value === "system" ? null : input.value);
      status.textContent = `Theme: ${labelOf(input)}`;
    } else if (input.name === "palette") {
      root.dataset.palette = input.value;
      save(KEYS.palette, input.value);
      status.textContent = `Colours: ${labelOf(input)}`;
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && !panel.hidden) {
      setOpen(false);
      toggle.focus();
    }
  };
  const onOutside = (event: Event) => {
    const target = event.target;
    if (!panel.hidden && !(target instanceof Node && menu.contains(target))) setOpen(false);
  };
  const onFocusOut = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (next instanceof Node && !menu.contains(next)) setOpen(false);
  };

  toggle.addEventListener("click", onToggle);
  menu.addEventListener("change", onChange);
  menu.addEventListener("focusout", onFocusOut);
  document.addEventListener("keydown", onKey);
  document.addEventListener("click", onOutside);
  return () => {
    toggle.removeEventListener("click", onToggle);
    menu.removeEventListener("change", onChange);
    menu.removeEventListener("focusout", onFocusOut);
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("click", onOutside);
    menu.hidden = true;
  };
}

// The hero's Preview CV: the human check, then the viewer in its dialog. This
// file is fetched on the first click; the viewer and pdf.js only once the
// check has passed. Focus goes back to the button when the dialog closes, or
// to the contact form's CV option if the visitor chose to ask for a copy.

import type { ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { CvViewerProps } from "@/components/public/CvViewer";
import { type Checker, createChecker, loadTurnstile } from "@/lib/public/contact";
import { VIEW_CHECK_FAILED_TEXT } from "@/lib/public/cv";
import { askForCv, towardsForm } from "@/lib/public/cv-ask";
import { pageStatus } from "@/lib/public/cv-status";

export const CHECKING_TEXT = "Checking that you are human…";
export const VIEWER_FAILED_TEXT = "The viewer could not be loaded. Reload the page and try again.";

type Options = {
  button: HTMLButtonElement;
  /** The live region beside the button. */
  note: HTMLElement;
  /** Where Turnstile's widget is drawn. */
  check: HTMLElement;
  origin: string;
  siteKey: string;
};

let checker: Promise<Checker> | null = null;
let busy = false;
let open: Root | null = null;

function token(options: Options): Promise<string> {
  if (!checker) {
    checker = loadTurnstile(document, window).then((api) =>
      createChecker(api, options.check, options.siteKey),
    );
    checker.catch(() => {
      checker = null;
    });
  }
  return checker.then((made) => made.token());
}

function stop(options: Options, text: string) {
  options.note.textContent = text;
  options.button.disabled = false;
  busy = false;
}

export async function openPreview(options: Options): Promise<void> {
  if (busy) return;
  busy = true;
  const { button, note, origin } = options;
  button.disabled = true;
  note.textContent = CHECKING_TEXT;
  let first: string;
  try {
    first = await token(options);
  } catch {
    stop(options, VIEW_CHECK_FAILED_TEXT);
    return;
  }
  let View: ComponentType<CvViewerProps>;
  try {
    View = (await import("@/components/public/CvViewer")).CvViewer;
  } catch {
    stop(options, VIEWER_FAILED_TEXT);
    return;
  }
  note.textContent = "";
  const status = await pageStatus(origin);
  // "request one" points at the contact form's CV option, so only when the page
  // holds one and the API says requests are on.
  const form = document.querySelector<HTMLElement>("[data-contact-root]");
  const canRequest = Boolean(status?.canRequest) && document.getElementById("contact-cv") !== null;

  const host = document.createElement("div");
  options.check.after(host);
  let toForm = false;
  const closed = () => {
    const made = open;
    open = null;
    busy = false;
    button.disabled = false;
    if (toForm && form) {
      form.scrollIntoView({ block: "center", behavior: towardsForm() });
      askForCv();
    } else {
      // The button itself, not whatever had focus: Safari does not focus a
      // button when it is clicked.
      button.focus();
    }
    queueMicrotask(() => {
      made?.unmount();
      host.remove();
    });
  };
  open = createRoot(host);
  open.render(
    <View
      origin={origin}
      firstToken={first}
      getToken={() => token(options)}
      canRequest={canRequest}
      onClose={closed}
      onRequest={() => {
        toForm = true;
      }}
    />,
  );
}

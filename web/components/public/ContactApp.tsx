// The contact form's behaviour. It is fetched only when the form is near the
// viewport or takes focus (ContactLoader), together with Turnstile's script,
// and takes over the markup already on the page. The form also asks for the
// CV: the option is in the page if requests were on at build time. An empty
// message is then a CV request only, and a message goes first with the CV
// request after it.

import { type FormEvent, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { ContactFormView, type FormState, IDS, INITIAL_STATE, type Sent } from "@/components/public/ContactForm";
import {
  CHECK_FAILED_TEXT,
  type Checker,
  createChecker,
  elapsedMs,
  type Errors,
  loadTurnstile,
  outcomeText,
  problems,
  SENT_TEXT,
  send,
  sendsOf,
  summary,
  tidy,
  validate,
  validateWithCv,
} from "@/lib/public/contact";
import {
  DOWNLOAD_EXPIRED_TEXT,
  DOWNLOAD_FAILED_TEXT,
  fetchFile,
  requestFailureText,
  type RequestOutcome,
  sendCvRequest,
} from "@/lib/public/cv";
import { onAskForCv, towardsForm } from "@/lib/public/cv-ask";

type Config = { apiOrigin: string; siteKey: string };

/** What the build wrote into the page about the CV option, or null for no option. */
type Built = { instant: boolean; date: string | null; fileName?: string } | null;

const never = () => () => undefined;

function builtOption(root: HTMLElement): Built {
  const block = root.querySelector<HTMLElement>(`#${IDS.cvBlock}`);
  if (!block) return null;
  const { instant, date, file } = block.dataset;
  return { instant: instant === "true", date: date || null, fileName: file };
}
const LINK_MS = 60_000;

export function readForm(form: HTMLFormElement) {
  // The fields have no names (see ContactForm), so they are read by id.
  const text = (name: string) =>
    form.querySelector<HTMLInputElement>(`#contact-${name}`)?.value ?? "";
  return {
    values: { name: text("name"), email: text("email"), reason: text("reason"), body: text("body") },
    website: text("leave-empty"),
  };
}

/** Keep the form's box as tall as it was (or let it shrink again), so nothing below moves. */
function holdHeight(root: HTMLElement, hold: boolean) {
  // The computed height keeps the fraction that offsetHeight rounds away.
  root.style.minHeight = hold ? getComputedStyle(root).height : "";
}

function focusFirst(errors: Errors) {
  const first = problems(errors)[0];
  if (first) document.getElementById(`contact-${first}`)?.focus();
}

/** Save bytes already read, under the given name. */
function saveFile(bytes: Uint8Array<ArrayBuffer>, name: string) {
  const address = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const link = document.createElement("a");
  link.href = address;
  link.download = name;
  link.click();
  // Not at once: some browsers read the address after the click has returned.
  setTimeout(() => URL.revokeObjectURL(address), 10_000);
}

type CvAnswer = RequestOutcome | { kind: "no-check" };
type Sender = { name: string; email: string; website: string };

function ContactApp({ config, root, built }: { config: Config; root: HTMLElement; built: Built }) {
  // False while taking over the markup, which was written with the button off,
  // then true: the way React says a value differs between the two.
  const hydrated = useSyncExternalStore(never, () => true, () => false);
  const [state, setState] = useState<FormState>({ ...INITIAL_STATE, ready: true });
  const [cvChecked, setCvChecked] = useState(false);
  // The option as the build wrote it into the page.
  const cv = { shown: built !== null, instant: built?.instant ?? false, date: built?.date ?? null };
  const ready = hydrated;
  const checker = useRef<Promise<Checker> | null>(null);
  const opened = useRef(0);
  const focusSent = useRef(false);
  const focusCv = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sender = useRef<Sender | null>(null);
  /** The link being read, so a second click on it does nothing. */
  const downloading = useRef<string | null>(null);
  const canAskCv = cv.shown;

  useEffect(() => {
    opened.current = performance.now();
    // Turnstile's script is fetched now, not at page load. Its box sits outside
    // the form, so the same widget serves a send, a second send and a retry.
    const container = root.querySelector<HTMLElement>("[data-turnstile]");
    if (container) {
      checker.current = loadTurnstile(document, window).then((api) =>
        createChecker(api, container, config.siteKey),
      );
      checker.current.catch(() => undefined);
    }
    return () => {
      void checker.current?.then((made) => made.dispose()).catch(() => undefined);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [root, config.siteKey]);

  // The viewer's "request one" link ticks the option and moves focus to it.
  useEffect(() => {
    if (!canAskCv) return;
    return onAskForCv(() => {
      holdHeight(root, false);
      setState((now) => (now.status === "sent" ? { ...INITIAL_STATE, ready: true } : now));
      setCvChecked(true);
      focusCv.current = true;
    });
  }, [canAskCv, root]);

  // After the sent panel is drawn, put focus on it so the result is read out.
  useEffect(() => {
    if (state.status === "sent" && focusSent.current) {
      focusSent.current = false;
      document.getElementById(IDS.sent)?.focus();
    }
    if (focusCv.current) {
      const box = document.getElementById(IDS.cv);
      if (box) {
        focusCv.current = false;
        box.scrollIntoView({ block: "center", behavior: towardsForm() });
        // The scroll above brings it into view; a focus scroll would cut the glide short.
        box.focus({ preventScroll: true });
      }
    }
  });

  function stop(announcement: string, errors: Errors = {}) {
    setState({ status: "idle", errors, announcement, ready: true });
    focusFirst(errors);
  }

  async function token(): Promise<string | null> {
    try {
      const made = await checker.current;
      if (!made) return null;
      return await made.token();
    } catch {
      return null;
    }
  }

  async function requestCv(who: Sender): Promise<CvAnswer> {
    const turnstile = await token();
    if (turnstile === null) return { kind: "no-check" };
    return sendCvRequest((url, init) => fetch(url, init), config.apiOrigin, {
      name: who.name,
      email: who.email,
      note: "",
      website: who.website,
      elapsed: elapsedMs(opened.current, performance.now()),
      turnstile,
    });
  }

  const cvFailure = (answer: Exclude<CvAnswer, { kind: "sent" } | { kind: "fields" }>) =>
    answer.kind === "no-check" ? CHECK_FAILED_TEXT : requestFailureText(answer);

  function showSent(sent: Sent) {
    holdHeight(root, true);
    focusSent.current = true;
    setState({ status: "sent", errors: {}, announcement: SENT_TEXT, ready: true, sent });
    if (sent.download) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(
        () => setState((now) => (now.sent ? { ...now, sent: { ...now.sent, expired: true } } : now)),
        LINK_MS,
      );
    }
  }

  const sentOf = (message: boolean, answer: CvAnswer | null): Sent => ({
    message,
    download: answer?.kind === "sent" ? answer.download : null,
    expired: false,
    cvProblem: answer && answer.kind !== "sent" && answer.kind !== "fields" ? cvFailure(answer) : "",
    retrying: false,
  });

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.status === "sending") return;
    const { values, website } = readForm(event.currentTarget);
    const cv = canAskCv && cvChecked;
    const plan = sendsOf(cv, tidy(values).body);
    const errors = cv ? validateWithCv(values) : validate(values);
    if (problems(errors).length > 0) {
      stop(summary(errors, plan.message ? "message" : "request"), errors);
      return;
    }
    const tidied = tidy(values);
    const who: Sender = { name: tidied.name, email: tidied.email, website };
    sender.current = who;

    if (!plan.message) {
      setState({ status: "sending", errors: {}, announcement: "Sending your request…", ready: true });
      const answer = await requestCv(who);
      if (answer.kind === "sent") showSent(sentOf(false, answer));
      else if (answer.kind === "fields") {
        const found: Errors = { name: answer.errors.name, email: answer.errors.email };
        if (problems(found).length > 0) stop(summary(found, "request"), found);
        else stop(requestFailureText({ kind: "failed" }));
      } else stop(cvFailure(answer));
      return;
    }

    setState({ status: "sending", errors: {}, announcement: "Sending your message…", ready: true });
    const turnstile = await token();
    if (turnstile === null) {
      stop(CHECK_FAILED_TEXT);
      return;
    }
    const outcome = await send((url, init) => fetch(url, init), config.apiOrigin, {
      ...tidied,
      website,
      elapsed: elapsedMs(opened.current, performance.now()),
      turnstile,
    });
    if (outcome.kind === "fields") {
      stop(summary(outcome.errors), outcome.errors);
      return;
    }
    if (outcome.kind !== "sent") {
      stop(outcomeText(outcome));
      return;
    }
    if (!plan.cv) {
      showSent(sentOf(true, null));
      return;
    }
    setState({ status: "sending", errors: {}, announcement: "Sending your CV request…", ready: true });
    const answer = await requestCv(who);
    showSent(sentOf(true, answer.kind === "fields" ? { kind: "failed" } : answer));
  }

  async function download(url: string) {
    if (downloading.current === url) return;
    downloading.current = url;
    // Only the panel that still offers this link is changed: a late answer
    // leaves a new form alone.
    const tell = (announcement: string, change: Partial<Sent>) =>
      setState((now) =>
        now.sent?.download === url ? { ...now, announcement, sent: { ...now.sent, ...change } } : now,
      );
    // Emptied first, so the same problem a second time is announced again.
    tell("", { downloadProblem: "" });
    const file = await fetchFile((target, init) => fetch(target, init), url);
    if (downloading.current === url) downloading.current = null;
    if (file.kind === "pdf") {
      saveFile(file.bytes as Uint8Array<ArrayBuffer>, built?.fileName ?? "cv.pdf");
    } else if (file.kind === "expired") {
      // The link is about to go; focus must not go with it.
      const panel = document.getElementById(IDS.sent);
      const link = panel?.querySelector(`a[href="${url}"]`);
      if (link && (document.activeElement === link || document.activeElement === document.body)) {
        panel?.focus({ preventScroll: true });
      }
      tell(DOWNLOAD_EXPIRED_TEXT, { expired: true });
    } else {
      tell(DOWNLOAD_FAILED_TEXT, { downloadProblem: DOWNLOAD_FAILED_TEXT });
    }
  }

  async function retryCv() {
    const who = sender.current;
    if (!who || !state.sent || state.sent.retrying) return;
    setState((now) => (now.sent ? { ...now, sent: { ...now.sent, retrying: true } } : now));
    const raw = await requestCv(who);
    const answer: CvAnswer = raw.kind === "fields" ? { kind: "failed" } : raw;
    if (answer.kind === "sent") {
      showSent(sentOf(true, answer));
      setState((now) => ({ ...now, announcement: "The CV request has been received." }));
    } else {
      focusSent.current = true;
      setState((now) =>
        now.sent ? { ...now, sent: { ...now.sent, retrying: false, cvProblem: cvFailure(answer) } } : now,
      );
    }
  }

  return (
    <>
      <ContactFormView
        state={{ ...state, ready: ready && state.ready }}
        cv={
          built
            ? {
                checked: canAskCv && cvChecked,
                instant: cv.instant,
                date: cv.date,
                fileName: built.fileName,
                shown: cv.shown,
                onChange: setCvChecked,
              }
            : null
        }
        onSubmit={(event) => void onSubmit(event)}
        onRetryCv={() => void retryCv()}
        onDownload={(url) => void download(url)}
        onAnother={() => {
          holdHeight(root, false);
          if (timer.current) clearTimeout(timer.current);
          setCvChecked(false);
          setState({ ...INITIAL_STATE, ready: true });
        }}
      />
      <div data-turnstile className="contact-form__turnstile" />
    </>
  );
}

/** Take over the form already in the page. */
export function mountContact(root: HTMLElement, config: Config): Root {
  return hydrateRoot(root, <ContactApp config={config} root={root} built={builtOption(root)} />);
}

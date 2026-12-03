// The contact form, built here when the form is near the viewport or the page
// is opened at it (ContactLoader). It is not in the page's HTML: the page holds
// an empty box of the form's height. The form also asks for the CV when the
// API says requests are on: an empty message is then a CV request only, and a
// message goes first with the CV request after it.

import { type FormEvent, useEffect, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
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
import { requestFailureText, type RequestOutcome, sendCvRequest, updatedText } from "@/lib/public/cv";
import { onAskForCv } from "@/lib/public/cv-ask";
import { type CvStatus, pageStatus } from "@/lib/public/cv-status";

type Config = { apiOrigin: string; siteKey: string };

/** How long the form waits for the CV status before it is drawn without the option. */
const STATUS_WAIT_MS = 3000;
const LINK_MS = 60_000;

function read(form: HTMLFormElement) {
  // The fields have no names (see ContactForm), so they are read by id.
  const text = (name: string) =>
    form.querySelector<HTMLInputElement>(`#contact-${name}`)?.value ?? "";
  return {
    values: { name: text("name"), email: text("email"), reason: text("reason"), body: text("body") },
    website: text("website"),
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

type CvAnswer = RequestOutcome | { kind: "no-check" };
type Sender = { name: string; email: string; website: string };

function ContactApp({ config, root, status }: { config: Config; root: HTMLElement; status: CvStatus | null }) {
  const [state, setState] = useState<FormState>({ ...INITIAL_STATE, ready: true });
  const [cvChecked, setCvChecked] = useState(false);
  const checker = useRef<Promise<Checker> | null>(null);
  const opened = useRef(0);
  const focusSent = useRef(false);
  const focusCv = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sender = useRef<Sender | null>(null);
  const canAskCv = Boolean(status?.canRequest);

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
        box.scrollIntoView({ block: "center" });
        box.focus();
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
    const { values, website } = read(event.currentTarget);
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
        state={state}
        cv={
          canAskCv && status
            ? {
                checked: cvChecked,
                instant: status.instantDownload,
                updated: updatedText(status.updated),
                onChange: setCvChecked,
              }
            : null
        }
        onSubmit={(event) => void onSubmit(event)}
        onRetryCv={() => void retryCv()}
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

function statusInTime(origin: string): Promise<CvStatus | null> {
  return Promise.race([
    pageStatus(origin),
    new Promise<null>((done) => setTimeout(() => done(null), STATUS_WAIT_MS)),
  ]);
}

/** Build the form in the page's empty box, once the CV status is known (or late). */
export function mountContact(root: HTMLElement, config: Config): Root {
  const made = createRoot(root);
  void statusInTime(config.apiOrigin).then((status) => {
    made.render(<ContactApp config={config} root={root} status={status} />);
  });
  return made;
}

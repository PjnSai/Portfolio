import type { ChangeEvent, FormEvent, MouseEvent } from "react";
import {
  CV_BY_HAND_HINT,
  CV_INSTANT_HINT,
  CV_KEPT,
  CV_ONLY_HINT,
  CV_OPTION_LABEL,
  type Errors,
  FIELD_LABEL,
  type FieldName,
  LIMITS,
  REASONS,
  SENT_TEXT,
} from "@/lib/public/contact";
import { DOWNLOAD_EXPIRED_TEXT, LINK_NOTE, updatedText } from "@/lib/public/cv";

// The contact form's markup. It is a plain component with no state and no
// hooks, so the same markup is written into the page at build time and, when
// the visitor reaches the form, taken over by ContactApp (which fetches this
// file again, in its own chunk). Fields other than the CV option are not
// controlled: what a visitor types before the form's code arrives is kept. No
// field has a name and the form's method is POST, so a native submit before the
// code arrives (from a script; the button is off) can never carry what was
// typed, least of all in the address. The code reads the fields by id.

/** What the sent panel says: which sends went through, and the CV download. */
export type Sent = {
  /** A message was among what was sent; otherwise it was a CV request only. */
  message: boolean;
  /** The one-minute download link, if the CV request's answer carried one. */
  download: string | null;
  /** The minute is up. */
  expired: boolean;
  /** A download did not work and the link is still good: what to say. */
  downloadProblem?: string;
  /** The message went, the CV request after it did not: why, in plain words. */
  cvProblem: string;
  /** The CV request is being tried again. */
  retrying: boolean;
};

export type FormState = {
  status: "idle" | "sending" | "sent";
  errors: Errors;
  /** What the live region says: progress, a problem, or the outcome. */
  announcement: string;
  /** False until the form's code has taken over; the button is off until then. */
  ready: boolean;
  sent?: Sent;
};

/**
 * The CV option. It is written into the page, shown, when requests were on at
 * build time.
 */
export type CvChoice = {
  checked: boolean;
  instant: boolean;
  /** The date of the CV a request gives, else of the preview: YYYY-MM-DD, or null. */
  date: string | null;
  /** The name a download is saved under, when it is not cv.pdf. */
  fileName?: string;
  /** False hides it, keeping its place. */
  shown: boolean;
  onChange?: (checked: boolean) => void;
};

export const INITIAL_STATE: FormState = {
  status: "idle",
  errors: {},
  announcement: "",
  ready: false,
};

export const IDS = {
  form: "contact-form",
  status: "contact-status",
  sent: "contact-sent",
  /** The CV option's block: the viewer's "request one" link points here. */
  cvBlock: "cv-request",
  cv: "contact-cv",
} as const;

type Handlers = {
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void;
  onAnother?: () => void;
  onRetryCv?: () => void;
  onDownload?: (url: string) => void;
};

const MESSAGE_ONLY: Sent = { message: true, download: null, expired: false, cvProblem: "", retrying: false };

function SentPanel({
  sent,
  announcement,
  onAnother,
  onRetryCv,
  onDownload,
}: { sent: Sent; announcement: string } & Handlers) {
  const live = sent.download && !sent.expired;
  // A plain click is read with a fetch, so a refusal never replaces the page
  // with the API's answer. Modified clicks are left to the browser.
  const take = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!onDownload || !sent.download) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onDownload(sent.download);
  };
  return (
    <div className="contact-sent" id={IDS.sent} tabIndex={-1} data-contact-sent>
      <h3>{sent.message ? "Message sent" : "Request sent"}</h3>
      <p>{SENT_TEXT}</p>
      {live ? (
        <a className="btn btn--fill" href={sent.download ?? undefined} rel="noreferrer" onClick={take}>
          Download the CV
        </a>
      ) : null}
      {live ? <p>{LINK_NOTE}</p> : null}
      {live && sent.downloadProblem ? <p>{sent.downloadProblem}</p> : null}
      {sent.download && sent.expired ? <p>{DOWNLOAD_EXPIRED_TEXT}</p> : null}
      {sent.cvProblem ? (
        <>
          <p>Your message was received, but the CV request was not sent. {sent.cvProblem}</p>
          <button type="button" className="btn btn--outline" disabled={sent.retrying} onClick={onRetryCv}>
            {sent.retrying ? "Sending…" : "Try the CV request again"}
          </button>
        </>
      ) : null}
      <button type="button" className="btn btn--outline" onClick={onAnother}>
        Send another message
      </button>
      <p role="status" aria-live="polite" className="visually-hidden">
        {announcement}
      </p>
    </div>
  );
}

function CvOption({ cv }: { cv: CvChoice }) {
  const { onChange } = cv;
  const updated = updatedText(cv.date);
  // In the page's own HTML there is no handler, so the box is not controlled
  // there; the code that takes it over controls it.
  const state = onChange
    ? { checked: cv.checked, onChange: (event: ChangeEvent<HTMLInputElement>) => onChange(event.currentTarget.checked) }
    : { defaultChecked: cv.checked };
  return (
    <div
      id={IDS.cvBlock}
      className="contact-cv"
      data-instant={String(cv.instant)}
      data-date={cv.date ?? ""}
      data-file={cv.fileName}
      data-ready={cv.shown ? "" : undefined}
    >
      <label className="contact-cv__label" htmlFor={IDS.cv}>
        <input type="checkbox" id={IDS.cv} aria-describedby="contact-cv-hint" {...state} />
        <span>{CV_OPTION_LABEL}</span>
      </label>
      <p id="contact-cv-hint" className="contact-cv__hint">
        {cv.instant ? CV_INSTANT_HINT : CV_BY_HAND_HINT}
        {updated ? (
          <>
            <br />
            {updated}
          </>
        ) : null}
      </p>
    </div>
  );
}

function Field({
  name,
  errors,
  required,
  children,
  hint,
}: {
  name: FieldName;
  errors: Errors;
  required?: boolean;
  children: (props: Record<string, unknown>) => React.ReactNode;
  hint?: string;
}) {
  const id = `contact-${name}`;
  const error = errors[name];
  const described = [hint ? `${id}-hint` : "", `${id}-error`].filter(Boolean).join(" ");
  return (
    <div className="contact-form__field">
      <label htmlFor={id}>
        {FIELD_LABEL[name]}
        {required ? <span className="contact-form__required"> (required)</span> : <span> (optional)</span>}
      </label>
      {children({
        id,
        "aria-describedby": described,
        "aria-invalid": error ? true : undefined,
        "aria-required": required ? true : undefined,
      })}
      {hint ? (
        <p id={`${id}-hint`} className="contact-form__hint">
          {hint}
        </p>
      ) : null}
      <p id={`${id}-error`} className="contact-form__error">
        {error ? <span className="contact-form__error-label">Error: </span> : null}
        {error ?? ""}
      </p>
    </div>
  );
}

export function ContactFormView({
  state = INITIAL_STATE,
  cv = null,
  onSubmit,
  onAnother,
  onRetryCv,
  onDownload,
}: { state?: FormState; cv?: CvChoice | null } & Handlers) {
  const { errors, status, announcement, ready } = state;
  const cvOnly = Boolean(cv?.checked);

  if (status === "sent") {
    return (
      <SentPanel
        sent={state.sent ?? MESSAGE_ONLY}
        announcement={announcement}
        onAnother={onAnother}
        onRetryCv={onRetryCv}
        onDownload={onDownload}
      />
    );
  }

  return (
    <form
      id={IDS.form}
      className="contact-form"
      method="post"
      noValidate
      aria-labelledby="contact-form-title"
      onSubmit={onSubmit}
    >
      <h3 id="contact-form-title" className="contact-form__title">
        Send a message
      </h3>
      <Field name="name" errors={errors} required>
        {(props) => (
          <input type="text" autoComplete="name" maxLength={LIMITS.name} {...props} />
        )}
      </Field>
      <Field name="email" errors={errors} required hint="I use this only to reply to you. It is not checked.">
        {(props) => (
          <input
            type="email"
            autoComplete="email"
            inputMode="email"
            maxLength={LIMITS.email}
            {...props}
          />
        )}
      </Field>
      <Field name="reason" errors={errors}>
        {(props) => (
          <select defaultValue="" {...props}>
            {REASONS.map((reason) => (
              <option key={reason.value} value={reason.value}>
                {reason.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field name="body" errors={errors} required={!cvOnly} hint={cvOnly ? CV_ONLY_HINT : undefined}>
        {(props) => <textarea rows={6} maxLength={LIMITS.bodyMax} {...props} />}
      </Field>
      {cv ? <CvOption cv={cv} /> : null}

      {/* A trap for scripts that fill every field. Not for people: off screen,
          inert, out of the tab order and hidden from screen readers. Password
          managers are told to skip it as well. */}
      <div className="contact-form__trap" aria-hidden="true" inert>
        <label htmlFor="contact-leave-empty">Leave this field empty</label>
        <input
          type="text"
          id="contact-leave-empty"
          tabIndex={-1}
          autoComplete="off"
          data-1p-ignore="true"
          data-lpignore="true"
        />
      </div>


      <button
        type="submit"
        className="btn btn--fill contact-form__send"
        disabled={!ready || status === "sending"}
      >
        {status === "sending" ? "Sending…" : "Send message"}
      </button>
      <p id={IDS.status} role="status" aria-live="polite" className="contact-form__status">
        {announcement}
      </p>
      <p className="contact-form__privacy">
        Your name, email and message are kept so that I can reply. They are not shown to anyone else.
        This form is protected by Cloudflare Turnstile. Read the <a href="/privacy">privacy notice</a>.
        {cv ? (
          <span className="contact-cv__kept" data-ready={cv.shown ? "" : undefined}>
            {" "}
            {CV_KEPT}
          </span>
        ) : null}
      </p>
    </form>
  );
}

"use client";

import { useEffect, useState } from "react";
import {
  type BuildReport,
  type BuildState,
  buildState,
  describeLastBuild,
  describeLimits,
  fetchBuildReport,
} from "@/lib/admin/build-report";
import { type Read, REREAD_MS, watchBuild } from "@/lib/admin/build-watch";
import { HOME_PROJECTS } from "@/lib/public/content";
import { cardSizeNotes } from "@/lib/admin/card-size";
import type { ItemData } from "@/lib/admin/content-types";
import { shortDate } from "@/lib/admin/time";

const RECHECK_MS = 60_000;
const WARNING = "rounded-md bg-notice px-3 py-2 text-sm font-semibold text-on-notice";

/**
 * The live build's report (undefined until read). It is read again whenever a
 * new build is requested, and every `intervalMs` while one is in progress
 * (see lib/admin/build-watch.ts).
 */
function useBuildState(calledAt: string | null, intervalMs: number = RECHECK_MS) {
  const [read, setRead] = useState<Read | undefined>(undefined);

  useEffect(
    () => watchBuild({ calledAt, fetchReport: fetchBuildReport, onRead: setRead, intervalMs }),
    [calledAt, intervalMs],
  );

  return read ? { report: read.report, state: buildState(read.report, calledAt, read.at), at: read.at } : undefined;
}

export function BuildStateText({ state }: { state: BuildState }) {
  switch (state.kind) {
    case "missing":
      return (
        <p className={WARNING} data-testid="build-state" data-state="missing">
          No build report found yet. The figures appear after the next site build.
        </p>
      );
    case "live":
      return (
        <p className="text-sm text-muted" data-testid="build-state" data-state="live">
          The live site was built at {shortDate(state.builtAt)}.
        </p>
      );
    case "building":
      return (
        <p className="text-sm text-muted" data-testid="build-state" data-state="building">
          A build is in progress (requested {shortDate(state.calledAt)}). The live site was built at{" "}
          {shortDate(state.builtAt)}.
        </p>
      );
    case "failed":
      return (
        <p className={WARNING} data-testid="build-state" data-state="failed">
          The latest publish has not gone live: the build failed or is still running. The live site
          was built at {shortDate(state.builtAt)}. Cloudflare Pages shows the build log under
          Deployments.
        </p>
      );
  }
}

/** One line under the build request on every /desk page. */
export function BuildStateLine({ calledAt }: { calledAt: string | null }) {
  const read = useBuildState(calledAt);
  if (!read) return null;
  return (
    <div role="status" className="mt-2">
      <BuildStateText state={read.state} />
    </div>
  );
}

export function BuildLimitsView({ report, state }: { report: BuildReport | null; state: BuildState }) {
  const limits = report ? describeLimits(report) : null;
  return (
    <div className="space-y-4" data-testid="build-limits">
      <p className="text-sm text-muted">
        Each site build measures the home page. A build over a limit fails, and the live site stays
        on the last good build.
      </p>
      <BuildStateText state={state} />
      {limits && (
        <ul className="space-y-3">
          <li data-testid="limit-js">
            <p className="font-semibold">{limits.js}</p>
            <p className="text-sm" data-testid="limit-js-room">
              {limits.jsRoom}
            </p>
            {limits.allowedByOwner && (
              <p className={`mt-1 ${WARNING}`} data-testid="limit-js-allowed">
                {limits.allowedByOwner}
              </p>
            )}
            {limits.jsTargetNear && (
              <p className={`mt-1 ${WARNING}`} data-testid="limit-js-target">
                {limits.jsTargetNear}
              </p>
            )}
            {limits.jsNear && (
              <p className={`mt-1 ${WARNING}`} data-testid="limit-js-near">
                {limits.jsNear}
              </p>
            )}
          </li>
          <li data-testid="limit-line">
            <p className="font-semibold">{limits.line}</p>
            <p className="text-sm" data-testid="limit-line-room">
              {limits.lineRoom}
            </p>
            {limits.lineNear && (
              <p className={`mt-1 ${WARNING}`} data-testid="limit-line-near">
                {limits.lineNear}
              </p>
            )}
          </li>
          <li data-testid="limit-cards">
            <p className="font-semibold">{limits.cards}</p>
          </li>
        </ul>
      )}
      <div className="space-y-2 text-sm" data-testid="build-limits-help">
        <h3 className="font-bold">What these mean</h3>
        <p>
          Home page JS is the JavaScript a browser loads first on the home page, compressed. The
          target is 150 kB.
        </p>
        <p>
          To allow more for a while, set <code>HOME_JS_ALLOWED_KB</code> to a figure from 150 to 200
          (for example 152) in Cloudflare: the Pages project, Settings, Variables and Secrets. Set it
          for Production and for Preview separately. It takes effect at the next build, so Publish
          again or use Retry deployment in Cloudflare. A value that is not a figure from 150 to 200
          fails the build.
        </p>
        <p>
          The header line is the longest line of the site&apos;s security headers file. Cloudflare
          refuses a line over 2000 characters, so this limit cannot be raised. Each project card adds
          a little to it, and each inline script on a page adds 54 characters to that page&apos;s
          line.
        </p>
        <p>
          The home page shows the first {HOME_PROJECTS} projects; all projects are on /projects. The
          limits are planned for {HOME_PROJECTS} project cards, each with a short description of
          about 200 characters, 5 tags or fewer and 2 links or fewer. A bigger card can still be
          saved; the project editor says when a card is past these.
        </p>
      </div>
    </div>
  );
}

/** The panel on /desk/settings. */
export function BuildLimits({ calledAt }: { calledAt: string | null }) {
  const read = useBuildState(calledAt);
  if (!read) return <p className="text-muted">Reading the build report…</p>;
  return <BuildLimitsView report={read.report} state={read.state} />;
}

/** In the project editor: a card past the planned size can be saved, but says so. */
export function CardSizeNotice({ data }: { data: ItemData }) {
  const notes = cardSizeNotes(data);
  if (!notes.length) return null;
  return (
    <div className="rounded-md bg-notice px-4 py-3 text-sm text-on-notice" data-testid="card-size-notice">
      <p className="font-semibold">This card is bigger than the home page limits are planned for.</p>
      <ul className="mt-1 list-disc pl-5">
        {notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
      <p className="mt-1">
        It can still be saved. With {HOME_PROJECTS} cards like it, a site build could fail; see Site limits in
        Settings.
      </p>
    </div>
  );
}

/**
 * In the Publish step: the room the last build had left, and whether a new build is in progress.
 * `readAt` is when the report was read; the next read is already scheduled by the time it shows.
 */
export function LastBuildView({
  report,
  state,
  readAt,
}: {
  report: BuildReport | null;
  state: BuildState;
  readAt?: Date;
}) {
  const note = describeLastBuild(report, state);
  return (
    <div className="mt-4 space-y-2 border-t-2 border-ink pt-4 text-sm" data-testid="last-build" data-state={note.kind} data-read-at={readAt?.toISOString()}>
      {note.progress && (
        <p className="font-semibold" data-testid="last-build-progress">
          {note.progress}
        </p>
      )}
      {note.figures && <p data-testid="last-build-figures">{note.figures}</p>}
      {note.warnings.map((warning) => (
        <p key={warning} className={WARNING} data-testid="last-build-warning">
          {warning}
        </p>
      ))}
      <p className="text-muted">{note.scope}</p>
    </div>
  );
}

/**
 * Reads the report again every 20 seconds after a publish (`calledAt` changes),
 * until the build is live or 10 minutes have passed.
 */
export function LastBuildNotice({ calledAt }: { calledAt: string | null }) {
  const read = useBuildState(calledAt, REREAD_MS);
  if (!read) return null;
  return (
    <div role="status">
      <LastBuildView report={read.report} state={read.state} readAt={read.at} />
    </div>
  );
}

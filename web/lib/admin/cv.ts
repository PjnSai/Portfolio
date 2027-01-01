// The CV manager: types, the hints the page mirrors from the API, and the
// calls. The API decides everything (api/core/cv.py, core/cv_views.py); the
// page only avoids offering what it would refuse. No address or email exists
// in the view log, so none is shown.

import { API_ORIGIN } from "@/lib/api-base";
import { type AdminApi, ApiError, describeError, type Page } from "@/lib/admin/api";

export type CvVersion = {
  id: string;
  size: number;
  sha256: string;
  created_at: string;
  /** The preview: the version visitors view in the pop-up. */
  is_live: boolean;
  /** The download: the version a copy request gives. */
  is_download: boolean;
  file: string;
};

/** What a button on a version asks for. */
export type MarkChange = "preview" | "download" | "clear-download";

export type VersionList = { versions: CvVersion[]; max_versions: number };

export type Switches = { view: boolean; request: boolean; instant_download: boolean };
export type SwitchName = keyof Switches;

type Waiting = {
  id: string;
  kind: string;
  target: Record<string, string | number | boolean>;
  state: "waiting" | "ready";
  requested_at: string;
  execute_after: string;
  expires_at: string;
};

export type SwitchState = Switches & { pending: Waiting[] };

export type ViewKind = "view" | "download";
export type ViewRow = {
  id: string;
  at: string;
  version: string;
  kind: ViewKind;
  country: string;
  user_agent: string;
};
export type DayCount = { day: string; count: number };
export type DayCounts = { days: DayCount[]; total: number };

export const SWITCHES_KIND = "cv_switches";
export const CV_ENTITY = "cv_version";
export const CV_MAX_BYTES = 2 * 1024 * 1024;

export const SWITCH_NAMES: readonly SwitchName[] = ["view", "request", "instant_download"];

export const SWITCH_LABEL: Record<SwitchName, string> = {
  view: "Viewing",
  request: "Requests",
  instant_download: "Instant download",
};

export const SWITCH_HELP: Record<SwitchName, string> = {
  view: "Visitors can open the CV in a pop-up after the human check. There is no download button in it.",
  request:
    "Visitors can ask for a copy with their email. The request lands in your inbox, marked as a CV request.",
  instant_download:
    "Anyone who passes the human check and the limits when asking also gets a link to the download version that works for a minute. You are not asked first. Needs requests on and a version marked as the download.",
};

export function switchesPayload(now: Switches, name: SwitchName, value: boolean): Switches {
  return { view: now.view, request: now.request, instant_download: now.instant_download, [name]: value };
}

const on = (value: boolean) => (value ? "on" : "off");

export function switchesLine(target: Switches): string {
  return `View: ${on(target.view)}. Request: ${on(target.request)}. Instant download: ${on(target.instant_download)}.`;
}

export function isSwitches(target: unknown): target is Switches {
  if (!target || typeof target !== "object") return false;
  const t = target as Record<string, unknown>;
  return SWITCH_NAMES.every((name) => typeof t[name] === "boolean");
}

/** The waiting switch changes, with their targets, oldest first. */
export function pendingSwitches<T extends Waiting>(pending: readonly T[]) {
  return pending
    .filter((action) => action.kind === SWITCHES_KIND && isSwitches(action.target))
    .map((action) => ({ action, target: action.target as unknown as Switches }));
}

/** A waiting deletion of this version. */
export function pendingVersionDeletion<T extends Waiting>(pending: readonly T[], id: string): T | undefined {
  return pending.find(
    (action) =>
      action.kind === "permanent_delete" && action.target.entity === CV_ENTITY && action.target.id === id,
  );
}

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isFull(versions: readonly CvVersion[], max: number): boolean {
  return versions.length >= max;
}

export const DOWNLOAD_WARNING =
  "Anyone who passes the human check can download this file straight away. Leave out anything you do not want public.";

/** Why a version cannot be deleted, naming the mark it holds, or "". */
export function deleteBlocked(version: CvVersion): string {
  if (version.is_live && version.is_download) {
    return "This version is both the preview and the download, so it cannot be deleted. Use another version as the preview, and move or stop the download, then delete this one.";
  }
  if (version.is_live) {
    return "The preview version cannot be deleted. Use another version as the preview first, then delete this one.";
  }
  if (version.is_download) {
    return "The download version cannot be deleted. Stop using it as the download, or use another version, then delete this one.";
  }
  return "";
}

/** Which marks no version holds and what visitors get because of it, or "". */
export function missingMarks(versions: readonly CvVersion[]): string {
  const noPreview = !versions.some((version) => version.is_live);
  const noDownload = !versions.some((version) => version.is_download);
  const view = "visitors cannot view a CV on the site";
  const copy = "a request for a copy reaches your inbox but gives the visitor no download link";
  if (noPreview && noDownload) return `No preview or download CV is set, so ${view}, and ${copy}.`;
  if (noPreview) return `No preview CV is set, so ${view}.`;
  if (noDownload) return `No download CV is set, so ${copy}.`;
  return "";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Where the owner's browser downloads a version, to attach it to an email. */
export function versionFileHref(id: string): string {
  return UUID.test(id) ? `${API_ORIGIN}/api/v1/admin/cv/versions/${id}/file` : "";
}

export const UPLOAD_HINT = "A PDF, up to 2 MB, with no password and no scripts. It is not made live until you choose.";

/** A quick check before sending. The API checks the file properly. */
export function checkFile(file: { name: string; size: number; type: string }): string {
  if (!/\.pdf$/i.test(file.name) || (file.type !== "" && file.type !== "application/pdf")) {
    return "Choose a PDF file.";
  }
  if (file.size === 0) return "That file is empty.";
  if (file.size > CV_MAX_BYTES) return "Use a PDF under 2 MB.";
  return "";
}

/** The API's own words for a refused upload; the general wording otherwise. */
export function uploadMessage(error: unknown): string {
  if (error instanceof ApiError) {
    const file = error.fields.file?.[0];
    if (file) return file;
    if (error.code === "cv_versions_full") return error.message;
  }
  return describeError(error);
}

export function kindText(kind: ViewKind): string {
  return kind === "download" ? "Downloaded" : "Viewed";
}

export function countryText(country: string): string {
  return country || "Unknown";
}

export function dayCountText(day: DayCount): string {
  return `${day.count} ${day.count === 1 ? "visit" : "visits"}`;
}

export function cvApi(client: AdminApi) {
  return {
    versions: () => client.get<VersionList>("/cv/versions"),
    /** Needs a fresh passkey (wrap in vital()). */
    upload: (file: File) => {
      const form = new FormData();
      form.append("file", file);
      return client.upload<CvVersion>("/cv/versions", form);
    },
    /** Make it the preview. This and the next two need a fresh passkey. */
    setLive: (id: string) => client.post<CvVersion>(`/cv/versions/${id}/live`),
    setDownload: (id: string) => client.post<CvVersion>(`/cv/versions/${id}/download`),
    clearDownload: (id: string) => client.post<CvVersion>(`/cv/versions/${id}/download/clear`),
    switches: () => client.get<SwitchState>("/cv/switches"),
    /** A vital action: fresh passkey, then 24 hours. */
    requestSwitches: (payload: Switches) =>
      client.post("/vital-actions/request", { kind: SWITCHES_KIND, payload }),
    requestDelete: (id: string) =>
      client.post("/vital-actions/request", {
        kind: "permanent_delete",
        payload: { entity: CV_ENTITY, id },
      }),
    views: (page: number) => client.get<Page<ViewRow>>("/cv/views", { page: page > 1 ? page : undefined }),
    days: () => client.get<DayCounts>("/cv/views/days"),
  };
}

export type CvApi = ReturnType<typeof cvApi>;

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "24 Nov 2026" from the API's UTC day, whatever the owner's time zone. */
export function dayText(day: string): string {
  const match = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(day);
  const month = match ? SHORT_MONTHS[Number(match[2]) - 1] : undefined;
  return match && month ? `${Number(match[3])} ${month} ${match[1]}` : day;
}

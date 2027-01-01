# Threat model

Method: STRIDE (Spoofing, Tampering, Repudiation, Information disclosure, Denial of service, Elevation of privilege). Reviewed at every phase and before each release.

Status key: **Done** (control and a test that runs in CI), **Partial** (what is missing is said), **Gap** (nothing yet, with the reason), **Planned 6D, 6E or 7** (needs staging, Cloudflare or the deploy).

## Assets

Site content, the admin session and passkey, contact messages and CV requests, the CV files (the preview and the download, both public, and any uploaded version with neither mark, which is not), deploy credentials, the audit log, and the free-tier budget.

## Trust boundaries

Internet to Cloudflare; Cloudflare to Cloud Run (web, api); api to Postgres and Redis; api to email and captcha services; GitHub Actions to Google Cloud.

## Threats by surface

| # | Surface | Main threats (STRIDE) | Controls | Status |
|---|---------|-----------------------|----------|--------|
| 1 | Public pages (home, sections, project pages) | T: stored XSS through content. I: draft or hidden content shown. D: floods. | Output encoding, sanitised Markdown, strict CSP; only published content rendered; pages cached at the edge and readable without JavaScript. | Done; edge caching Planned 7 |
| 2 | Public read API (`/api/v1`) | I: unpublished data, object ID guessing. D: database exhaustion. T: injection. | Deny by default, explicit public endpoints, random IDs, ORM only (raw SQL blocked in CI), rate limits, cached reads. | Done; edge caching Planned 7 |
| 3 | Contact form | S: bots. T: email header injection, spam links. D: message and email floods. I: enumeration by response. | Turnstile and honeypot, schema validation, length caps, per-IP and daily caps, generic responses, fails closed if a dependency is down. | Done; edge rate limits Planned 7 |
| 4 | CV view and copy request (`/api/v1/cv`, `/cv/link`, `/cv/file/<token>`, `/cv/request`; admin `/admin/cv/...`) | I: the file reached by URL guessing or a shared link; keys, ids or hashes leaked; personal data in the view log. T: a PDF carrying scripts; path traversal through a storage key. S: bots fetching or requesting. D: bandwidth and inbox floods. I: a view link used to get the fuller CV. E: switches, marks or versions changed without the owner. | No lasting public file URL; 60-second signed links, one purpose each (view inline, download as an attachment), bound by a keyed hash (no id) to the version marked for that purpose, the preview or the download, with no fallback from one to the other, one generic 404 for any bad link; download links only from a copy request that passed Turnstile and the contact limits, with the same answer for every sender; private store with its own key pattern; Turnstile, per-client hour limit and a site day cap on links; requests through the contact pipeline and its limits; view logged before the file is sent (503 if it cannot be); no address or email stored; upload checks with an active-content heuristic behind a fresh passkey; switches and deletes are vital actions; CORS for the site origin only, no credentials. | Done (phases 4C-1 and 4C-2) |
| 5 | Images and media | T: script served as an image. I: EXIF location data. | Type sniffing and re-encoding, EXIF stripping, `nosniff`, separate storage origin. | Done |
| 6 | Health and status (`/health`, `/api/v1/status`) | I: version or configuration leak. D: cheap request flood. | Fixed body with no version or dependency detail, never cached, covered by edge rate limit. | Done; edge limit Planned 7 |
| 7 | Admin sign-in | S: credential theft, session fixation. I: account enumeration. D: lock-out attack. | Passkey behind Cloudflare Access, server-side sessions with `__Host-` cookies, rotation on login, generic responses and equal timing, rate limit with cool-down. | Done; Access policy Planned 7 |
| 8 | Admin editing API | E: access without a valid session. T: CSRF, mass assignment, IDOR. R: unlogged change. | Session check on every route, CSRF token with Origin and Fetch-Metadata checks, explicit serializer fields, hash-chained audit log, fresh passkey and delay for vital actions. | Done |
| 9 | File upload (admin) | T: unsafe file type, oversized file, path traversal. D: storage exhaustion. | Allow-list of types, size cap, random file names, daily cap, fails closed. | Done |
| 10 | Database and cache | T/I: SQL injection, over-privileged login. D: free-tier compute used up. R: audit rows edited. | ORM only, separate runtime and migration logins, audit table insert-only for the runtime login, public reads served from cache. | Done; production logins and TLS Planned 7 |
| 11 | Origin and hosting | S: traffic that bypasses Cloudflare. I: verbose errors. E: container escape. | Origin lock, generic error pages, non-root read-only containers, instance cap of 2. | Containers Done; origin lock and instance cap Planned 7 |
| 12 | Build and deploy pipeline | T: malicious dependency or action, tampered image. E: stolen deploy key. | Lockfile and hash-pinned installs, actions pinned to commit hashes, audits, CodeQL, Dependabot, Workload Identity Federation (no stored keys), approval on a protected environment. | Done for CI (phase 6B section below); Workload Identity Federation and the protected environment Planned 7 |
| 13 | Admin security pages (abuse overview, alerts, access review) | I: personal data or secrets shown. T/R: an alert dismissed to hide an attack. D: alert floods, counting used to slow the site. | Counts and fixed summaries only; secrets shown as set or not; rights read live from Postgres; dismissals audited; required notices need a notifier outside the site; once-per-window alerts with a daily cap; counting never raises. | Done (phases 5-1 and 5-2) |
| 14 | Outbound calls to services (Turnstile, Cloudflare cache purge, Pages deploy hook, Cloud Storage and its token server, Resend) | I: the purge token, the storage token or the Resend key sent on to another host by a redirect (urllib copies headers, Authorization included, to the new address). S/T: an answer taken from a host the service redirected to. | Every call goes through one client (`core/outbound.py`) that treats any 3xx as a failure and makes no second request. Turnstile is then unavailable and the form refuses (503); a purge or deploy is recorded as failed; storage raises. Logs and audit entries carry the error type only, never the redirect address, its query or a token. Addresses are fixed in code or settings; no visitor-supplied URL is fetched. Tests: `test_outbound_redirects.py` (301, 302, 307 and 308 for each caller; the Location address is never requested), `test_email_notifier.py`. | Done |
| 15 | Cloudflare Access signing keys (`core/access.py`) | S: a redirect from the team's key address leading the API to trust keys from another host. | Fetched by PyJWT's key client, which refuses redirects itself: any 3xx fails, no second request is made, and the admin request is refused. The address is fixed in settings and the fetch sends no secret. Tests run the real client against a local server, so a PyJWT version that followed redirects would fail them: `test_access_keys.py` (301, 302, 307 and 308; bad key sets; one refresh for an unknown kid). | Done |
| 16 | Redirects on our own site | S/I: an open redirect used to send a visitor or the owner to a lookalike sign-in page. | No page or route reads a next, return or redirect value. The API never answers with a redirect, including for `//host`, backslash and encoded paths; the site's own navigations go only to fixed paths under the site. Tests: `test_open_redirect.py` (every route, signed in, with outside, `//host`, backslash and `javascript:` values in the query and body), `web/tests/redirects.test.ts`. | Done |

## CV abuse cases (phase 4C-1)

- A link passed to someone else works for at most 60 seconds, and stops at once when the mark it depends on moves or is taken off (the preview for a view link, the download for a download link) or its switch is turned off (viewing for a view link; request or instant download for a download link). Getting links is limited per client and per day, or by the contact limits for download links; each fetch is logged with its kind.
- A view link cannot be used as a download link or the other way round: each is signed with its own salt.
- A view link used to get the fuller CV. The preview and the download can be two files, and only the download needs a request. A link's purpose decides which mark is read, and the version holding that mark must match the keyed hash in the link, so a view link gives the preview or a 404, also when the marks move during its minute. With no download marked, a request is answered without a link and the preview is never sent instead. Test: `test_cv_marks.py`.
- The download is given without approval to anyone who passes the human check and the limits, so the file must hold only what the owner is content to make public. The desk says so beside the button that sets it, and setting it needs a fresh passkey.
- A link from another signing purpose, a changed or made-up token, or one naming a version that no longer holds the mark gets the same 404 as nonsense. The token carries a keyed hash, so it cannot be turned into a version id.
- A script hammering `/cv/link` without passing Turnstile spends only its own hourly allowance; the site's daily cap counts only visitors who passed.
- Turnstile, Redis or the database down: no link, no file, nothing stored (503).
- Header injection through the request's name or email is refused (one line only); the note is message text and never reaches a header. The site sends no email to visitors; owner notices (phase 5-3) carry none of the request.
- A blocked sender is told "received" and nothing is stored, as on the contact form. With instant download on they get the same download link as anyone else, so the answer never shows they are blocked; the download is open to anyone who passes the check, so this gives them nothing they could not get with another address. The same holds for a request flagged as spam.
- An encrypted PDF, one with script or launch actions or attached files, a renamed non-PDF and a ZIP behind a PDF header are refused before anything is stored. The check is a heuristic; the only uploader is the owner behind a passkey.
- The view log holds no address, email or free text; the country is only a two-letter code, and the user agent is cleaned and cut. Raw rows go after 90 days; only day totals stay.

## Abuse counters, alerts and access review (phase 5-1)

Routes (all need a session behind Cloudflare Access): `GET /api/v1/admin/abuse`, `GET /api/v1/admin/alerts`, `POST /api/v1/admin/alerts/<id>/seen`, `GET /api/v1/admin/access`.

- I: personal data in counts, alerts or their logs. The counts table holds a day, a kind and a number; an alert holds a kind, fixed text and times. Summaries take only numbers and values from fixed lists. Tests send real addresses, emails, message text and passkey names through every trigger and check none of them appears.
- I: secrets on the access review. It shows whether a secret is set, never its value, and no session id, token, hash or key material. A test sets every secret and checks the answer.
- I: the access review drifting from reality. The database rights are read from Postgres for every table at request time; a test compares them with `information_schema` after `grants.sql`, and another changes a grant and checks the page follows. A superuser connection is shown as a warning.
- D: counting as a way to slow the site. A count is one UPDATE on one row and never raises; if it fails, the answer is unchanged. The edge limit comes before it.
- D: flooding the owner with alerts. Threshold alerts fire once per window, do not repeat inside it, and each kind is capped at 5 a day. Held-back threshold alerts go to no notifier.
- T/R: hiding an attack by dismissing its alert. Marking seen is audited, and the database notifier never counts as telling the owner: required notices still need a notifier outside the site (log, and email from phase 5-3).
- D: a notifier failure breaking an action. The database notifier is best effort in its own savepoint; a failure is logged and counted, and the action goes ahead.
- S/E: reaching these routes without the owner. The same `admin_route` guard as every admin route (deny by default, session on each request); none of them changes access. Revoking is only through the existing routes, which the page names.
- Not covered by the app: the scopes of the pipeline identity, the Cloudflare token and the deploy hook, the Access policy, and where the recovery key is kept. They are reviewed by hand each quarter (`docs/ACCESS.md`).

## Email notices (phase 5-3)

`core.notify.ResendNotifier` emails notices to the owner through Resend.

- I: personal data or secrets in an email. Plain text built from fixed words, numbers, values from fixed lists and a short passkey name; no links, no cancel path, no message text, no address, no token. Tests push each of those through every context field and check none reaches the request. The key, headers and addresses are never logged.
- S/T: email is not authenticated end to end. Anyone can send a message that looks like a notice, and the mail providers in between can read it. A notice only tells the owner to look in the admin; it never carries a link or a way to act, so a forged one cannot lead to anything but a visit to the admin by the owner's usual route.
- D: Resend or the owner's mail provider down. Required notices then fail and vital actions, new passkeys and recovery are refused. Accepted: an action the owner cannot hear about is worse than a delay. Alerts that are not required still reach the admin and the log.
- D: notices landing in spam. SPF and DKIM for the sending domain are set up in Phase 7 and checked once with a test notice. Delivery to the inbox is not checked by the app.
- D: an alert storm using up the provider's daily limit. Alert emails share a budget of 20 a UTC day; required notices are never counted, so the rest of the free plan's 100 a day stays for them.
- I: the owner's address leaking from the repo. It is a secret setting (`NOTICE_EMAIL_TO`), never in code, docs or `.env.example`.
- E/S: a stolen Resend key. It can only send from the site's domain; it is in Secret Manager and rotated as in `docs/ACCESS.md`. Local mode refuses to start with any Resend setting present.

## Local development mode (phase L)

`api/devmode` stands in for Cloudflare Access on the owner's PC (docs/LOCAL-DEV.md).

- E/S: the stand-in gate reaching production. It is a separate launcher that production code never imports (checked by a test that parses `config/` and `core/`, and by one that imports `config.wsgi` in a fresh process). `.dockerignore` leaves it out of the image, and the Dockerfile copies only `config` and `core`. The real check is unchanged and refuses the dev token with the real key lookup, so the patch exists only inside a running launcher.
- E/S: the launcher run against production data. Before Django starts and again after, it refuses when the database name does not end in `_dev`, the database or Redis is not on loopback, the bind is not 127.0.0.1, or production values are present (Cloudflare purge token or zone, the Pages deploy hook, Cloud Storage buckets, the Resend key and notice addresses or the Resend notifier, a real Turnstile secret, a non-local site origin, Cloud Run's variables). Anything it cannot check is a refusal. The seed, reset and drop commands also refuse, on their own, a database not ending in `_dev`.
- S: someone on the local network using the stand-in gate. The server binds to 127.0.0.1 only, and the wrapper adds a token only for a loopback client and always drops one the client sent.
- I: real data in the dev database. The seed writes SAMPLE text only, checked by tests and the privacy scan; senders are at example.com.
- Residual risk: someone runs the launcher on a machine where a production database is reachable through a loopback tunnel, after renaming that database to end in `_dev`, with none of the production values in the environment. That takes deliberate work on a database that should not have that name. The live site's own Access policy, passkeys and least-privilege role are untouched, and the launcher never contacts the live site.

## Code hardening (phase 6A)

- E/D: a stolen session, or a fault, filling the account with passkeys. At most five passkeys (`ADMIN_MAX_PASSKEYS`). Adding one is refused with 409 at the request, before a wait starts or a notice is sent, and checked again at the registration options and inside the run, since another could be added during the wait. Removing one frees a place at once. Tests: `test_passkey_cap.py`.
- S/E: a deployment that runs the contact form without a real bot check. With `K_SERVICE` set (Cloud Run), the settings refuse to load with an empty Turnstile secret, any of Cloudflare's test secrets (matched by shape), or any verifier but `CloudflareVerifier`, so the revision never takes traffic. The error names the setting, never the value. A Cloud Run job (no `K_SERVICE`) is not checked; it serves no forms. Tests: `test_production_settings.py`.
- I: a Pages build that publishes a privacy notice with no data-request address. The build fails when `CF_PAGES` is set and `NEXT_PUBLIC_PRIVACY_EMAIL` is empty, as it already did without the site origin; Pages keeps the last good build. Tests: `web/tests/privacy.test.tsx`, `web/tests/seo.test.ts`, CI step "Builds fail without a usable site".
- D: the free database sleeping after five idle minutes. Connections have a 10-second timeout and one retry; a second failure is raised as before, so the admin and both forms answer 503 and store nothing (fail closed). Worst case about 20 seconds, inside the server's 30-second timeout. Tests: `test_database_wakeup.py`. Checking it after a real idle period needs staging (6D).
- D/I: the warm-up request. When the contact form's code loads, one GET to `/api/v1/cv` with no credentials, no referrer and no cache wakes the API and the database; its answer and any failure are ignored. It sends nothing about the visitor, needs no CSP change and counts once against the public limit. Tests: `web/tests/contact.test.ts`.
- T: DOM script injection without Trusted Types. The directive stays off: the bundler's chunk loader can only be met with a `default` policy that passes script URLs through, which would make the header say more than it enforces (findings in `docs/DECISIONS.md`, Phase 6A). The page CSP still allows scripts only from the site or by hash, with no `unsafe-inline` or `unsafe-eval`; React escapes text, Markdown is rendered from an allow-list, and no code uses `innerHTML` on content. Look again when the bundler can name a policy.

## The pipeline as an attack surface (phase 6B)

Surface: the workflows in `.github/workflows` (`ci.yml`, `codeql.yml`, `matrix.yml`), the scripts in `.github/scripts`, Dependabot pull requests, and the images and tools the jobs pull.

- E: a job with more rights than it needs. Every workflow defaults to `contents: read`; the CodeQL job adds `security-events: write`; only `attest` has `id-token: write` and `attestations: write`, and it runs on pushes to `main` only, after `web`, `e2e` and `images` pass, never on a pull request. Every checkout uses `persist-credentials: false`, so the token is not left in the working copy.
- T: a moved tag or a taken-over action. Every `uses:` is pinned to a full commit SHA and the `pins` job (`.github/scripts/check-pins.sh`) fails on a tag, branch or short SHA. Service images (Postgres, Redis), tool images (gitleaks, Trivy, KICS) and the runtime base images are pinned by digest; updating them is by hand. Trivy runs from its pinned image, not its action, whose tags were taken over in March 2026.
- T: a Dependabot pull request. It runs every required check, and the `pins` job fails it if a bump leaves a tag instead of a full SHA. It is merged by the owner only.
- I: a secret committed by mistake. gitleaks scans the full history on every pull request and push; one finding is allowed by fingerprint (a test file name), so a real secret elsewhere still fails.
- T: a vulnerable or tampered image. Trivy fails on HIGH or CRITICAL findings that have a fix, scans both Dockerfiles, and checks licences against an allow list; KICS scans `docker-compose.yml` with no network and fails on MEDIUM and above. CycloneDX SBOMs of both images, with build provenance signed on `main`.
- E: the Docker socket given to Trivy. Socket access is close to root on the runner; accepted because the image is pinned by digest and the job has `contents: read` only.
- T: a fix released for a base image. When `images` turns red with no code change, a fix has landed upstream; rebuild on the new base. HIGH findings with no fix released remain (web 2, API 54 at the 6B scan) and do not fail the job.
- D/I: tests skipped where they cannot run. The owner-page browser tests are skipped in WebKit on Linux, where the Secure `__Host-` cookie is refused over plain http in the test servers. Chromium and Firefox in CI and WebKit on Windows still run them; WebKit over HTTPS on staging is 6D.

## Residual risks the owner has accepted

Taken from `docs/DECISIONS.md`.

- Counting abuse is one small UPDATE per refusal; under a flood these queue on one row's lock. The edge limit comes first (Phase 5-1).
- Notice emails are not authenticated end to end and can be forged; a notice carries no link or way to act (Phase 5-3).
- If Resend or the owner's mail provider is down, vital actions, new passkeys and recovery are refused until it is back (Phase 5-3).
- A blocked sender, or a request flagged as spam, still gets the CV download link when instant download is on, so the answer never shows they were caught (Phase 4C-1).
- The PDF active-content check is a heuristic; the only uploader is the owner behind a passkey (Phase 4C-1).
- The spam word list is short and a real message sent twice in a day is quarantined; the owner reviews the spam tab and can use Not spam (Phase 4A).
- Hold for review and domain blocking are not built (Phase 4B-3b).
- Trusted Types are off (Phase 6A).
- The Trivy step mounts the Docker socket (Phase 6B).
- LGPL-3.0 libraries (psycopg, the libvips binaries) are used unmodified (Phase 6B, checked 2026-11-30).
- Owner-page browser tests are not run in WebKit on Linux in CI (Phase 6B).
- Image findings with no fix released remain until upstream fixes them (Phase 6B).
- Local mode: someone could point the launcher at a production database through a loopback tunnel after renaming it to end in `_dev` (Phase L, above).

## Out of scope

Visitor accounts (there are none), and compromise of the GitHub, Cloudflare or Google Cloud accounts themselves beyond the separate-account and MFA measures in the design.

# Release checklist

## Required status checks

The ruleset for `main` is on. It holds these settings:

In GitHub, Settings, Branches, the rule for `main`: require a pull request,
require status checks to pass, require branches to be up to date, and mark
these checks required (names exactly as GitHub shows them):

Workflow CI (`.github/workflows/ci.yml`):

- `pins`
- `web`
- `e2e`
- `lighthouse`
- `api`
- `pip-audit`
- `secrets`
- `images`

Workflow CodeQL (`.github/workflows/codeql.yml`):

- `analyse (javascript-typescript)`
- `analyse (python)`
- `analyse (actions)`

Not marked required, and why:

- `attest` runs on pushes to `main` only, after the merge, so it never runs on
  a pull request.
- `matrix (chromium)`, `matrix (firefox)` and `matrix (webkit)` run nightly, by
  hand, and on pull requests that change `matrix.yml`. A required check that
  does not run on a pull request blocks it for good, so the matrix gates the
  release through the deploy workflow instead (`workflow_call`, Phase 7), and a
  failed nightly run is fixed before the next release.

GitHub only offers a check for selection once it has run on the repository,
so mark these after the first pull request that runs them.

## Manual sign-off before release

Signed off in the release pull request. Each line says what to do, how to check
it, and what it needs: **now** (can be done today), **6D** (staging and its
checks, including the Cloudflare ones), **6E** (rehearsals on staging) or
**7** (the production deploy).
Nothing here is ticked until it has been done for the release in question.

- [ ] Threat model reviewed and current. How: read `docs/THREAT-MODEL.md` against the changes since the last release; every surface has a status and no "Planned" item is due. Needs: now, again before 7.
- [ ] OWASP map complete. How: every row in `docs/OWASP-MAP.md` has one status word, and `node .github/scripts/check-doc-refs.mjs` passes. Needs: now; deploy-part rows close in 6D and 7.
- [ ] Access review done, no stray credentials. How: the admin's Access review page, plus the quarterly steps in `docs/ACCESS.md` for the pipeline identity, the Cloudflare token, the deploy hook and the recovery key. Needs: 7.
- [ ] Secrets rotated and none in the repository. How: new random production values in Secret Manager; the `secrets` job (gitleaks over the full history) green. Needs: 7.
- [ ] Backup restored into a scratch database. How: restore the latest export (and a Neon point-in-time copy) into a throwaway database, run the migrations check and read a few rows through the admin. Needs: 6E.
- [ ] Recovery key tested. How: on staging, sign in with the recovery key; every passkey and session is replaced and the alert reaches the owner. Needs: 6E.
- [ ] Cloudflare rules and origin lock verified from outside. How: from a network outside Cloudflare, call the API host directly and through Cloudflare; WAF and rate-limit rules answer as set. Needs: 6D.
- [ ] The `*.run.app` address refuses direct traffic. How: request `/api/v1/status` on the `run.app` URL from outside; it must be refused. Needs: 6D.
- [ ] Privacy notice accurate. How: read the Privacy page against what is stored, for how long and why; the data-request address is set. Needs: now, again in 7 once the address is set.
- [ ] Rollback rehearsed. How: deploy a revision, roll back to the previous Cloud Run revision and redeploy Pages from the last good build; the site and admin still work. Needs: 6E.
- [ ] Four manual passes: keyboard only, NVDA screen reader, 200% zoom, and one real phone, on the public pages and the admin. How: note the date, browser and any fault in the pull request. Needs: 6D.
- [ ] Owner-page browser tests in WebKit over HTTPS. How: run the 15 owner-page tests in WebKit against staging over HTTPS; if they pass, remove the WebKit-on-Linux skip from `web/matrix/inbox.spec.ts`, `web/matrix/cv.spec.ts` and `web/matrix/security.spec.ts`. Needs: 6D.
- [ ] The CV block at desktop width, by eye. How: open the home page at 1280 and 1920 px with a long CV date; the block keeps clear of the section pager. Needs: now.
- [ ] Dependabot bumps stay pinned. How: every merged Dependabot pull request keeps actions pinned to full commit SHAs (the `pins` job fails otherwise) and images pinned by digest. Needs: now, at every bump.
- [ ] `images` red with no code change. How: treat it as a base-image fix released upstream; rebuild on the new base and rerun the scan before release. Needs: now, whenever it happens.
- [ ] The production environment requires this sign-off. How: the deploy workflow's protected environment needs approval after this list is complete. Needs: 7.

## Privacy and legal

Signed off in the release pull request, like the list above. Needs: 7.

- [ ] Privacy page states where data is stored. How: it says contact messages, CV requests, images and the CV are stored in the United States, names the safeguard (the UK Extension to the EU-US Data Privacy Framework) and lists each provider that holds personal data.
- [ ] Each provider checked on the Data Privacy Framework list. How: search each provider on the official Data Privacy Framework list and confirm it is active and covers the UK Extension; note the date checked.
- [ ] ICO data protection fee self-assessment done. How: complete the ICO's fee self-assessment and record the result (fee due or exempt) and the date.
- [ ] Complaints contact and handling on the Privacy page. How: the page says how to complain, how a complaint is handled and that a complaint can also go to the ICO.
- [ ] Breach steps written down. How: a breach log exists, and the steps for deciding whether to report and reporting to the ICO within 72 hours of becoming aware are written down.
- [ ] Only strictly necessary cookies. How: check the cookies set on the public pages and /desk in the browser; each is strictly necessary, so no consent banner is needed.

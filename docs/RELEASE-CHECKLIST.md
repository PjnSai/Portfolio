# Release checklist

## Required status checks

In GitHub, Settings, Branches, the rule for `main`: require a pull request,
require status checks to pass, require branches to be up to date, and mark
these checks required (names exactly as GitHub shows them):

Workflow CI (`.github/workflows/ci.yml`):

- `pins`
- `web`
- `lighthouse`
- `api`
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

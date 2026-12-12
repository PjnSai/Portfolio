# Portfolio site

My personal portfolio website, with a private admin area I use to run it. Visitors can browse my projects, read case studies, view my CV and get in touch. I built it to learn how a small web app is made secure and tested properly from the start, not just to show my projects.

The site is not live yet. Deployment is the next step.

## What it does

**For visitors**
- Home page with my intro, projects, experience, education and skills
- A project list and a case study page for each project
- A CV preview in a pop-up, plus a request form for a copy
- A contact form
- Light and dark themes and a choice of colour palettes
- Works without JavaScript, and respects reduced-motion settings

**For me (the admin area at `/desk`)**
- Edit sections, projects and settings, then publish to rebuild the site
- Upload images and CV versions
- Read messages, mark spam, keep contacts and block senders
- See abuse counts, security alerts, the audit log and who has access

## Tech stack

| Part | Tools |
|---|---|
| Public site and admin | Next.js 16 (static export), React 19, TypeScript, Tailwind CSS 4 |
| API | Python 3.12, Django 5.2, Django REST Framework, Gunicorn |
| Data | PostgreSQL, Redis |
| Hosting (planned) | Cloudflare Pages for the site, Google Cloud Run for the API, Neon for Postgres, Cloud Storage for files |
| Testing | pytest, Vitest, Playwright, axe-core, Lighthouse CI |
| CI | GitHub Actions, CodeQL, gitleaks, Trivy, KICS, Dependabot |
| Local setup | Docker Compose, PowerShell scripts |

## Security

The admin area has no passwords. Signing in needs a passkey, and Cloudflare Access sits in front of it. Other things I built in:

- Server-side sessions with short timeouts and CSRF checks
- Risky actions (adding a passkey, deleting data for good, changing the CV) need a second passkey check and a 24-hour wait, and send me a notice
- A tamper-evident audit log the app can add to but never edit
- A strict Content Security Policy on every page, with no inline scripts unless their hash is listed
- The contact form uses Cloudflare Turnstile, a honeypot, a spam score, rate limits and a blocklist
- Messages and logs are deleted on a schedule, and email addresses are stored as keyed hashes where possible
- The database login the app uses can only do what it needs

The details are in [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md), [docs/OWASP-MAP.md](docs/OWASP-MAP.md) (each OWASP Top 10 item mapped to its control and its test) and [SECURITY.md](SECURITY.md).

## Testing

- About 6,000 API tests (pytest, against a real Postgres and Redis)
- About 1,300 web unit tests (Vitest)
- About 540 end-to-end browser tests (Playwright)
- A browser matrix in Chromium, Firefox and WebKit at six screen widths, with light and dark themes, reduced motion and no JavaScript
- Accessibility checks with axe-core, and Lighthouse scores of at least 95 in every category

Tests must fail only when something is really wrong. I don't use retries or longer timeouts to hide flaky tests; I find the cause and fix it. The one exception I could not fix is written up in [docs/DECISIONS.md](docs/DECISIONS.md) (a Firefox and Playwright page-load problem).

## CI

Every pull request runs linting, strict type checks, all the tests, CodeQL, a secret scan over the full history, `npm audit`, `pip-audit`, a container scan, a licence check and a check that every GitHub Action is pinned to a commit. Dependencies are pinned by lockfile and hash, images by digest. Builds on `main` get a software bill of materials and signed provenance.

## Running it locally

On Windows with Docker Desktop, Python 3.12 and Node.js 24:

```powershell
.\scripts\dev.ps1 start
```

This starts the API and the site with sample content at http://localhost:3000. Full steps, including your first local passkey and how to run the tests, are in [docs/LOCAL-DEV.md](docs/LOCAL-DEV.md).

## Repository layout

```
api/       Django API, migrations, database grants and tests
web/       Next.js site and admin, unit, end-to-end and matrix tests
scripts/   Local development scripts
tools/     Lighthouse CI
docs/      Decisions, threat model, OWASP map, access and release checklists
.github/   CI workflows and their helper scripts
```

## Documents

- [docs/DECISIONS.md](docs/DECISIONS.md): what I chose and why
- [docs/THREAT-MODEL.md](docs/THREAT-MODEL.md): what is protected and from whom
- [docs/OWASP-MAP.md](docs/OWASP-MAP.md): OWASP Top 10 controls and tests
- [docs/SECURITY-NOTES.md](docs/SECURITY-NOTES.md): how the admin area is protected and run
- [docs/ACCESS.md](docs/ACCESS.md): every credential and how to revoke it
- [docs/RELEASE-CHECKLIST.md](docs/RELEASE-CHECKLIST.md): checks before each release
- [docs/LOCAL-DEV.md](docs/LOCAL-DEV.md): running it on your own PC

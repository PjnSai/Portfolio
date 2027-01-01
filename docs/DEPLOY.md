# Deploy guide

Plain steps for setting up and deploying the site. Values in angle brackets,
such as `<PROJECT_ID>`, are placeholders: put in your own value and never
commit the real one here.

## 0 Before you start

**Accounts, each with two-factor sign-in turned on:**

- Google (Google Cloud project and billing account).
- GitHub (the repository, Actions and the `infra` environment).
- Cloudflare (Pages, the Worker, WAF and Access; set up in later sections).

Turn on two-factor sign-in before anything else is created, and keep the
backup codes offline.

**Tools:**

- A browser, for the Google Cloud console, GitHub and Cloudflare.
- Google Cloud Shell, which already has `gcloud`. Every Google command in
  this guide runs there.
- Git, to work on a branch and open pull requests.
- Terraform is not installed on your own computer. Plans and applies run
  only in GitHub Actions (section 2).

**What can cost money:**

- Google Cloud is the only account with a card on it. Everything there is
  meant to stay inside the free tier, and the safety net in section 1 stops
  billing if it does not.
- The domain, later, when the site goes live (a yearly fee at the
  registrar's price).
- Everything else (Cloudflare, Neon, Redis, backup storage) is on a free plan
  with no card.

## 1 Google Cloud safety net

The safety net is a budget that sends its alerts to Pub/Sub, where a function
called `stop-billing` turns billing off for the project. It is made by hand
and is not in Terraform.

### 1.1 Budget

In the console, Billing, Budgets and alerts, create a budget:

- Scope: the project `<PROJECT_ID>`. If the project picker will not tick,
  "All projects" is the same thing while this is the only project on the
  billing account; check the scope again if another project is ever linked.
- Period: monthly. Amount: £3.
- Credits: count only free-tier usage; leave out every other credit
  (promotions, discounts), so spend is not hidden by them.
- Alert thresholds: 50%, 90% and 100% of actual spend.
- Actions: alerts only (email to the billing admins), plus connect the
  Pub/Sub topic from 1.2.

Budget alerts arrive hours after the spend, so a small overspend is still
possible. That is why the amount is low.

### 1.2 Pub/Sub topic

```sh
gcloud pubsub topics create billing-alerts-topic --project=<PROJECT_ID>
```

Then pick this topic in the budget's "Connect a Pub/Sub topic" setting.

### 1.3 Kill-switch function and its account

The function `stop-billing` runs as the service account `kill-switch` and is
triggered by messages on `billing-alerts-topic`. When a message says the cost
has reached the budget (cost at or above the budget amount), it unlinks the
billing account from the project. A message it cannot read does nothing.

It is a second-generation Cloud Function in us-east1: Python 3.12, at most one
instance, 256 MiB, no public callers, no retries (the budget sends repeated
messages, so a later one tries again). Two settings control it: `SIMULATE`
(`true` only logs what it would do) and `TARGET_PROJECT` (the project to
unlink).
The source is in `kill-switch/` (`main.py` and `requirements.txt`); the
project is never written in the code.

The account has two roles on the project and one on the function:

```sh
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:kill-switch@<PROJECT_ID>.iam.gserviceaccount.com" \
  --role="roles/billing.projectManager" --condition=None
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:kill-switch@<PROJECT_ID>.iam.gserviceaccount.com" \
  --role="roles/browser" --condition=None
gcloud run services add-iam-policy-binding stop-billing \
  --project=<PROJECT_ID> --region=us-east1 \
  --member="serviceAccount:kill-switch@<PROJECT_ID>.iam.gserviceaccount.com" \
  --role="roles/run.invoker"
```

`billing.projectManager` lets it unlink billing from this project only, and
`browser` lets it read the project's billing link (without it the read is
refused). `run.invoker` on the function is needed because Pub/Sub delivers
the alert as this account; without it the delivery is refused. No role on
the billing account is needed. It has no other access.

The function's images are kept in the Artifact Registry repository
`gcf-artifacts`, which Cloud Functions made. Terraform manages only its
clean-up policy (section 2).

### 1.4 How it was tested

Tested on 14 December 2026, before any service was deployed, in three
stages. Test messages were sent with `gcloud pubsub topics publish`, with a
JSON body such as `{"costAmount": 5, "budgetAmount": 3}`.

1. Simulate mode on the real topic: an over-budget message logged "Billing
   disabled. (Simulated)", an under-budget one logged that spend was under
   the budget, and an unreadable one did nothing. Billing stayed linked.
2. The real path on a throwaway project with its own topic and its own copy
   of the function, simulate off: the over-budget message unlinked billing
   from the throwaway project (the log said billing was disabled, and the
   project showed billing off). This proved the two project roles are
   enough. The throwaway project, topic and function were then deleted.
3. The live function, simulate off: an under-budget message reached it and
   did nothing, and real budget messages from Google (cost 0, budget 3)
   were in its log, so budget, topic and function work end to end.

**Never publish an over-budget test message to the live topic.** With
simulate off, the function turns billing off at once and everything in
section 1.5 stops.

### 1.5 What stops when it fires

With billing unlinked, every Google Cloud service in the project stops,
free-tier use included:

- The API on Cloud Run stops answering. The static pages on Cloudflare keep
  working; the contact form, CV requests and /desk do not.
- Cloud Storage, Secret Manager, Artifact Registry and Cloud Scheduler stop,
  so scheduled clean-up jobs do not run.
- Terraform plans and applies fail (the state bucket cannot be read).
- Google may delete the project's resources if billing stays off for a long
  time, which is why backups are kept outside Google.

Things outside Google keep running: Cloudflare, Neon, Redis and the nightly
backup workflow in GitHub Actions.

### 1.6 Relinking billing

1. Find the cause first, in Billing, Reports, by service and SKU. Fix it
   (for example lower the instance limit or block the traffic) before going
   on.
2. Budget alerts keep coming for the rest of the month. If spend is still at
   or over the budget, the function will unlink billing again at the next
   alert. Either wait for the next month or raise the budget for now and
   lower it again on the 1st.
3. Relink:

   ```sh
   gcloud billing projects link <PROJECT_ID> --billing-account=<BILLING_ACCOUNT_ID>
   ```

4. Check that the API answers again and that the Cloud Run services, secrets
   and images are all still there.

## 2 Terraform base

Terraform manages the Google Cloud resources in `terraform/`: the image
repository and its clean-up policy, the clean-up policy on `gcf-artifacts`,
the runtime service accounts and the secret containers. The pieces it needs
in order to run are made by hand once, in Cloud Shell, below.

### 2.1 Why these pieces are not in Terraform

The apply account must not manage its own permissions. If the sign-in pool,
the Terraform accounts or their roles were in Terraform, a change merged to
`main` could widen the apply account's own access. Keeping them outside
means an apply can do only what its fixed roles allow, and a pull request
can only read (the plan account is read-only). The same goes for the safety
net in section 1.

### 2.2 APIs

```sh
gcloud services enable \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  iam.googleapis.com \
  iamcredentials.googleapis.com \
  sts.googleapis.com \
  cloudresourcemanager.googleapis.com \
  storage.googleapis.com \
  --project=<PROJECT_ID>
```

### 2.3 State bucket

A private, versioned bucket in us-east1:

```sh
gcloud storage buckets create gs://<TF_STATE_BUCKET> \
  --project=<PROJECT_ID> \
  --location=us-east1 \
  --uniform-bucket-level-access \
  --public-access-prevention
gcloud storage buckets update gs://<TF_STATE_BUCKET> --versioning
```

Keep only the five most recent old versions of each state file. Save this as
`lifecycle.json`:

```json
{"rule": [{"action": {"type": "Delete"}, "condition": {"isLive": false, "numNewerVersions": 5}}]}
```

```sh
gcloud storage buckets update gs://<TF_STATE_BUCKET> --lifecycle-file=lifecycle.json
```

**First run only: an empty state.** The plan account can only read the
bucket, so the first plan in CI fails while the bucket is empty: the first
`terraform init` has to write the lock and an empty state. Do this once, in
Cloud Shell, with a Terraform binary checked as in section 2.9:

```sh
mkdir /tmp/tf-first && cd /tmp/tf-first
cat > main.tf <<'EOF'
terraform {
  backend "gcs" {
    bucket = "<TF_STATE_BUCKET>"
    prefix = "portfolio"
  }
}
EOF
terraform init
gcloud storage ls gs://<TF_STATE_BUCKET>/portfolio/
cd ~ && rm -rf /tmp/tf-first
```

The list should show `default.tfstate`. This is never needed again for this
prefix.

### 2.4 Keyless GitHub sign-in

Look up the repository's numeric IDs. They do not change if the repository
or the owner is renamed, unlike the names:

```sh
curl -s https://api.github.com/repos/<OWNER>/<REPO> | grep -E '"id"' | head -2
```

The first `id` is the repository ID, the second the owner ID.

Create the pool and the provider. The condition lets in tokens from this
repository only, by its numeric IDs. A deleted and recreated repository, or
another one given the same name, has a new ID and is refused here:

```sh
gcloud iam workload-identity-pools create github \
  --project=<PROJECT_ID> --location=global \
  --display-name="GitHub Actions"

gcloud iam workload-identity-pools providers create-oidc github-actions \
  --project=<PROJECT_ID> --location=global \
  --workload-identity-pool=github \
  --display-name="GitHub Actions" \
  --issuer-uri="https://token.actions.githubusercontent.com" \
  --attribute-mapping="google.subject=assertion.sub,attribute.repository=assertion.repository" \
  --attribute-condition="assertion.repository_id == '<REPO_ID>' && assertion.repository_owner_id == '<OWNER_ID>'"
```

Get the project number (needed below) and the provider path (a repository
variable):

```sh
gcloud projects describe <PROJECT_ID> --format='value(projectNumber)'
gcloud iam workload-identity-pools providers describe github-actions \
  --project=<PROJECT_ID> --location=global \
  --workload-identity-pool=github --format='value(name)'
```

### 2.5 The two Terraform accounts

**Plan account** (read-only, usable from any workflow in this repository):

```sh
gcloud iam service-accounts create <PLAN_SA_NAME> \
  --project=<PROJECT_ID> --display-name="Terraform plan (read-only)"

PLAN_SA=<PLAN_SA_NAME>@<PROJECT_ID>.iam.gserviceaccount.com

gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:$PLAN_SA" --role="roles/viewer" --condition=None
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:$PLAN_SA" --role="roles/iam.securityReviewer" --condition=None
gcloud storage buckets add-iam-policy-binding gs://<TF_STATE_BUCKET> \
  --member="serviceAccount:$PLAN_SA" --role="roles/storage.objectViewer"

gcloud iam service-accounts add-iam-policy-binding $PLAN_SA \
  --project=<PROJECT_ID> --role="roles/iam.workloadIdentityUser" \
  --member="principalSet://iam.googleapis.com/projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github/attribute.repository/<OWNER>/<REPO>"
```

**Apply account** (usable only from the `infra` environment):

```sh
gcloud iam service-accounts create <APPLY_SA_NAME> \
  --project=<PROJECT_ID> --display-name="Terraform apply"

APPLY_SA=<APPLY_SA_NAME>@<PROJECT_ID>.iam.gserviceaccount.com

for role in roles/artifactregistry.admin roles/secretmanager.admin roles/iam.serviceAccountAdmin; do
  gcloud projects add-iam-policy-binding <PROJECT_ID> \
    --member="serviceAccount:$APPLY_SA" --role="$role" --condition=None
done
gcloud storage buckets add-iam-policy-binding gs://<TF_STATE_BUCKET> \
  --member="serviceAccount:$APPLY_SA" --role="roles/storage.objectUser"

cat > limited-grants.yaml <<'EOF'
title: limited-grants
description: Grant runtime roles only
expression: >-
  api.getAttribute('iam.googleapis.com/modifiedGrantsByRole', []).hasOnly(['roles/run.invoker', 'roles/secretmanager.secretAccessor', 'roles/artifactregistry.reader', 'roles/artifactregistry.writer'])
EOF
gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:$APPLY_SA" --role="roles/resourcemanager.projectIamAdmin" \
  --condition-from-file=limited-grants.yaml

gcloud iam service-accounts add-iam-policy-binding $APPLY_SA \
  --project=<PROJECT_ID> --role="roles/iam.workloadIdentityUser" \
  --member="principal://iam.googleapis.com/projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github/subject/<SUBJECT_PREFIX>:environment:infra"
```

The condition is read from a file because its expression contains commas,
which `--condition=` would split. Once the project has a conditional grant,
every other project grant needs `--condition=None` (as above), or gcloud
asks which condition to use.

The condition on `projectIamAdmin` means the apply account can grant or
remove only those four roles on the project, never an owner or admin role.
Its sign-in binding names the `infra` environment, so a job without that
environment cannot act as it.

`<SUBJECT_PREFIX>` depends on how the repository formats the subject of its
GitHub tokens. Check it with:

```sh
curl -s https://api.github.com/repos/<OWNER>/<REPO>/actions/oidc/customization/sub
```

If `use_immutable_subject` is `true` (as it is for this repository), the
subject carries the numeric IDs and the prefix is
`repo:<OWNER>@<OWNER_ID>/<REPO>@<REPO_ID>`. Otherwise it is
`repo:<OWNER>/<REPO>`. A binding in the wrong format makes sign-in fail with
"Permission 'iam.serviceAccounts.getAccessToken' denied". Every later
binding to an environment (the staging and production deploys) uses the
same format. The plan account is bound on the repository name attribute,
not the subject, so it is not affected.

### 2.6 The `infra` environment

In GitHub, Settings, Environments, New environment `infra`:

- Required reviewers: yourself. Every apply waits for your approval.
- Deployment branches and tags: selected branches only, `main`.
- No environment secrets or variables.

### 2.7 Repository variables

In GitHub, Settings, Secrets and variables, Actions, Variables (variables,
not secrets; none of these is secret):

| Name | Value |
| --- | --- |
| `GCP_PROJECT_ID` | `<PROJECT_ID>` |
| `TF_STATE_BUCKET` | `<TF_STATE_BUCKET>` (name only, no `gs://`) |
| `GCP_WIF_PROVIDER` | `projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github/providers/github-actions` |
| `TF_PLAN_SA` | the plan account's email |
| `TF_APPLY_SA` | the apply account's email |

The repository is public, so these values show in the workflow logs and the
plan summary. They are identifiers, not credentials.

### 2.8 How plan and apply run

The workflow `.github/workflows/infra.yml` runs when `terraform/` or the
workflow changes.

- **Plan**, on pull requests from this repository (not forks or Dependabot),
  on pushes to `main` and by hand: a Trivy scan of `terraform/` (fails on
  HIGH or CRITICAL), install of the pinned Terraform with its checksum
  checked, `fmt -check`, sign-in as the plan account, `init` with the lock
  file read-only, `validate`, and `plan` without a state lock. The plan text
  goes to the job summary. Read it in the pull request before merging.
- **Apply**, only after a push to `main` or a manual run from `main`: waits
  for your approval in the `infra` environment, signs in as the apply
  account, plans again with the state lock on, saves that plan and applies
  exactly it.

Read the plan in the approval request before approving. Any line saying a
resource "must be replaced" or "will be destroyed" needs a reason first.

### 2.9 Pinned versions and how they were checked

Terraform 1.17.2 and the Google provider 8.11.0 are pinned exactly. Both were
checked in Cloud Shell before use:

1. Download the release's `SHA256SUMS` file and its signature from
   `releases.hashicorp.com` (`terraform/1.17.2/` and
   `terraform-provider-google/8.11.0/`).
2. Import HashiCorp's public key and compare its fingerprint with the one on
   HashiCorp's security page.
3. `gpg --verify` the signature on `SHA256SUMS`; it must say "Good signature"
   from that key.
4. Check the zip with `sha256sum -c` against `SHA256SUMS`.
5. Check the release was published before 5 December 2026, the day of the
   CI incident in HashiCorp's bulletin.

The Terraform zip's SHA-256 is written into
`.github/scripts/install-terraform.sh`, and the lock file
`terraform/.terraform.lock.hcl` holds the provider's checksums.

**Changing a version later:**

1. Read HashiCorp's security bulletins for anything about the new release
   or its signing key.
2. Check the new release as above.
3. Change `required_version` or the provider `version` in
   `terraform/versions.tf`, and for Terraform the version and hash in
   `install-terraform.sh`.
4. In Cloud Shell, with the checked Terraform, refresh the lock file:
   `terraform init -backend=false -upgrade` then
   `terraform providers lock -platform=linux_amd64`.
5. Open a pull request and read the plan. It should show no changes caused
   by the version alone.

Dependabot does not update Terraform; versions are changed only this way.

## 3 Neon databases

Two Neon projects on the Free plan, with no card: `portfolio-live` for the
site and `portfolio-staging` for tests. They are separate projects, not
branches of one, because Neon's free compute (100 CU-hours a month) and
storage (1 GB) are counted per project: load tests on staging cannot use up
the live site's hours, and a staging login can never reach live data. Limits
that matter are recorded in `docs/DECISIONS.md` (Free tiers for the deploy).

### 3.1 Account

Turn on two-factor sign-in for the Neon account, or for the Google or GitHub
account used to sign in to Neon. No card is added; if a step asks for one,
stop.

### 3.2 The two projects

Do this twice, first with the name `portfolio-live`, then `portfolio-staging`:

1. New project, with that name.
2. Postgres version: 18.
3. Cloud provider AWS, region US East 1 (N. Virginia), next to Cloud Run in
   `us-east1`.
4. Database name `portfolio`, if the form asks for one. If it does not, the
   default `neondb` stays; the name is only part of the connection address.
5. Leave every optional extra off (Neon Auth, the Data API and anything else
   offered).

Neon never changes a project's major Postgres version. A later move to a
newer one means a new project and a restore from backup (section 8).

### 3.3 Compute size

On each project: Branches, the default branch, its compute, Edit. Set the
minimum and the maximum both to 0.25 CU. Sleeping after 5 minutes idle is
fixed on the Free plan; keep it.

100 CU-hours at 0.25 CU is about 400 awake hours a month, so nothing may wake
the database on a timer: `/health` and uptime checks never touch it. Do not
create extra branches; each branch's compute uses the same hours.

### 3.4 Roles

The login Neon creates with the project (shown under Connect on the project
dashboard; Neon names it after the database, so `portfolio_owner`) is an
administrator: it is a member of `neon_superuser`. It is used only for setup
from Cloud Shell, never by the API, a job or a backup.

On each project, open the SQL Editor, choose the database from 3.2, paste the
contents of `api/db/roles.sql` and run it. It creates `migrator` and `app_rw`
without login and without a password, and is safe to run again. Check with:

```sql
SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname IN ('migrator', 'app_rw');
```

Both rows show `f`.

Then, in the same editor and on the same database, paste the contents of
`api/db/grants-schema.sql` and run it. It holds no secret. It takes the
default rights on the `public` schema away from every login, lets `migrator`
create tables there and lets `app_rw` use them; it is safe to run again. It
must run here, as `portfolio_owner`, because the schema belongs to the
database's owner. Check with:

```sql
SELECT nspacl FROM pg_namespace WHERE nspname = 'public';
```

The answer lists `migrator=UC`, `app_rw=U` and `pg_database_owner=UC`, and no
entry starting with `=`.

The login users are not made here. They are made with SQL from Cloud Shell in
section 5, so each password goes straight into Secret Manager without being
typed or shown. Never make them in the Neon Console, because every role made
there becomes an administrator, and never type a password into the SQL
Editor, because it keeps a history of what was run.

`api/db/grants.sql`, the rights on each table, is not run here. The tables
belong to `migrator`, and `portfolio_owner` can grant `migrator` to others but
cannot act as it. The deploy runs the file as `migrator` after every
migration (section 7).

### 3.5 Connection address

Use each project's direct address, not the pooled one (the pooled host name
has `-pooler` in it). The API runs as one Cloud Run instance with a few
connections, so a pooler adds nothing. Note each project's host name; the
full addresses, with a login and password, are made only in section 5, which
also says which `sslmode` they use.

### 3.6 Checks

- Each project's settings show Postgres 18 and AWS US East 1.
- Each default branch's compute is 0.25 to 0.25 CU, with no other branches.
- The roles query in 3.4 shows `migrator` and `app_rw`, both `f`, on both
  projects, and the schema query shows no entry starting with `=`.
- The Usage page is looked at again after the staging tests (section 7).
- Neon's free 6-hour restore window only undoes very recent mistakes. The
  backups are in section 8.

## 4 Redis

The live site uses Upstash; staging uses Aiven's free Valkey, which works
like Redis. Both are on free plans with no card. Redis holds only short-lived
data (rate-limit counters, sign-in challenges): if it is lost, limits start
again and the owner signs in to `/desk` again, nothing more.

### 4.1 Live: Upstash

1. A new Upstash account used only for this site, with two-factor sign-in. A
   free account has one database and 500,000 commands a month, so other
   projects must not share it. Never add a card: a payment method moves every
   free database on the account to pay-as-you-go.
2. Create a database: name `portfolio-live`, Regional, GCP `us-east4`
   (N. Virginia), Free plan. Upstash offered GCP `us-central1`, GCP `us-east4`
   and AWS `us-east-1`; `us-east4` is the closest to Cloud Run and stays on
   Google's network.
3. On the database page: TLS/SSL shows Enabled, and Eviction (in its
   configuration) is off.

The region is fixed per database. Moving it means deleting it, creating a new
one and putting the new address in the secret (section 5).

A free database with no requests for about 30 days is deleted, after warning
emails at about 15 and 22 days (its data is backed up). A weekly scheduled
visit keeps it in use (section 10). If a warning email arrives anyway, sign in
to `/desk`.

Upstash's console shows the address as `redis://`, for use with
`redis-cli --tls`. The app chooses TLS from the address itself, so the secret
holds it as `rediss://` (section 5). A `redis://` address fails to connect;
it never sends anything unencrypted.

### 4.2 Staging: Aiven Valkey

1. An Aiven account, signed in with a Google account that has two-factor
   sign-in. A new account starts a 30-day platform trial with credits: never
   add billing details. Services running on trial credits stop when the trial
   ends; the Free plan does not.
2. Project `pjnsai-portfolio`. Project names are unique across Aiven, and a
   project can be renamed only while it has no running services.
3. Create service: Valkey, service tier Free, plan Free-1, cloud North
   America, name `portfolio-staging` (a service name cannot be changed later).
   Check that the monthly price says Free before creating.

The free tier chooses the region itself: it gave `do-sfo` (San Francisco)
twice, not New York. Each command from Cloud Run is then about 60 to 70 ms
there and back, so staging is slower than the live site will be; the load
test timings (section 7) are read with this in mind.

Aiven powers off a free service that has been idle, after a notice. A
powered-off service disappears from DNS, so the API cannot reach it: the Cloud
Run log shows `public rate limit skipped: ConnectionError` on every request,
and forms would fail closed. The console page can show a stale "Running", so
refresh it, and use Power on if the service is off, before any test on
staging. Nothing in the app or its secret changes afterwards.

Aiven's service URI already starts with `rediss://` and is used as it is
(section 5).

Staging runs Valkey 9.2, while local development and CI use Redis 7. Staging
is where the app is proven on Valkey and over TLS.

### 4.3 Checks

- Upstash: `portfolio-live` on the Free plan in GCP `us-east4`, TLS/SSL
  Enabled, Eviction off, no payment method on the account.
- Aiven: `portfolio-staging` Running on Free-1, monthly price Free, no billing
  details.
- No address or password has been copied anywhere before section 5.

## 5 Secret values

Each environment has two secrets, made empty by Terraform (section 2):
`api-staging` and `cleanup-staging`, `api-prod` and `cleanup-prod`. Each is
readable only by its own Cloud Run account. A secret holds one small JSON
object with every secret setting for that holder. Cloud Run passes it to the
container as one setting, `APP_SECRETS`, and the API unpacks it when it
starts. The API refuses to start if the JSON is not an object of text values,
if it has a name the API does not know, or if a name in it is also set as an
ordinary setting.

All the values are made and uploaded by `scripts/make-secrets.py`, run in
Cloud Shell. It asks for each pasted value with hidden typing, prints no
secret, keeps nothing on disk and puts nothing in the shell history. It
prints only the new version numbers.

Do this for staging after the Cloudflare steps 6.1 to 6.4, so every value
exists and each secret gets one version. For the live site, do it in
section 9.

### 5.1 What goes where

API secret (`api-staging`, `api-prod`):

| Name | Where it comes from |
| --- | --- |
| `DJANGO_SECRET_KEY` | Made by the script (random). |
| `AUDIT_CHAIN_KEY` | Made by the script (random), once per environment. |
| `DATABASE_URL` | Made by the script: login `app_a`, member of `app_rw`. |
| `REDIS_URL` | Pasted: Upstash (live) or Aiven (staging), as `rediss://`. |
| `TURNSTILE_SECRET_KEY` | Pasted: the widget's secret key (section 6.2). |
| `RESEND_API_KEY` | Pasted: a sending-only Resend key for this environment. |
| `PAGES_DEPLOY_HOOK_URL` | Pasted: the deploy hook (section 6.4). |
| `CLOUDFLARE_PURGE_TOKEN` | Pasted, live only, once the domain exists (6.7). Left out until then. |

Clean-up secret (`cleanup-staging`, `cleanup-prod`):

| Name | Where it comes from |
| --- | --- |
| `CLEANUP_DATABASE_URL` | Made by the script: login `migrator_a`, member of `migrator`. |
| `AUDIT_CHAIN_KEY` | The same value as in the API secret: the job checks the audit chain. |
| `DJANGO_SECRET_KEY` | Made by the script (random, its own). The settings need one to start. |

Everything else is not secret and is set as an ordinary Cloud Run setting by
the deploy workflow (section 7): `SITE_ORIGIN`, `DJANGO_ALLOWED_HOSTS`, the
`CF_ACCESS_*` settings, `NOTICE_EMAIL_FROM` and `NOTICE_EMAIL_TO`, the bucket
names and `BUILD_MONTHLY_CAP`. The `CF_ACCESS_*` settings and the notice
address are never put in the API secret: they are values of the GitHub
environment (sections 6.6 and 7.1), which the deploy passes on.

`AUDIT_CHAIN_KEY` never changes once the audit log has entries: a new key
would make the whole chain fail its check. The script refuses to change it.

### 5.2 Database logins

The script connects to Neon as the setup login (`portfolio_owner`, 3.4), using
the project's direct host (3.5) and a full certificate check. For each login
it makes a random password and sends it to Neon over that connection, the
one that checks Neon's certificate, because Neon accepts only plain passwords
and stores them scrambled. The password is never shown on screen or kept on
disk: it goes only to Neon, and into Secret Manager inside the address. It
then grants the login its role
(`app_rw` or `migrator`). The addresses it builds end with
`?sslmode=verify-full`, so the API checks Neon's certificate and host name.

Logins come in pairs (`app_a` and `app_b`, `migrator_a` and `migrator_b`).
Changing a database password makes the other login of the pair, so the
running service keeps working on the old one until the new version is
deployed and proven (5.5).

### 5.3 Before running it

1. Cloud Shell, in the project. Check the tools: `python3 --version` (3.10 or
   newer) and `psql --version`. If `psql` is missing:
   `sudo apt-get install -y postgresql-client` (Cloud Shell is reset after a
   while, so this may be needed again).
2. Get the script into Cloud Shell: clone the repository, or use Cloud
   Shell's Upload for `scripts/make-secrets.py`. It needs nothing else. If
   the file already exists, Upload saves a second copy as
   `make-secrets_(1).py` and the old one stays. Delete or replace the old
   file first, then check the one you will run against the committed file:
   `sha256sum make-secrets.py` must give the same hash as the file in the
   repository.
3. Have ready, in Neon, Aiven or Upstash, Cloudflare and Resend: the
   project's direct host name, the `portfolio_owner` password, the Redis
   address, the Turnstile secret key, the Resend key and the deploy hook.
   Copy each one only when the script asks for it.

### 5.4 First run

```bash
python3 scripts/make-secrets.py create staging
```

It refuses if either secret already has an enabled version, so it can never
replace an `AUDIT_CHAIN_KEY` by mistake. It checks each pasted value's form before
anything is changed (for example `REDIS_URL` must start with `rediss://` and
the hook must be a Cloudflare deploy hook), then makes the logins, then
uploads both secrets. Write down the two version numbers it prints: the
deploy workflow uses those exact numbers, never "latest" (section 7).

If it stops after making the logins but before uploading, run it again: it
sets new passwords on the same logins.

### 5.5 Changing a value later

```bash
python3 scripts/make-secrets.py update staging api REDIS_URL
```

The last words name the secret (`api` or `cleanup`) and the values to
change. It reads the current version, changes only those values, uploads a
new version and prints its number. Nothing changes on the running service
until a deploy uses the new number.

Rules, so the free limit of 6 active versions is never passed:

- Change one secret at a time.
- Once the new version is deployed and proven, destroy the old one:
  `gcloud secrets versions destroy <OLD_NUMBER> --secret=<SECRET_ID>`.
- After a database password change, also drop the old login in the Neon SQL
  Editor (no password involved): `DROP ROLE app_a;` (or whichever is no
  longer in use).

### 5.6 Checks

- `gcloud secrets versions list api-staging` and
  `gcloud secrets versions list cleanup-staging` each show one enabled
  version.
- In the Neon SQL Editor:
  `SELECT r.rolname, m.rolname AS member_of FROM pg_auth_members a JOIN pg_roles r ON r.oid = a.member JOIN pg_roles m ON m.oid = a.roleid WHERE r.rolname IN ('app_a', 'migrator_a');`
  shows `app_a` in `app_rw` and `migrator_a` in `migrator`, and nothing else.
- No value was shown on screen, and `history` in Cloud Shell shows only the
  commands above.
- Whether the API really connects with these values is checked when staging
  starts (section 7).

## 6 Cloudflare

Everything here is on the Free plan and set up by hand in the Cloudflare
dashboard. No Cloudflare API token is stored anywhere until the domain
exists (section 6.7). Limits that matter are recorded in `docs/DECISIONS.md`
(Free tiers for the deploy).

Until the domain is bought, staging runs on the free `pages.dev` and
`workers.dev` addresses. Access, the WAF and the rate-limit rule work on a
domain only, so they are set up with it (sections 6.6 and 6.7); until then
staging relies on the API's own limits and Cloud Run's single instance.

### 6.1 Account

- Free plan, no payment method.
- Two-factor sign-in on.
- Cloudflare's GitHub app is given access to this repository only, not to
  all repositories.

### 6.2 Turnstile

Two widgets, one for staging and one for the live site, so a leaked staging
key never works on the live site. Each lists only its own hostnames:

| Widget | Hostnames |
|---|---|
| `portfolio-staging` | `staging.<PAGES_PROJECT>.pages.dev`, and `staging.<DOMAIN>` once the domain exists (the `pages.dev` name can stay as well) |
| `portfolio` | `<PAGES_PROJECT>.pages.dev` (later `<DOMAIN>`) |

Mode: Managed. For each widget, the site key goes into the Pages settings
(section 6.3, `TURNSTILE_SITE_KEY`) and the secret key into that
environment's API secret as `TURNSTILE_SECRET_KEY` (section 5). The secret
key is never written anywhere else.

Before the domain, the widgets list only the `pages.dev` names. When the
domain is added (section 6.7), add `staging.<DOMAIN>` to the staging widget
and `<DOMAIN>` to the live one, and change `SITE_ORIGIN` to match (6.3 and
7.1).

### 6.3 Pages project

Cloudflare's new dashboard hides Pages. In Workers & Pages, "Create
application" offers Workers from Git by default. The way to Pages is the link
at the bottom of the "From Git repository" page. Follow it, connect this
repository, then set:

| Setting | Value |
|---|---|
| Production branch | `main` |
| Framework preset | None |
| Root directory | `web` |
| Build command | `npm run build` |
| Build output directory | `out` |

Creating the project starts one build of `main` straight away. It fails
until the Production variables exist (it needs `SITE_ORIGIN`). This is
harmless and nothing is kept.

Variables, set separately for Production and Preview (Preview is staging).
Set `NODE_VERSION` in Production as well as Preview: the first build used
Node 22 because it was missing there.

| Name | Production | Preview |
|---|---|---|
| `NODE_VERSION` | `24` | `24` |
| `API_BASE_URL` | the live Worker's address | the staging Worker's address |
| `SITE_ORIGIN` | `https://<PAGES_PROJECT>.pages.dev` (later `https://<DOMAIN>`) | `https://staging.<PAGES_PROJECT>.pages.dev` (later `https://staging.<DOMAIN>`) |
| `TURNSTILE_SITE_KEY` | live widget's site key | staging widget's site key |
| `NEXT_PUBLIC_PRIVACY_EMAIL` | the address for data requests | the same, or a test address |

`API_BASE_URL` and `SITE_ORIGIN` are origins only (`https://...` with no
path); the build refuses anything else, and stops if either is missing. The
build reads the site's content from `API_BASE_URL`, so a build only works
once that environment's Worker and Cloud Run service answer. Without
`TURNSTILE_SITE_KEY` the build still passes but the contact form is not
shown. `HOME_JS_ALLOWED_KB` is added only if the home page
script budget needs it, and never above the limit recorded in
`docs/DECISIONS.md`.

Branch control (Settings, Builds):

- **Automatic production deployments: off.** The live site is built only
  through its deploy hook (section 6.4), which the API calls and counts
  against its monthly build cap. After a code change is merged, publish it
  with "Build the site now" in /desk. The switch can be turned on again at
  any time, but builds started by a push are not counted by the API, so turn
  it off again afterwards.
- **Preview branches: custom, `staging` only.** Pull request branches,
  Dependabot's included, never start a build. Pushes to `staging` build the
  staging site at `staging.<PAGES_PROJECT>.pages.dev`.

Cloudflare's 500 builds a month are shared by the whole account, so the
live and staging caps together stay below it, with room for builds started
by hand or by a push to `staging` (section 7).

### 6.4 Deploy hooks

Settings, Builds, Deploy hooks: one hook for `main` and one for `staging`.
The branch picker lists only branches that already exist on GitHub, so make
the `staging` branch from `main` on GitHub first. Make each hook only right
before you run the secrets script for that environment (section 5), and paste
it straight into the script's hidden prompt. A hook URL starts a build for
anyone who has it, so it is a secret: it goes straight into that
environment's API secret as `PAGES_DEPLOY_HOOK_URL`
(section 5) and nowhere else. If one leaks, delete the hook, make a new one
and update the secret.

### 6.5 Workers

Two Workers, one per environment, each in front of its own Cloud Run
service and each signing in to Google as its own service account
(`worker-invoker-staging` or `worker-invoker-prod`, made by Terraform in
section 2). The code is in `worker/` and is pasted into the dashboard; the
settings it needs are listed there. Until the domain exists, each Worker
answers on its `workers.dev` address.

The Worker sends requests to the service's `run.app` address, so that host
(without `https://`) must be in the environment's `DJANGO_ALLOWED_HOSTS`.

Making the Worker, once per environment:

1. Workers & Pages, Create application, start from the Hello World template
   and name it `api-<ENV>` (`api-staging` or `api-prod`). The first time,
   Cloudflare asks for a `workers.dev` subdomain; it is part of every
   Worker's public address.
2. Edit code: replace the template with the whole of `worker/worker.js` from
   the repository, then Deploy. Cloudflare must accept the file's named
   exports; if it refuses, stop and decide the fix before going on.
3. Settings, Variables and secrets: add `CLOUD_RUN_URL` as a Text variable
   (the service's `run.app` address, no path) for Production only, and leave
   Preview empty. The secret `INVOKER_KEY_JSON` comes with the key, below.
   Until it exists the Worker answers 503 on `/health` and 404 on `/desk`,
   which is the correct failed-closed behaviour.
4. Domains tab (not Settings): the `workers.dev` line stays on until the
   domain exists (section 6.7). The Preview line
   (`*-<WORKER>.<SUBDOMAIN>.workers.dev`, one address for every saved version
   of the code) must be off. It is off for a new Worker, but check.

Google blocks making service account keys for the whole organisation
(`iam.disableServiceAccountKeyCreation`). The block is lifted for this
project only while a key is made, then put back. This needs
`roles/orgpolicy.policyAdmin` on the organisation. The Organization Policy API
is not enabled, so the older commands are used. A change takes about five
minutes to apply: a key request in that time is still refused, so wait and
try again.

The Worker's Google key is made, stored and swapped like this:

1. Lift the block for this project and wait until a key can be made:

   ```sh
   gcloud resource-manager org-policies disable-enforce \
     iam.disableServiceAccountKeyCreation --project=<PROJECT_ID>
   ```

2. In Cloud Shell, make a key for that environment's invoker account:

   ```sh
   gcloud iam service-accounts keys create key.json \
     --iam-account=worker-invoker-<ENV>@<PROJECT_ID>.iam.gserviceaccount.com
   ```

3. Open the file with `cloudshell edit key.json`, press Ctrl+A and Ctrl+C,
   and paste it into the Worker's secret `INVOKER_KEY_JSON` (Production). Do
   not copy it out of the terminal: the terminal adds line breaks inside the
   private key, the JSON no longer reads, and the Worker logs "Worker
   settings missing or unreadable".
4. Delete the file at once (`rm key.json`) and put the block back:

   ```sh
   gcloud resource-manager org-policies delete \
     iam.disableServiceAccountKeyCreation --project=<PROJECT_ID>
   gcloud resource-manager org-policies describe \
     iam.disableServiceAccountKeyCreation --project=<PROJECT_ID> --effective
   ```

   The second command must show `enforced: true`.
5. Check that the API answers through the Worker:
   `https://<WORKER>.<SUBDOMAIN>.workers.dev/health` gives 200 and `/desk`
   gives 404.
6. Every 90 days, or at once if anything looks wrong: do steps 1 to 5 again
   for a new key, then delete the old key with
   `gcloud iam service-accounts keys delete <OLD_KEY_ID> --iam-account=...`.
   To cut a key off before deleting it:
   `gcloud iam service-accounts keys disable <KEY_ID> --iam-account=...`.
   Afterwards `gcloud iam service-accounts keys list --managed-by=user
   --iam-account=...` must show only the new key (the key Google made with
   the account is not listed and is not a problem).

Write each key's id and its swap date (90 days on) in section 12.

The invoker account can only call its own Cloud Run service, so a leaked key
skips Cloudflare's rules but still meets the API's own limits, the single
instance and the budget kill switch (section 1).

### 6.6 Access (with the domain)

Cloudflare Zero Trust, Free plan. The first time, pick a team name: the team
domain is then `<TEAM>.cloudflareaccess.com`.

Login method: One-time PIN only. Do not add a Cloudflare-account login: the
API compares the email in the Access token exactly with `CF_ACCESS_EMAIL`,
and that login never matches.

Then Access, Applications, Self-hosted. One application per environment,
covering both hosts, with sub-paths included:

- `<DOMAIN>/desk` on the site
- `api.<DOMAIN>/api/v1/admin` on the API

For staging, the same paths on `staging.<DOMAIN>` and `api-staging.<DOMAIN>`.
The API host is one level under the domain (`api-staging`, not
`api.staging`) so that Cloudflare's free Universal SSL certificate covers it.

Settings:

- Policy: allow one email address, your own.
- Session duration: 24 hours.
- Turn on "Bypass OPTIONS requests", so the browser's preflight request to
  the API is not stopped by the login page.

From the application, copy the team domain and the application audience
(AUD) tag. In GitHub, on the deploy environment (`deploy-staging`, and the
live one later), set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` as
environment variables and `CF_ACCESS_EMAIL` as an environment secret
(section 7.1). The deploy workflow passes them to Cloud Run as ordinary
settings. They are not put in the API secret. The API checks the Access
token again itself, so a request that got past Access by mistake is still
refused.

After setup, sign in with the PIN on both hosts in one browser window: open
`https://staging.<DOMAIN>/desk` (it sends you on to `/desk/sections`), then
`https://api-staging.<DOMAIN>/api/v1/admin/`. Access then lets both through
for 24 hours.

### 6.7 Domain, WAF and rate limiting (with the domain)

1. Buy the domain through Cloudflare's registrar and put the Pages project
   on it (Custom domains), and `staging.<DOMAIN>` on the `staging` branch.
2. Give each Worker its custom domain (`api.<DOMAIN>`,
   `api-staging.<DOMAIN>`), update `API_BASE_URL` in Pages to match, and
   turn off each Worker's `workers.dev` address, so nothing reaches the API
   around the WAF and the rate-limit rule.
3. SSL/TLS, Edge Certificates: turn on Always Use HTTPS and set Minimum TLS
   Version to 1.2. Both cover the whole domain, staging and live. Without them
   the API's address answers over plain http and accepts TLS 1.0 and 1.1.
4. Add both Turnstile widgets' new hostnames.
5. Security, WAF, rate limiting rules: one rule (the Free plan's only one)
   on requests whose host is an API host and whose path starts with
   `/api/`, counted per IP address: 60 requests in 10 seconds, then blocked
   for 10 seconds (the only period and block time on the Free plan). The load
   test (section 7.5) showed one API instance answering about 25 requests a
   second, so 60 in 10 seconds is about a quarter of that. The images page in
   /desk makes about 31 requests when it shows a full page of 25 pictures.
6. Security, Bots: Bot Fight Mode on.
7. A cache purge token for the API: My Profile, API Tokens, a custom token
   with only Zone, Cache Purge, on this zone only. It goes into the live API
   secret as `CLOUDFLARE_PURGE_TOKEN`, with `CLOUDFLARE_ZONE_ID` (section 5).

## 7 Staging and its checks

The staging API sets `BUILD_MONTHLY_CAP=40` and the live API leaves it
unset (400), so the two together take at most 440 of the account's 500
builds a month.

Because of that cap, staging allows only a few builds a day. Publish several
changes, then let one build go out. While testing, you can switch automatic
builds off in desk Settings, so that nothing builds until you press "Build the
site now". A change made after the day's limit
waits until you choose "Deploy now" or until the next publish after 00:00
UTC.

Staging is deployed by the `Deploy staging` workflow
(`.github/workflows/deploy-staging.yml`), started by hand from `main`. It
builds the API image from that commit, scans it, runs the migrations in a
one-off Cloud Run job and only then updates the Cloud Run service.

### 7.1 Before the first deploy

These are done once, by hand, in Cloud Shell, as the project owner.
`<PROJECT_ID>` and `<PROJECT_NUMBER>` are as in section 2.

**Bucket rights for Terraform.** The image and CV buckets are made by
Terraform (`terraform/storage.tf`), so the apply account needs bucket rights.
It gets a custom role with bucket rights only, not `roles/storage.admin`:

```sh
gcloud iam roles create bucketManager --project=<PROJECT_ID> \
  --title="Bucket manager" \
  --description="Create, read, change and delete buckets and their IAM policy. No file rights." \
  --permissions=storage.buckets.create,storage.buckets.get,storage.buckets.update,storage.buckets.delete,storage.buckets.getIamPolicy,storage.buckets.setIamPolicy \
  --stage=GA

gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:<APPLY_SA_NAME>@<PROJECT_ID>.iam.gserviceaccount.com" \
  --role="projects/<PROJECT_ID>/roles/bucketManager" --condition=None
```

The list matches what the pinned Google provider calls for a bucket (insert,
get, patch, delete) and for a bucket's IAM binding (get and set the policy).
The apply account has no right to list, read, add or delete files in any
bucket. It could only gain one by changing a bucket's IAM policy, which
would show in the plan and in the audit logs. Deleting a bucket through
Terraform would also need to list its files, which is not given; the buckets
are protected from deletion in Terraform anyway.

Then merge the pull request with the buckets and approve the Infra apply
(section 2.8). It makes four buckets: `<PROJECT_ID>-media-staging`,
`<PROJECT_ID>-cv-staging`, `<PROJECT_ID>-media-prod` and
`<PROJECT_ID>-cv-prod`. The apply prints their names as `bucket_names`.

**The deploy account.** A service account of its own, separate from the
Terraform accounts and not made by Terraform:

```sh
gcloud iam service-accounts create deploy-staging \
  --project=<PROJECT_ID> --display-name="Deploy staging"

DEPLOY_SA=deploy-staging@<PROJECT_ID>.iam.gserviceaccount.com

gcloud artifacts repositories add-iam-policy-binding portfolio \
  --project=<PROJECT_ID> --location=us-east1 \
  --member="serviceAccount:$DEPLOY_SA" --role="roles/artifactregistry.writer"

gcloud projects add-iam-policy-binding <PROJECT_ID> \
  --member="serviceAccount:$DEPLOY_SA" --role="roles/run.developer" --condition=None

for sa in run-api-staging run-cleanup-staging; do
  gcloud iam service-accounts add-iam-policy-binding \
    $sa@<PROJECT_ID>.iam.gserviceaccount.com --project=<PROJECT_ID> \
    --member="serviceAccount:$DEPLOY_SA" --role="roles/iam.serviceAccountUser"
done

gcloud iam service-accounts add-iam-policy-binding $DEPLOY_SA \
  --project=<PROJECT_ID> --role="roles/iam.workloadIdentityUser" \
  --member="principal://iam.googleapis.com/projects/<PROJECT_NUMBER>/locations/global/workloadIdentityPools/github/subject/repo:PjnSai@137239481/Portfolio@1460603151:environment:deploy-staging"
```

What each grant changes:

- `artifactregistry.writer` on the `portfolio` repository only: it can push
  images there and nowhere else.
- `run.developer` on the project: it can deploy and run any Cloud Run
  service or job, production's included. It can still only run them as
  `run-api-staging` or `run-cleanup-staging`, the only accounts it may act
  as, so it can never reach the production secrets or buckets.
- `iam.serviceAccountUser` on those two accounts only.
- `iam.workloadIdentityUser` for the immutable subject of the
  `deploy-staging` environment (2.5): a job without that environment cannot
  sign in as it.

**The GitHub environment.** Settings, Environments, New environment
`deploy-staging`. Deployment branches and tags: selected branches only,
`main`. Its variables:

| Name | Value |
| --- | --- |
| `GCP_DEPLOY_SA` | `deploy-staging@<PROJECT_ID>.iam.gserviceaccount.com` |
| `GCP_PROJECT_NUMBER` | `<PROJECT_NUMBER>` |
| `API_SECRET_VERSION` | the `api-staging` version number printed in 5.4 |
| `CLEANUP_SECRET_VERSION` | the `cleanup-staging` version number printed in 5.4 |
| `SITE_ORIGIN` | the staging site's origin, `https://staging.<PAGES_PROJECT>.pages.dev` (with the domain, `https://staging.<DOMAIN>`) |
| `CF_ACCESS_TEAM_DOMAIN` | the Access team domain, `<TEAM>.cloudflareaccess.com` (6.6) |
| `CF_ACCESS_AUD` | the Access application's audience (AUD) tag (6.6) |
| `NOTICE_EMAIL_FROM` | the sending address set up in Resend |
| `GCS_MEDIA_BUCKET` | `<PROJECT_ID>-media-staging` |
| `GCS_CV_BUCKET` | `<PROJECT_ID>-cv-staging` |

And two environment secrets: `NOTICE_EMAIL_TO`, the address notices are sent
to, and `CF_ACCESS_EMAIL`, the one email address Access lets in (6.6). They
are secrets because this repository's workflow logs are public; GitHub hides
them in the logs. `GCP_PROJECT_ID` and `GCP_WIF_PROVIDER` are the
repository variables from 2.7.

**Schema rights.** If not done yet, run `api/db/grants-schema.sql` in the Neon
SQL Editor on `portfolio-staging` (3.4).

### 7.1b Buckets

Each environment has two private buckets: images for the site
(`-media-`) and CV files (`-cv-`). Nobody reads them directly: visitors get
files only through the API, and only that environment's API account may
read, add or delete files (`roles/storage.objectUser` on its own two
buckets). Versioning is off.

A deleted file stays restorable for a set number of days: 3 on staging, 7 on
the live site. It cannot be removed earlier, even by hand, so a deleted CV
is truly gone only after those days. To change the days, edit
`soft_delete_days_staging` or `soft_delete_days_prod` in
`terraform/variables.tf` (0 turns it off; otherwise 3 to 90), open a pull
request, merge it and approve the Infra run. A change applies only to files
deleted after it. Never change it in the console: the next apply puts the
Terraform value back.

### 7.2 Deploying

GitHub, Actions, Deploy staging, Run workflow, branch `main`. Runs from any
other branch are skipped. Two deploys never run at the same time; a second
one waits. The steps:

1. Checks that every variable above is set, the Access ones included. Nothing else runs if one is
   missing.
2. Builds the API image from the commit being deployed and scans it with the
   same check as CI (HIGH or CRITICAL with a fix fails).
3. Signs in to Google as `deploy-staging`, pushes the image as
   `api:staging-<commit>` and reads its digest. Everything after this uses
   the digest, never the tag.
4. Updates the job `migrate-staging` to the new image and runs it once. The
   job signs in to the database through the clean-up secret, acts as
   `migrator`, applies any new migrations and then `api/db/grants.sql`. It
   prints only the names and the number of migrations applied.
5. Only if the job succeeded: deploys the image to the service
   `api-staging` (private, at most one instance, 8 requests at once, CPU only
   during requests, memory as set at the top of the workflow). Its plain
   settings: `SITE_ORIGIN`, `DJANGO_ALLOWED_HOSTS` (the service's own
   `run.app` host), Cloud Storage with the two staging buckets, notices by
   email through Resend (`NOTIFIERS`, `NOTICE_EMAIL_FROM`,
   `NOTICE_EMAIL_TO`), site builds through the Pages deploy hook
   (`SITE_DEPLOYER`), `BUILD_MONTHLY_CAP=40` and the Access settings
   (`CF_ACCESS_TEAM_DOMAIN`, `CF_ACCESS_AUD`, `CF_ACCESS_EMAIL`). They are
   written to a file that is removed after the deploy, never printed. The
   file replaces all of the service's plain settings, so anything added by
   hand in the console is removed by the next deploy.
6. Writes a summary: the image digest, the job's execution and the new
   revision.

The admin stays refused on staging until Cloudflare Access exists (6.6) and
its three values are set in the environment: the first step stops the
deploy if one is missing.

A new contact message sends no email. Emails go to `NOTICE_EMAIL_TO` only for
security and safety notices: a vital action requested, a passkey added or
removed, the recovery key used, sessions ended or access reset, sign-in
paused, many failed sign-ins, many refused requests, server errors, a full
inbox and many emails sent in a day.

If the migration job fails, the workflow stops and the service keeps
running the previous image. The job's own output is in Cloud Run, Jobs,
`migrate-staging`, the failed execution's logs. Each migration runs in its
own transaction, so a failed one leaves nothing half done. Fix the cause in a
pull request, merge it and run the deploy again.

Running `grants.sql` on every deploy also takes away anything granted to
`app_rw` by hand, including `api/db/optional-cleanup-grants.sql`.

**Migrations and the running site.** While a new revision starts, the old
one keeps serving requests, and it already runs against the migrated
database. So a migration must never break the code that is still live: add a
column or table in one deploy, and remove the old one in a later deploy, once
no live code uses it.

**Memory.** The service starts with 512Mi. During the staging load test, read
the peak in Cloud Run, the service's Metrics, Container memory utilisation,
and set `API_MEMORY` at the top of the workflow from it, lower if there is
clear room.

### 7.3 After the first deploy

Let the Worker call the service. Once, after the service exists:

```sh
gcloud run services add-iam-policy-binding api-staging \
  --project=<PROJECT_ID> --region=us-east1 \
  --member="serviceAccount:worker-invoker-staging@<PROJECT_ID>.iam.gserviceaccount.com" \
  --role="roles/run.invoker"
```

This is on the `api-staging` service only, not the project. Then set up the
Worker (6.5) with the service address
`https://api-staging-<PROJECT_NUMBER>.us-east1.run.app`.

### 7.3b First passkey

After the first deploy with Access, add the first passkey. The setup page
accepts a code only while a hash of it is set on the service. The code
itself is kept nowhere but the setup page.

1. On your own computer, make the code and its hash:

   ```sh
   python -c "import secrets; print(secrets.token_urlsafe(32))"
   python -c "import hashlib; print(hashlib.sha256('<CODE>'.encode('utf-8')).hexdigest())"
   ```

   The first command prints the code; put it in `<CODE>` in the second, which
   prints the hash (64 hex characters). Keep the code safe until step 4.
2. In the Cloud Run console, open the service `api-staging`, then Edit and
   deploy new revision. On the Containers tab, under Variables, add
   `BOOTSTRAP_TOKEN_SHA256` with the hash. Deploy.
3. Open `https://staging.<DOMAIN>/desk` (it sends you on to `/desk/sections`)
   and sign in with the Access PIN, then go to `/desk/setup`. Enter the code
   and add the first passkey. Keep the recovery key it shows you offline.
4. Run the Deploy staging workflow again. It replaces the service's settings,
   so the variable is removed and the setup stays closed.

Do the same for the live service, with its own code.

### 7.4 Checks

All read-only.

- Service settings:

  ```sh
  gcloud run services describe api-staging --project=<PROJECT_ID> \
    --region=us-east1 --format=yaml
  ```

  Service account `run-api-staging`, ingress all, at most 1 instance and at
  least 0, concurrency 8, 1 CPU, the memory set in the workflow,
  `APP_SECRETS` from `api-staging` at the version in the environment, and the
  image named by `@sha256:`. Its `run.googleapis.com/urls` annotation lists
  `https://api-staging-<PROJECT_NUMBER>.us-east1.run.app`.
- Tables owned by `migrator`, in the Neon SQL Editor on `portfolio-staging`:

  ```sql
  SELECT DISTINCT pg_get_userbyid(relowner) FROM pg_class
  WHERE relnamespace = 'public'::regnamespace;
  ```

  One row: `migrator`.
- The app role's rights:

  ```sql
  SELECT c.relname AS table_name, string_agg(p, ', ' ORDER BY p) AS rights
  FROM pg_class c
  CROSS JOIN unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE']) AS p
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    AND has_table_privilege('app_rw', c.oid, p)
  GROUP BY c.relname ORDER BY c.relname;
  ```

  Rights on single columns (`UPDATE (...)` in `grants.sql`) do not show
  above. List them with:

  ```sql
  SELECT c.relname AS table_name,
         string_agg(a.attname, ', ' ORDER BY a.attname) AS update_columns
  FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid
  WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
    AND a.attnum > 0 AND NOT a.attisdropped
    AND has_column_privilege('app_rw', c.oid, a.attnum, 'UPDATE')
    AND NOT has_table_privilege('app_rw', c.oid, 'UPDATE')
  GROUP BY c.relname ORDER BY c.relname;
  ```

  `grants.sql` grants nothing on sequences. (The old
  `information_schema.table_privileges` query shows no rows when run as
  `portfolio_owner`, which is not a member of `app_rw`.)

  The tables and rights match `api/db/grants.sql`, with no row for
  `django_migrations`.
- The service answers only with a Google token:

  ```sh
  URL=https://api-staging-<PROJECT_NUMBER>.us-east1.run.app
  curl -s -o /dev/null -w '%{http_code}\n' $URL/health
  curl -s -o /dev/null -w '%{http_code}\n' \
    -H "Authorization: Bearer $(gcloud auth print-identity-token)" $URL/health
  ```

  The first shows 401 or 403, the second 200. `/healthz` is answered by
  Google, not the API, so it cannot be used here.

### 7.5 Load test

`tools/load/staging.js` is a k6 script that sends about 3,000 GET requests to
the staging API in five minutes, from one computer. It checks that:

- each public read stops at exactly its limit in `api/config/limits.py`;
- `/health`, which uses neither the database nor Redis, keeps up as requests
  rise to 30 a second;
- the API stays up while one address floods `/api/v1/site`, up to 40 requests
  a second, and refuses what is over the limit.

The staging address is fixed in the script, so it cannot be pointed at the
live site. It sends no forms and signs in to nothing. It stops early if 25
requests fail. Docker has to be running. From the project folder, in
PowerShell:

```powershell
docker run --rm -it -v "${PWD}/tools/load:/load:ro" grafana/k6:2.4.0 run --no-usage-report /load/staging.js
```

Ctrl+C stops it. Do not open the staging site from the same connection while
it runs, because those requests count towards the same limits. One "requests
refused by a rate limit" alert email is expected.

It cannot show how many visitors the database can serve at once: every
request comes from one address, so nearly all are refused before the database
is read.

Afterwards, read the peak memory for `API_MEMORY` (section 7.2).

### 7.6 Security scan

`tools/zap/staging.yaml` is a plan for ZAP, a free security scanner. It sends
attack requests to staging, so never copy it for the live site. It checks:

- the public pages, including script injection tried in a real browser;
- the API routes that take a value in the address: the image name and the CV
  link code.

It is not signed in and sends no forms, and it skips `/desk`. The POST routes
are left out because they allow 6 requests a minute, too few for a scan. API
requests go one at a time, below the image limit of 60 a minute.

Docker has to be running. It takes about 25 minutes. From the project folder,
in PowerShell:

```powershell
mkdir -Force "$env:TEMP/zap-report"
docker run --rm -t -v "${PWD}/tools/zap:/zap/plan:ro" -v "$env:TEMP/zap-report:/zap/wrk:rw" ghcr.io/zaproxy/zaproxy:stable zap.sh -cmd -silent -autorun /zap/plan/staging.yaml
```

Ctrl+C stops it. The report is `active.html` in that folder.

## 8 Backups

To be written.

## 9 Production

To be written.

## 10 Scheduled jobs

To be written.

## 11 Rollback

To be written.

## 12 Routine and reminders

If the kill switch fires, see sections 1.5 and 1.6.

To be written.

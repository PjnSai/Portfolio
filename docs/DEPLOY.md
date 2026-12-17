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

To be written.

## 4 Redis

To be written.

## 5 Secret values

To be written.

## 6 Cloudflare

To be written.

## 7 Staging and its checks

To be written.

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

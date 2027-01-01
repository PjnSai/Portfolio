# Worker

The Cloudflare Worker in front of the API. There is one per environment
(staging and live), each in front of its own Cloud Run service.

## What it does

Cloud Run does not accept requests from the internet: only the
environment's invoker service account may call it. The Worker signs in to
Google as that account and forwards the visitor's request.

- Only paths starting with `/api/` and the path `/health` are forwarded.
  Any other path gets 404 from the Worker, which then calls neither Google
  nor Cloud Run. The path is checked after `..` and `%2e%2e` are resolved.
- It asks Google for an ID token for the service, keeps it for 55 minutes
  and sends it as `X-Serverless-Authorization`. Any `Authorization` or
  `X-Serverless-Authorization` the client sent is removed first.
- It sets `CF-Connecting-IP` to the address Cloudflare's edge gave the
  request, so the API's per-address limits count the visitor. A request
  without one gets 400.
- It removes any `X-Visitor-Country` the client sent, then sets it to the
  visitor's two-letter country when Cloudflare gives one, so the CV log can
  show it.
- A request whose `Content-Length` is over the body limit gets 413 and is
  not forwarded. A request without `Content-Length` is forwarded; Cloud
  Run's and the API's own limits still apply.
- The method, path, query string, body and the other headers
  (`Cf-Access-Jwt-Assertion`, `Origin`, `Cookie`, `Content-Type` and so on)
  are passed on unchanged. Redirects are not followed: the API's response
  goes back to the visitor as it is.
- If a setting is missing or the key cannot be read, or Google refuses the
  token, it answers 503 and the next request tries again. If Cloud Run
  cannot be reached it answers 502. It never logs or returns the key, the
  signed request to Google or the token.

## Settings

Workers & Pages, the Worker, Settings, Variables and Secrets:

| Name | Type | Example | What it is for |
|---|---|---|---|
| `INVOKER_KEY_JSON` | Secret | the whole JSON key file of `worker-invoker-<ENV>@<PROJECT_ID>.iam.gserviceaccount.com` | Signing in to Google. Only `client_email` and `private_key` are read. |
| `CLOUD_RUN_URL` | Text | `https://<SERVICE>-<PROJECT_NUMBER>.<REGION>.run.app` | Where requests are sent, and the audience of the token. Must be `https://` on a `run.app` host, with no path. |
| `MAX_BODY_BYTES` | Text, optional | `9437184` | Largest request body in bytes. Unset means 9 MB (9437184): the largest upload is an 8 MB image plus its form wrapping. Only a whole number above 0 is accepted. |

A wrong value in any of them makes every forwarded request answer 503.

The `run.app` host (without `https://`) must also be in that environment's
`DJANGO_ALLOWED_HOSTS`, because that is the host the API sees.

## Putting it in the dashboard

The code is pasted by hand; there is no build step and no deploy tool.
Paste only from `main`, after the change has been merged.

1. Workers & Pages, Create, Worker, the Hello World starter. Name it and
   deploy it.
2. Edit code: select everything in the editor, paste the whole of
   `worker/worker.js`, and deploy.
3. Settings, Variables and Secrets: add the settings above, with
   `INVOKER_KEY_JSON` as a Secret, and deploy. The key is made and swapped
   as in `docs/DEPLOY.md` (Workers).
4. Check from outside:
   - `https://<WORKER>.<ACCOUNT>.workers.dev/health` answers 200;
   - `https://<WORKER>.<ACCOUNT>.workers.dev/desk` answers 404;
   - the `run.app` address on its own answers 403.

## Drift check after each paste

The dashboard keeps its own copy of the code, so after every paste check
that it still matches the repository.

1. In Edit code, copy the whole file into a file outside the repository,
   for example `worker-dashboard.js`, and compare:

   ```sh
   git diff --no-index --ignore-cr-at-eol worker/worker.js <PATH>/worker-dashboard.js
   ```

   No output means they match. Delete the copy afterwards.
2. Open the Worker's version list (Deployments). The newest version must be
   the one you just made, at the time you made it, and there must be no
   version you do not recognise. If there is, paste `worker/worker.js`
   again and check the account's members and API tokens.

## Tests

`worker/tests/` runs with the web package's unit tests (`cd web && npm
test`). The tests mock `fetch`, so they never call Google or Cloudflare, and
they make their RSA key in memory: no key, real or fake, is stored in the
repository. The web package's lint and typecheck do not cover `worker/`.

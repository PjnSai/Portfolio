// Sits in front of one private Cloud Run service. Signs in to Google as the
// service account in INVOKER_KEY_JSON and forwards /api/ and /health to
// CLOUD_RUN_URL. Settings: worker/README.md. No imports and no build step, so
// this file is pasted into the Cloudflare dashboard as it is.

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const JWT_BEARER = "urn:ietf:params:oauth:grant-type:jwt-bearer";
const ASSERTION_SECONDS = 3600;
// Google's ID tokens last an hour; a new one is fetched well before that.
const TOKEN_REUSE_MS = 55 * 60 * 1000;
const TOKEN_TIMEOUT_MS = 10_000;
// The largest upload is an 8 MB image plus its form wrapping.
const DEFAULT_MAX_BODY_BYTES = 9 * 1024 * 1024;

let cached = null;
let pending = null;

class TokenError extends Error {}

export function isForwardedPath(pathname) {
  return pathname === "/health" || pathname.startsWith("/api/");
}

export function serviceOrigin(value) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const bare = url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password && !url.port;
  return url.protocol === "https:" && url.hostname.endsWith(".run.app") && bare ? url.origin : null;
}

export function readKey(value) {
  if (typeof value !== "string" || !value) return null;
  let key;
  try {
    key = JSON.parse(value);
  } catch {
    // The parser's message can quote the key, so it is never logged.
    return null;
  }
  const { client_email: email, private_key: privateKey } = key ?? {};
  if (typeof email !== "string" || !email || typeof privateKey !== "string" || !privateKey) return null;
  return { email, privateKey };
}

export function readMaxBody(value) {
  if (value === undefined) return DEFAULT_MAX_BODY_BYTES;
  const text = String(value);
  return /^[1-9][0-9]{0,9}$/.test(text) ? Number(text) : null;
}

export function readSettings(env) {
  const service = serviceOrigin(env.CLOUD_RUN_URL);
  const credentials = readKey(env.INVOKER_KEY_JSON);
  const maxBodyBytes = readMaxBody(env.MAX_BODY_BYTES);
  if (!service || !credentials || maxBodyBytes === null) return null;
  return { service, credentials, maxBodyBytes };
}

export function base64url(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function encodeJson(value) {
  return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

async function importPrivateKey(pem) {
  try {
    const body = pem.replace(/-----[A-Z ]+-----/g, "").replace(/\s+/g, "");
    const der = Uint8Array.from(atob(body), (char) => char.charCodeAt(0));
    return await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "sign",
    ]);
  } catch {
    throw new TokenError("Google token: the key could not be read");
  }
}

export async function signAssertion(credentials, audience, nowSeconds) {
  const header = encodeJson({ alg: "RS256", typ: "JWT" });
  const claims = encodeJson({
    iss: credentials.email,
    sub: credentials.email,
    aud: TOKEN_URL,
    target_audience: audience,
    iat: nowSeconds,
    exp: nowSeconds + ASSERTION_SECONDS,
  });
  const unsigned = `${header}.${claims}`;
  const key = await importPrivateKey(credentials.privateKey);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64url(new Uint8Array(signature))}`;
}

async function fetchIdToken(settings) {
  const assertion = await signAssertion(settings.credentials, settings.service, Math.floor(Date.now() / 1000));
  let response;
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: JWT_BEARER, assertion }).toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch {
    throw new TokenError("Google token: request failed");
  }
  if (response.status !== 200) throw new TokenError(`Google token: status ${response.status}`);
  let data;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (typeof data?.id_token !== "string" || !data.id_token) throw new TokenError("Google token: no id_token");
  return data.id_token;
}

// One token per isolate, shared by every request. While a fetch is in progress
// every request waits on it; a failed fetch is forgotten so the next request
// tries again.
export function getIdToken(settings) {
  if (cached && Date.now() - cached.fetchedAt < TOKEN_REUSE_MS) return Promise.resolve(cached.token);
  if (!pending) {
    const fetchedAt = Date.now();
    pending = fetchIdToken(settings).then(
      (token) => {
        cached = { token, fetchedAt };
        pending = null;
        return token;
      },
      (error) => {
        pending = null;
        throw error;
      },
    );
  }
  return pending;
}

function plain(status, text) {
  return new Response(text, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}

export async function handle(request, env) {
  // The parsed path, after dot segments are resolved.
  const url = new URL(request.url);
  if (!isForwardedPath(url.pathname)) return plain(404, "Not found");

  const settings = readSettings(env);
  if (!settings) {
    console.error("Worker settings missing or unreadable");
    return plain(503, "Service unavailable");
  }

  // Cloudflare's edge always sets this, and the API counts its limits per
  // this address, so a request without it is not forwarded.
  const visitor = request.headers.get("cf-connecting-ip");
  if (!visitor) return plain(400, "Bad request");

  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^[0-9]+$/.test(declared)) return plain(400, "Bad request");
    if (Number(declared) > settings.maxBodyBytes) return plain(413, "Request too large");
  }

  let token;
  try {
    token = await getIdToken(settings);
  } catch (error) {
    console.error(error instanceof TokenError ? error.message : "Google token: failed");
    return plain(503, "Service unavailable");
  }

  const headers = new Headers(request.headers);
  headers.delete("host");
  headers.delete("authorization");
  headers.delete("x-serverless-authorization");
  headers.set("x-serverless-authorization", `Bearer ${token}`);
  headers.set("cf-connecting-ip", visitor);
  // Cloudflare drops Cf-Ipcountry from a call to a host outside its network,
  // so the country goes under a name of our own that no client can set.
  headers.delete("x-visitor-country");
  const country = request.cf?.country;
  if (typeof country === "string" && /^[A-Z]{2}$/.test(country)) headers.set("x-visitor-country", country);

  try {
    return await fetch(
      new Request(`${settings.service}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: request.body,
        redirect: "manual",
        duplex: "half",
      }),
    );
  } catch {
    console.error("Cloud Run request failed");
    return plain(502, "Bad gateway");
  }
}

export default {
  fetch(request, env) {
    return handle(request, env);
  },
};

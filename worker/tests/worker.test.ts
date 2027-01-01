import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Env = Record<string, string | undefined>;
type WorkerModule = { default: { fetch(request: Request, env: Env): Promise<Response> } };

const SERVICE = "https://portfolio-api-staging-abc123-ue.a.run.app";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const EMAIL = "worker-invoker-staging@test-project.iam.gserviceaccount.com";
const VISITOR = "203.0.113.7";
const DEFAULT_LIMIT = 9 * 1024 * 1024;
const MINUTE = 60_000;
// Stands in for part of a key in the settings that cannot be read.
const FRAGMENT = "fragment-that-must-not-be-echoed";

let keys: CryptoKeyPair;
let pem: string;
let worker: WorkerModule;
let google: () => Promise<Response>;
let api: (request: Request) => Promise<Response>;
let tokenCalls: { init: RequestInit; assertion: string }[];
let forwarded: Request[];
let issued: string[];
let bodies: string[];
let output: string[];

function toPem(der: ArrayBuffer): string {
  const lines = Buffer.from(der).toString("base64").match(/.{1,64}/g) ?? [];
  const label = "PRIVATE KEY";
  return [`-----BEGIN ${label}-----`, ...lines, `-----END ${label}-----`, ""].join("\n");
}

function env(over: Env = {}): Env {
  return {
    INVOKER_KEY_JSON: JSON.stringify({ client_email: EMAIL, private_key: pem }),
    CLOUD_RUN_URL: SERVICE,
    ...over,
  };
}

function tokenAnswer(): Response {
  const token = `test-id-token.${issued.length + 1}.${crypto.randomUUID()}`;
  issued.push(token);
  return Response.json({ id_token: token });
}

function visit(path: string, init: RequestInit = {}, ip: string | null = VISITOR): Request {
  const headers = new Headers(init.headers);
  if (ip !== null) headers.set("cf-connecting-ip", ip);
  return new Request(`https://api.staging.example${path}`, { ...init, headers });
}

async function send(request: Request, settings: Env = env()): Promise<Response> {
  const response = await worker.default.fetch(request, settings);
  bodies.push(await response.clone().text());
  return response;
}

function decode(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
}

function secrets(): string[] {
  const keyBody = pem.split("\n").slice(1, -2).join("");
  return [
    "PRIVATE KEY",
    keyBody.slice(100, 140),
    keyBody.slice(-60, -20),
    ...tokenCalls.flatMap(({ assertion }) => [assertion, assertion.split(".")[2]]),
    ...issued,
  ].filter(Boolean);
}

beforeAll(async () => {
  keys = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  pem = toPem(await crypto.subtle.exportKey("pkcs8", keys.privateKey));
});

beforeEach(async () => {
  vi.resetModules();
  worker = (await import("../worker.js")) as WorkerModule;
  tokenCalls = [];
  forwarded = [];
  issued = [];
  bodies = [];
  output = [];
  google = async () => tokenAnswer();
  api = async () => new Response("api ok", { status: 200 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === TOKEN_URL) {
        const assertion = new URLSearchParams(String(init.body)).get("assertion") ?? "";
        tokenCalls.push({ init, assertion });
        return google();
      }
      const request = input instanceof Request ? input : new Request(input, init);
      forwarded.push(request);
      return api(request);
    }),
  );
  for (const method of ["error", "warn", "log", "info", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      output.push(args.map(String).join(" "));
    });
  }
});

afterEach(() => {
  const printed = [...bodies, ...output].join("\n");
  for (const secret of secrets()) expect(printed).not.toContain(secret);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("settings", () => {
  it.each(["INVOKER_KEY_JSON", "CLOUD_RUN_URL"])("answers 503 without %s and calls nothing", async (name) => {
    const response = await send(visit("/api/v1/site"), env({ [name]: undefined }));

    expect(response.status).toBe(503);
    expect(await response.text()).toBe("Service unavailable");
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", `{"client_email": "a@b", "private_key": "${FRAGMENT}`],
    ["no email", JSON.stringify({ private_key: FRAGMENT })],
    ["no private key", JSON.stringify({ client_email: EMAIL })],
    ["a key that is not a key", JSON.stringify({ client_email: EMAIL, private_key: FRAGMENT })],
    ["empty", ""],
  ])("answers 503 for a key that is %s, without echoing it", async (_, value) => {
    const response = await send(visit("/api/v1/site"), env({ INVOKER_KEY_JSON: value }));

    expect(response.status).toBe(503);
    expect(await response.text()).toBe("Service unavailable");
    expect(output.join("\n")).not.toContain(FRAGMENT);
    expect(tokenCalls).toHaveLength(0);
    expect(forwarded).toHaveLength(0);
  });

  it.each([
    "http://portfolio-api-staging-abc123-ue.a.run.app",
    "https://example.com",
    "https://portfolio-api-staging-abc123-ue.a.run.app/api",
    "https://portfolio-api-staging-abc123-ue.a.run.app?x=1",
    "https://user:pass@portfolio-api-staging-abc123-ue.a.run.app",
    "https://portfolio-api-staging-abc123-ue.a.run.app:8443",
    "not a url",
  ])("answers 503 for the service address %s", async (value) => {
    const response = await send(visit("/api/v1/site"), env({ CLOUD_RUN_URL: value }));

    expect(response.status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("accepts the service address with a trailing slash", async () => {
    const response = await send(visit("/api/v1/site"), env({ CLOUD_RUN_URL: `${SERVICE}/` }));

    expect(response.status).toBe(200);
    expect(forwarded[0].url).toBe(`${SERVICE}/api/v1/site`);
  });

  it.each(["", "abc", "0", "-1", "1.5", "1e6", " 1000"])("answers 503 for a body limit of %j", async (value) => {
    const response = await send(visit("/api/v1/site"), env({ MAX_BODY_BYTES: value }));

    expect(response.status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Google ID token", () => {
  it("signs an RS256 assertion for the service and posts it as a JWT bearer grant", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-01T10:00:00Z") });
    const now = Math.floor(Date.now() / 1000);

    await send(visit("/api/v1/site"));

    expect(tokenCalls).toHaveLength(1);
    const { init, assertion } = tokenCalls[0];
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
    const form = new URLSearchParams(String(init.body));
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");

    const [header, claims, signature] = assertion.split(".");
    expect(decode(header)).toMatchObject({ alg: "RS256" });
    expect(decode(claims)).toEqual({
      iss: EMAIL,
      sub: EMAIL,
      aud: TOKEN_URL,
      target_audience: SERVICE,
      iat: now,
      exp: now + 3600,
    });
    const valid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      keys.publicKey,
      Buffer.from(signature, "base64url"),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(valid).toBe(true);
  });

  it("uses the service's origin as the audience when the address ends in a slash", async () => {
    await send(visit("/api/v1/site"), env({ CLOUD_RUN_URL: `${SERVICE}/` }));

    expect(decode(tokenCalls[0].assertion.split(".")[1]).target_audience).toBe(SERVICE);
  });

  it("reuses the token for 55 minutes, then fetches a new one", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-01T10:00:00Z") });

    await send(visit("/api/v1/site"));
    vi.advanceTimersByTime(55 * MINUTE - 1000);
    await send(visit("/api/v1/site"));
    expect(tokenCalls).toHaveLength(1);
    expect(forwarded[1].headers.get("x-serverless-authorization")).toBe(`Bearer ${issued[0]}`);

    vi.advanceTimersByTime(1000);
    await send(visit("/api/v1/site"));
    expect(tokenCalls).toHaveLength(2);
    expect(forwarded[2].headers.get("x-serverless-authorization")).toBe(`Bearer ${issued[1]}`);
  });

  it("fetches once for many requests that arrive together while cold", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    google = async () => {
      await gate;
      return tokenAnswer();
    };

    const waiting = Array.from({ length: 6 }, () => send(visit("/api/v1/site")));
    await vi.waitFor(() => expect(tokenCalls).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(forwarded).toHaveLength(0);
    release();
    const responses = await Promise.all(waiting);

    expect(responses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(tokenCalls).toHaveLength(1);
    for (const request of forwarded) {
      expect(request.headers.get("x-serverless-authorization")).toBe(`Bearer ${issued[0]}`);
    }
  });

  it.each([
    ["a network error", async () => Promise.reject(new TypeError("fetch failed"))],
    ["a refusal", async () => Response.json({ error: "invalid_grant" }, { status: 400 })],
    ["a server error", async () => new Response("no", { status: 500 })],
    ["a redirect", async () => new Response(null, { status: 302, headers: { location: "https://elsewhere.example" } })],
    ["no id_token", async () => Response.json({ access_token: "not-what-was-asked" })],
    ["a body that is not JSON", async () => new Response("<html>", { status: 200 })],
  ])("answers 503 after %s, and the next request asks again", async (_, failure) => {
    google = failure;

    const first = await send(visit("/api/v1/site"));
    expect(first.status).toBe(503);
    expect(await first.text()).toBe("Service unavailable");
    expect(tokenCalls).toHaveLength(1);
    expect(forwarded).toHaveLength(0);

    google = async () => tokenAnswer();
    const second = await send(visit("/api/v1/site"));
    expect(second.status).toBe(200);
    expect(tokenCalls).toHaveLength(2);
  });

  it("logs the status code of a refused token request and nothing more", async () => {
    google = async () => new Response("denied", { status: 403 });

    await send(visit("/api/v1/site"));

    expect(output.join("\n")).toContain("403");
    expect(output.join("\n")).not.toContain("denied");
  });

  it("answers 503 to every request waiting on a fetch that fails", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    google = async () => {
      await gate;
      return new Response("no", { status: 500 });
    };

    const waiting = Array.from({ length: 4 }, () => send(visit("/api/v1/site")));
    await vi.waitFor(() => expect(tokenCalls).toHaveLength(1));
    release();
    const responses = await Promise.all(waiting);

    expect(responses.map((response) => response.status)).toEqual([503, 503, 503, 503]);
    expect(tokenCalls).toHaveLength(1);
  });
});

describe("forwarding", () => {
  it("keeps the method, path, query string and body, and sends it to the service", async () => {
    const response = await send(
      visit("/api/v1/contact?from=form&x=1", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: '{"name":"A"}',
      }),
    );

    expect(response.status).toBe(200);
    expect(forwarded).toHaveLength(1);
    const request = forwarded[0];
    expect(request.url).toBe(`${SERVICE}/api/v1/contact?from=form&x=1`);
    expect(new URL(request.url).host).toBe(new URL(SERVICE).host);
    expect(request.headers.get("host")).toBeNull();
    expect(request.method).toBe("POST");
    expect(await request.text()).toBe('{"name":"A"}');
  });

  it("forwards /health", async () => {
    await send(visit("/health"));

    expect(forwarded.map((request) => request.url)).toEqual([`${SERVICE}/health`]);
  });

  it("replaces any client Authorization and X-Serverless-Authorization with its own token", async () => {
    await send(
      visit("/api/v1/admin/csrf", {
        headers: { authorization: "Bearer client-made", "x-serverless-authorization": "Bearer client-made" },
      }),
    );

    const headers = forwarded[0].headers;
    expect(headers.get("authorization")).toBeNull();
    expect(headers.get("x-serverless-authorization")).toBe(`Bearer ${issued[0]}`);
    expect([...headers.values()].join(" ")).not.toContain("client-made");
  });

  it("sets CF-Connecting-IP to the address Cloudflare gave, whatever else the client sent", async () => {
    await send(
      visit("/api/v1/site", {
        headers: {
          "x-forwarded-for": "198.51.100.1",
          "x-real-ip": "198.51.100.2",
          "true-client-ip": "198.51.100.3",
        },
      }),
    );

    expect(forwarded[0].headers.get("cf-connecting-ip")).toBe(VISITOR);
  });

  const located = (country: unknown, headers: Record<string, string> = {}) =>
    Object.assign(visit("/api/v1/cv/link", { headers }), country === undefined ? {} : { cf: { country } });

  it("sends the country Cloudflare found", async () => {
    await send(located("GB"));
    expect(forwarded[0].headers.get("x-visitor-country")).toBe("GB");
  });

  it("replaces a client's own X-Visitor-Country with the one Cloudflare found", async () => {
    await send(located("GB", { "X-Visitor-Country": "FR" }));
    expect(forwarded[0].headers.get("x-visitor-country")).toBe("GB");
  });

  it("never passes a client's own X-Visitor-Country on when Cloudflare found none", async () => {
    await send(located(undefined, { "X-Visitor-Country": "FR" }));
    expect(forwarded[0].headers.has("x-visitor-country")).toBe(false);
  });

  it.each([undefined, null, "", "gb", "GBR", "G", "T1", 12, ["GB"]])(
    "sends no country when Cloudflare's is %j",
    async (country) => {
      await send(located(country));
      expect(forwarded[0].headers.has("x-visitor-country")).toBe(false);
    },
  );

  it.each([null, ""])("refuses with 400 when cf-connecting-ip is %j and calls nothing", async (ip) => {
    const response = await send(visit("/api/v1/site", {}, ip));

    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("passes the Access token, Origin, Cookie and Content-Type through unchanged", async () => {
    const sent = {
      "cf-access-jwt-assertion": "eyJhbGciOiJSUzI1NiJ9.access.sig",
      origin: "https://staging.portfolio.example",
      cookie: "__Host-session=abc; __Host-csrf=def",
      "content-type": "application/json",
      "x-csrf-token": "def",
    };

    await send(visit("/api/v1/admin/sections", { method: "POST", headers: sent, body: "{}" }));

    for (const [name, value] of Object.entries(sent)) {
      expect(forwarded[0].headers.get(name)).toBe(value);
    }
  });

  it.each([
    "/",
    "/desk",
    "/api",
    "/apix",
    "/apix/v1/site",
    "/API/v1/site",
    "//api/v1/site",
    "/api/../desk",
    "/api/%2e%2e/desk",
    "/api/%2E%2E/desk",
    "/api/v1/../../desk",
    "/health/",
    "/healthx",
    "/health/../desk",
    "/healthz",
  ])("answers 404 for %s without calling Google or the service", async (path) => {
    const response = await send(visit(path));

    expect(response.status).toBe(404);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("answers 404 before it looks at the settings", async () => {
    const response = await send(visit("/desk"), {});

    expect(response.status).toBe(404);
  });

  it("refuses a body over the default limit with 413 and calls nothing", async () => {
    const response = await send(
      visit("/api/v1/admin/media", {
        method: "POST",
        headers: { "content-length": String(DEFAULT_LIMIT + 1) },
        body: "x",
      }),
    );

    expect(response.status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("forwards a body at the default limit", async () => {
    const response = await send(
      visit("/api/v1/admin/media", {
        method: "POST",
        headers: { "content-length": String(DEFAULT_LIMIT) },
        body: "x",
      }),
    );

    expect(response.status).toBe(200);
    expect(forwarded).toHaveLength(1);
  });

  it("uses MAX_BODY_BYTES when it is set", async () => {
    const small = env({ MAX_BODY_BYTES: "1000" });
    const post = (length: number) =>
      visit("/api/v1/contact", { method: "POST", headers: { "content-length": String(length) }, body: "x" });

    expect((await send(post(1001), small)).status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
    expect((await send(post(1000), small)).status).toBe(200);
  });

  it("forwards a body sent without Content-Length", async () => {
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("streamed"));
        controller.close();
      },
    });
    const request = visit("/api/v1/contact", { method: "POST", body: stream, duplex: "half" } as RequestInit);
    expect(request.headers.get("content-length")).toBeNull();

    const response = await send(request);

    expect(response.status).toBe(200);
    expect(await forwarded[0].text()).toBe("streamed");
  });

  it("refuses a Content-Length that is not a number with 400", async () => {
    const response = await send(
      visit("/api/v1/contact", { method: "POST", headers: { "content-length": "12abc" }, body: "x" }),
    );

    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("does not follow redirects, and returns the API's redirect to the visitor", async () => {
    const redirect = new Response(null, { status: 302, headers: { location: "https://elsewhere.example/" } });
    api = async () => redirect;

    const response = await send(visit("/api/v1/site"));

    expect(forwarded[0].redirect).toBe("manual");
    expect(response).toBe(redirect);
    expect(response.headers.get("location")).toBe("https://elsewhere.example/");
  });

  it("returns the API's response as it is", async () => {
    const answer = new Response('{"detail":"slow down"}', { status: 429, headers: { "retry-after": "30" } });
    api = async () => answer;

    const response = await send(visit("/api/v1/site"));

    expect(response).toBe(answer);
  });

  it("answers 502 when the service cannot be reached", async () => {
    api = async () => Promise.reject(new TypeError("fetch failed"));

    const response = await send(visit("/api/v1/site"));

    expect(response.status).toBe(502);
  });
});

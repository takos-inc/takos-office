// takos-secret-scan: synthetic — local issuer responses and session material only.
import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { createOfficeApp } from "../server.ts";
import { createOfficeStorageClient, runtimeStorageErrorResponse } from "../shared/runtime-storage.ts";

const origin = "https://office.example";
const issuer = "https://accounts.example";
const callbackPath = "/api/auth/callback";
const browser = { accept: "text/html,application/xhtml+xml,*/*;q=0.8" };
const env = {
  APP_URL: origin,
  OIDC_ISSUER_URL: issuer,
  OIDC_CLIENT_ID: "office-public",
  APP_SESSION_SECRET: "synthetic-office-session-secret",
  APP_CAPSULE_ID: "office_app",
  APP_WORKSPACE_ID: "internal_partition",
  TAKOS_SPACE_ID: "internal_partition",
  OBJECT_STORAGE_API_URL: "https://objects.example",
  OBJECT_STORAGE_ACCESS_TOKEN: "synthetic-object-service-token",
};
const member = {
  sub: "same-user",
  takosumi: { capsule_id: "office_app", app_role: "member" },
};

type Reply = () => Response | Promise<Response>;
const answer = (body: unknown, status = 200): Reply => () => Response.json(body, { status });
const unavailable: Reply = () => new Response("unavailable", { status: 503 });
const momentary: Array<[string, Reply]> = [
  ["500", () => new Response("error", { status: 500 })],
  ["503", unavailable],
  ["a 200 that is not JSON", () => new Response("<html>gateway</html>")],
  ["a dropped connection", () => Promise.reject(new TypeError("connection reset"))],
];
const outages: Array<[string, Reply]> = [
  ...momentary,
  ["429", () => new Response("slow down", { status: 429 })],
  ["a redirect", () => new Response(null, { status: 302 })],
];

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** The app with a sign-in service. Queued replies go first, then the standing reply. */
function setup() {
  const accounts = {
    userinfo: answer(member),
    token: answer({ access_token: "synthetic-access" }),
    queue: [] as Reply[],
    userinfoCalls: 0,
    tokenCalls: 0,
  };
  const objects = new Map<string, { body: string; etag: string }>();
  let storageCalls = 0;
  const mock = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === `${issuer}/oauth/token`) {
          accounts.tokenCalls++;
          return accounts.token();
        }
        if (url === `${issuer}/oauth/userinfo`) {
          accounts.userinfoCalls++;
          return (accounts.queue.shift() ?? accounts.userinfo)();
        }
        const object = new URL(url);
        expect(object.origin).toBe("https://objects.example");
        storageCalls++;
        if (object.pathname === "/o") {
          return Response.json({ objects: [...objects.keys()].map((key) => ({ key })), truncated: false });
        }
        const key = decodeURIComponent(object.pathname.slice(3));
        const stored = objects.get(key);
        if (init?.method === "PUT") {
          if (stored) return new Response(null, { status: 412 });
          const etag = `"fixture-${objects.size}"`;
          objects.set(key, { body: String(init.body), etag });
          return new Response(null, { status: 201, headers: { etag } });
        }
        return stored
          ? new Response(stored.body, { headers: { etag: stored.etag, "content-type": "application/json" } })
          : new Response(null, { status: 404 });
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  cleanups.push(() => mock.mockRestore());
  const { app } = createOfficeApp(env);
  const send = async (path: string, init?: RequestInit) =>
    app.fetch(new Request(`${origin}${path}`, init));
  const begin = async () => {
    const login = await send("/api/auth/login");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    return {
      path: `${callbackPath}?code=fixture-code&state=${encodeURIComponent(state)}`,
      cookie: login.headers.getSetCookie()[0]!.split(";", 1)[0]!,
    };
  };
  const finish = async (headers: Record<string, string> = {}) => {
    const { path, cookie } = await begin();
    return send(path, { headers: { ...headers, cookie } });
  };
  const signIn = async () => {
    const response = await finish();
    expect(response.status).toBe(302);
    return response.headers
      .getSetCookie()
      .find((line) => line.startsWith("takos_app_session="))!
      .split(";", 1)[0]!;
  };
  return { accounts, storageCalls: () => storageCalls, send, begin, finish, signIn };
}

async function expectUnavailable(response: Response) {
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "identity_provider_unavailable" });
  expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(response.headers.get("set-cookie")).toBeNull();
}

const contentPaths = [
  "/api/office/items",
  "/docs/api/documents",
  "/slide/api/presentations",
  "/sheet/api/spreadsheets",
];

describe("private content while the sign-in service fails", () => {
  test.each(momentary)("one momentary failure (%s) is hidden", async (_name, failure) => {
    const f = setup();
    const cookie = await f.signIn();
    const read = async (path: string) => {
      f.accounts.userinfoCalls = 0;
      expect((await f.send(path, { headers: { cookie } })).status).toBe(200);
      return f.accounts.userinfoCalls;
    };
    for (const path of contentPaths) {
      const usual = await read(path);
      f.accounts.queue = [failure];
      expect(await read(path)).toBe(usual + 1);
    }
  });

  test.each(outages)("%s is a retryable 503 and the same session works again", async (_name, failure) => {
    const f = setup();
    const cookie = await f.signIn();
    f.accounts.userinfo = failure;
    for (const path of contentPaths) {
      await expectUnavailable(await f.send(path, { headers: { cookie } }));
    }
    expect(f.storageCalls()).toBe(0);
    f.accounts.userinfo = answer(member);
    expect((await f.send(contentPaths[0]!, { headers: { cookie } })).status).toBe(200);
  });

  test("a service that hangs is asked once and costs one deadline", async () => {
    const f = setup();
    const cookie = await f.signIn();
    const deadline = new AbortController();
    const timeout = spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    cleanups.push(() => timeout.mockRestore());
    f.accounts.userinfoCalls = 0;
    f.accounts.userinfo = () =>
      new Promise((_, reject) => {
        deadline.signal.addEventListener("abort", () => reject(deadline.signal.reason));
        queueMicrotask(() => deadline.abort());
      });
    await expectUnavailable(await f.send("/docs/api/documents", { headers: { cookie } }));
    expect(f.accounts.userinfoCalls).toBe(1);
    expect(timeout.mock.calls).toEqual([[5_000]]);
  });

  test("the second attempt shares the first one's deadline", async () => {
    const f = setup();
    const cookie = await f.signIn();
    const timeout = spyOn(AbortSignal, "timeout");
    cleanups.push(() => timeout.mockRestore());
    f.accounts.userinfo = unavailable;
    f.accounts.userinfoCalls = 0;
    await expectUnavailable(await f.send("/docs/api/documents", { headers: { cookie } }));
    expect(f.accounts.userinfoCalls).toBe(2);
    expect(timeout).toHaveBeenCalledTimes(1);
  });

  test.each([401, 403])("a real %i refusal takes effect at once, without a second attempt", async (status) => {
    const f = setup();
    const cookie = await f.signIn();
    f.accounts.userinfo = answer({}, status);
    f.accounts.userinfoCalls = 0;
    const response = await f.send("/docs/api/documents", { headers: { cookie } });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: "reauthentication_required" });
    expect(f.accounts.userinfoCalls).toBe(1);
    expect(f.storageCalls()).toBe(0);
  });

  test("runtime storage reports an outage as an outage, not as a missing session", async () => {
    const f = setup();
    const cookie = await f.signIn();
    f.accounts.userinfo = unavailable;
    const client = createOfficeStorageClient(
      { ...env, TAKOSUMI_CONTROL_API_URL: "https://control.example" },
      new Request(`${origin}/docs/api/documents`, { headers: { cookie } }),
      "internal_partition",
    );
    const error = await client.ready().then(() => undefined, (reason: unknown) => reason);
    const response = runtimeStorageErrorResponse(error);
    expect(response?.status).toBe(503);
    expect(await response?.json()).toEqual({ error: "storage_runtime_unavailable" });
    expect(Number(response?.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("the sign-in callback", () => {
  test("a momentary UserInfo failure still signs the person in, with one code exchange", async () => {
    const f = setup();
    f.accounts.queue = [unavailable];
    expect((await f.finish(browser)).status).toBe(302);
    expect(f.accounts.userinfoCalls).toBe(2);
    expect(f.accounts.tokenCalls).toBe(1);
  });

  const failures: Array<{
    name: string;
    status: number;
    error: string;
    en: string;
    ja: string;
    arrange?: (accounts: ReturnType<typeof setup>["accounts"]) => void;
  }> = [
    {
      name: "an expired state", status: 400, error: "Invalid OAuth state",
      en: "Sign-in didn't finish", ja: "サインインが完了しませんでした",
    },
    {
      name: "a failed exchange", status: 502, error: "oauth_exchange_failed",
      en: "Couldn't confirm your sign-in", ja: "サインインを確認できませんでした",
      arrange: (accounts) => { accounts.token = unavailable; },
    },
    {
      name: "a UserInfo outage", status: 502, error: "oauth_userinfo_failed",
      en: "Couldn't confirm your sign-in", ja: "サインインを確認できませんでした",
      arrange: (accounts) => { accounts.userinfo = unavailable; },
    },
  ];

  test.each(failures)("$name: a page with a way forward for browsers, the same JSON for programs", async (failure) => {
    const f = setup();
    failure.arrange?.(f.accounts);
    const attempt = async (headers: Record<string, string>) => {
      const { path, cookie } = await f.begin();
      const clock = spyOn(Date, "now").mockReturnValue(Date.now() + (failure.arrange ? 0 : 601_000));
      try {
        return await f.send(path, { headers: { ...headers, cookie } });
      } finally {
        clock.mockRestore();
      }
    };

    const programs: Array<Record<string, string>> = [{}, { accept: "*/*" }, { accept: "application/json" }];
    let cleared: string | null = null;
    for (const headers of programs) {
      const response = await attempt(headers);
      expect(response.status).toBe(failure.status);
      expect(await response.json()).toEqual({ error: failure.error });
      cleared = response.headers.get("set-cookie");
      expect(cleared).toContain("takos_app_oauth_state=;");
    }
    f.accounts.tokenCalls = 0;
    await attempt({});
    expect(f.accounts.tokenCalls).toBe(failure.arrange ? 1 : 0);

    for (const [language, lang, title, again] of [
      ["ja,en-US;q=0.9", "ja", failure.ja, "もう一度サインイン"],
      ["en-US,ja;q=0.5", "en", failure.en, "Sign in again"],
      ["", "en", failure.en, "Sign in again"],
    ] as const) {
      const response = await attempt({ ...browser, "accept-language": language });
      expect(response.status).toBe(failure.status);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(response.headers.get("set-cookie")).toBe(cleared);
      const page = await response.text();
      expect(page).toContain(`<html lang="${lang}">`);
      expect(page).toContain(`<h1>${title}</h1>`);
      expect(page).toContain(`<a href="/api/auth/login">${again}</a>`);
      expect(page).not.toContain(failure.error);
    }
  });

  test("nothing from the address reaches the page", async () => {
    const f = setup();
    const hostile = encodeURIComponent('"><script>alert(1)</script>');
    const response = await f.send(
      `${callbackPath}?error=${hostile}&error_description=${hostile}&state=${hostile}&code=${hostile}`,
      { headers: { ...browser, "accept-language": 'ja"><script>' } },
    );
    expect(response.status).toBe(400);
    const page = await response.text();
    expect(page).not.toContain("<script");
    expect(page).not.toContain("alert(1)");
  });
});

test("an Interface credential on /mcp is refused only by the sign-in service itself", async () => {
  const f = setup();
  const valid = answer({
    token_use: "interface_oauth",
    sub: "principal",
    aud: `${origin}/mcp`,
    scope: "mcp.invoke",
    takosumi: {
      capsule_id: "office_app",
      interface_id: "interface",
      interface_binding_id: "binding",
      interface_resolved_revision: 1,
    },
  });
  const call = () =>
    f.send("/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        authorization: "Bearer taksrv_synthetic",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0", id: 1, method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "fixture", version: "1" } },
      }),
    });

  f.accounts.userinfo = valid;
  f.accounts.queue = [unavailable];
  expect((await call()).status).toBe(200);
  for (const [, failure] of outages) {
    f.accounts.userinfo = failure;
    await expectUnavailable(await call());
  }
  for (const status of [401, 403]) {
    f.accounts.userinfo = answer({}, status);
    f.accounts.userinfoCalls = 0;
    expect((await call()).status).toBe(401);
    expect(f.accounts.userinfoCalls).toBe(1);
  }
});

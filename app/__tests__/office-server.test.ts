import { expect, spyOn, test } from "bun:test";

import { createOfficeApp } from "../server.ts";
import * as takosStorage from "../shared/lib/takos-storage.ts";

const env = {
  ALLOW_UNAUTHENTICATED_ACCESS: "1",
  MCP_AUTH_TOKEN: "standalone-mcp",
  OBJECT_STORAGE_API_URL: "https://storage.example/o",
  OBJECT_STORAGE_ACCESS_TOKEN: "storage-token",
  TAKOS_SPACE_ID: "workspace-a",
};

test("root readiness proves object storage is reachable", async () => {
  let calls = 0;
  const { app } = createOfficeApp(env, {
    storageFetch: async (input, init) => {
      calls += 1;
      expect(String(input)).toContain(
        "https://storage.example/o?prefix=office%2Fv1%2Frecords%2Fworkspace-a%2F",
      );
      expect(new Headers(init?.headers).get("authorization")).toBe(
        "Bearer storage-token",
      );
      return Response.json({ objects: [], truncated: false });
    },
  });

  const response = await app.request("/healthz");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    status: "ok",
    service: "takos-office",
  });
  expect(calls).toBe(1);
});

test("root readiness fails closed when object storage is unavailable", async () => {
  const { app } = createOfficeApp(env, {
    storageFetch: async () => Response.json({}, { status: 503 }),
  });
  const response = await app.request("/healthz");
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({
    error: "object_storage_unavailable",
  });
});

test("managed owner rejects a caller-selected Workspace on every UI API", async () => {
  const { app } = createOfficeApp({
    ...env,
    APP_WORKSPACE_ID: "workspace-a",
  });
  const office = await app.request(
    "/api/office/items?space_id=workspace-other",
  );
  const docs = await app.request(
    "/docs/api/documents?space_id=workspace-other",
  );
  expect(office.status).toBe(403);
  expect(docs.status).toBe(403);
  expect(await office.json()).toEqual({ error: "workspace_owner_mismatch" });
  expect(await docs.json()).toEqual({ error: "workspace_owner_mismatch" });
});

const CONTENT_ROUTES = [
  "/api/office/items",
  "/api/office/search",
  "/docs/api/documents",
  "/slide/api/presentations",
  "/sheet/api/spreadsheets",
];

test("an app without APP_WORKSPACE_ID stays pinned to its configured namespace on every content API", async () => {
  const emptyBucket = {
    head: async () => null,
    get: async () => null,
    put: async () => ({ httpEtag: '"empty-folder"' }),
    delete: async () => {},
    list: async () => ({ objects: [], truncated: false }),
  };
  const bucketEnv = {
    ALLOW_UNAUTHENTICATED_ACCESS: "1",
    APP_CAPSULE_ID: "office_app",
    BUCKET: emptyBucket,
  } as unknown as Record<string, string | undefined>;
  for (const [appEnv, own] of [
    [{ ...env, APP_CAPSULE_ID: "office_app" }, "workspace-a"],
    [bucketEnv, "default"],
  ] as const) {
    const requested: string[] = [];
    const { app } = createOfficeApp(appEnv, appEnv === bucketEnv ? {} : {
      storageFetch: async (input, init) => {
        requested.push(String(input));
        if (new URL(String(input)).searchParams.has("prefix")) {
          return Response.json({ objects: [], truncated: false });
        }
        return init?.method === "PUT"
          ? new Response(null, { status: 201, headers: { etag: '"empty-folder"' } })
          : new Response(null, { status: 404 });
      },
    });
    for (const path of CONTENT_ROUTES) {
      for (const parameter of ["space_id", "spaceId"]) {
        const denied = await app.request(`${path}?${parameter}=workspace-other`);
        expect([path, denied.status]).toEqual([path, 403]);
        expect(await denied.json()).toEqual({ error: "workspace_owner_mismatch" });
      }
      expect(requested).toEqual([]);
      for (const query of ["", `?space_id=${own}`]) {
        expect([path, (await app.request(path + query)).status]).toEqual([path, 200]);
      }
      requested.length = 0;
    }
  }
});

test("an app without any storage namespace does not let the caller choose one", async () => {
  let calls = 0;
  const { app } = createOfficeApp(
    { ...env, APP_CAPSULE_ID: "office_app", TAKOS_SPACE_ID: undefined },
    { storageFetch: async () => { calls += 1; return Response.json({ objects: [], truncated: false }); } },
  );
  for (const path of CONTENT_ROUTES) {
    const response = await app.request(`${path}?space_id=workspace-other`);
    expect([path, response.status]).toEqual([path, 503]);
    expect(await response.json()).toEqual({ error: "app_storage_namespace_not_configured" });
  }
  expect(calls).toBe(0);
});

test("only the root worker owns MCP and readiness routes", async () => {
  const { app } = createOfficeApp(env);
  for (const path of [
    "/docs/mcp",
    "/docs/healthz",
    "/slide/mcp",
    "/slide/health",
    "/sheet/mcp",
    "/sheet/healthz",
  ]) {
    expect((await app.request(path)).status).toBe(404);
  }
});


test("Suite APIs expose storage failure without a successful empty collection", async () => {
  const { app } = createOfficeApp(env, {
    storageFetch: async () => { throw new Error("private upstream failure"); },
  });
  for (const path of ["/api/office/items", "/api/office/search?q=report"]) {
    const response = await app.request(path);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "office_items_unavailable" });
  }
});

test("Suite APIs distinguish healthy empty collections from unavailable data", async () => {
  const { app } = createOfficeApp(env, {
    storageFetch: async (input, init) => {
      if (new URL(String(input)).searchParams.has("prefix")) {
        return Response.json({ objects: [], truncated: false });
      }
      return init?.method === "PUT"
        ? new Response(null, { status: 201, headers: { etag: '"empty-folder"' } })
        : new Response(null, { status: 404 });
    },
  });
  for (const path of ["/api/office/items", "/api/office/search?q=report"]) {
    const response = await app.request(path);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [] });
  }
});

test("Sheet APIs propagate storage failures instead of returning 404 or deleted:false", async () => {
  const { app } = createOfficeApp(env, {
    storageFetch: async () => new Response("storage down", { status: 503 }),
  });

  const getRes = await app.request("/sheet/api/spreadsheets/s1");
  expect(getRes.status).toBe(500);
  expect(await getRes.json()).toEqual({ error: "internal_error" });

  const patchRes = await app.request("/sheet/api/spreadsheets/s1", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      "if-match": '"rev-1"',
    },
    body: JSON.stringify({ title: "Renamed" }),
  });
  expect(patchRes.status).toBe(500);

  const putRes = await app.request("/sheet/api/spreadsheets/s1", {
    method: "PUT",
    headers: {
      "content-type": "application/json",
      "if-match": '"rev-1"',
    },
    body: JSON.stringify({
      id: "s1",
      title: "Sheet",
      activeSheetId: "sheet-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      sheets: [
        {
          id: "sheet-1",
          name: "Sheet 1",
          cells: {},
          colWidths: {},
          rowHeights: {},
        },
      ],
    }),
  });
  expect(putRes.status).toBe(500);

  const deleteRes = await app.request("/sheet/api/spreadsheets/s1", {
    method: "DELETE",
    headers: { "if-match": '"rev-1"' },
  });
  expect(deleteRes.status).toBe(500);
  expect(await deleteRes.json()).toEqual({ error: "internal_error" });
});

test("Slide PATCH propagates storage failures instead of returning 404", async () => {
  let putAttempted = false;
  const record = {
    schema: "takos.office.object-record.v1",
    revision: "rev-1",
    file: {
      id: "file-p1",
      name: "p1.takosslide",
      parentId: "folder-slide",
      type: "file",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
    content: JSON.stringify({
      id: "p1",
      title: "Deck",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      slides: [],
    }),
  };
  const folder = {
    schema: "takos.office.object-record.v1",
    revision: "rev-f1",
    file: {
      id: "folder-slide",
      name: "takos-slide",
      type: "folder",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    },
  };
  const { app } = createOfficeApp(env, {
    storageFetch: async (input, init) => {
      const url = new URL(String(input));
      if (url.searchParams.has("prefix")) {
        return Response.json({
          objects: [
            { key: "office/v1/records/workspace-a/folder-slide.json" },
            { key: "office/v1/records/workspace-a/file-p1.json" },
          ],
          truncated: false,
        });
      }
      if (init?.method === "PUT") {
        putAttempted = true;
        return new Response("storage down", { status: 503 });
      }
      if (url.pathname.includes("folder-slide.json")) {
        return new Response(JSON.stringify(folder), {
          headers: { etag: '"etag-f1"', "content-type": "application/json" },
        });
      }
      if (url.pathname.includes("file-p1.json")) {
        return new Response(JSON.stringify(record), {
          headers: { etag: '"etag-p1"', "content-type": "application/json" },
        });
      }
      return new Response(null, { status: 404 });
    },
  });

  const patchRes = await app.request("/slide/api/presentations/p1", {
    method: "PATCH",
    headers: {
      "content-type": "application/json",
      "if-match": '"2026-01-01T00:00:00.000Z"',
    },
    body: JSON.stringify({ title: "Renamed" }),
  });
  expect(putAttempted).toBe(true);
  expect(patchRes.status).toBe(500);
});

test("OAuth callback returns 502 and clears state cookie on token exchange failure", async () => {
  const { app } = createOfficeApp({
    OIDC_ISSUER_URL: "https://accounts.example",
    OIDC_CLIENT_ID: "office-client",
    APP_SESSION_SECRET: "synthetic-office-session-secret-0123456789",
  });
  const login = await app.request("https://office.example/api/auth/login");
  expect(login.status).toBe(302);
  const stateCookie = (login.headers.get("set-cookie") ?? "")
    .split(";")[0]
    .replace("takos_app_oauth_state=", "");
  const state = new URL(login.headers.get("location") ?? "").searchParams.get("state");

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("accounts down");
  }) as unknown as typeof fetch;
  try {
    const callback = await app.request(
      `https://office.example/api/auth/callback?code=abc&state=${encodeURIComponent(state ?? "")}`,
      { headers: { cookie: `takos_app_oauth_state=${stateCookie}` } },
    );
    expect(callback.status).toBe(502);
    expect(await callback.json()).toEqual({ error: "oauth_exchange_failed" });
    expect(callback.headers.get("set-cookie")).toContain(
      "takos_app_oauth_state=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("Office shell root sets baseline security headers", async () => {
  const { app } = createOfficeApp(env);
  const res = await app.request("/");
  expect(res.status).toBe(200);
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  expect(res.headers.get("x-frame-options")).toBe("DENY");
  expect(res.headers.get("referrer-policy")).toBe("no-referrer");
});

test("standalone /mcp rejects unauthenticated requests with arbitrary space_id before allocating storage clients", async () => {
  let storageCalls = 0;
  const requestedPrefixes: string[] = [];
  const { app } = createOfficeApp(env, {
    storageFetch: async (input, init) => {
      storageCalls += 1;
      const url = new URL(String(input));
      const prefix = url.searchParams.get("prefix");
      if (prefix) {
        requestedPrefixes.push(prefix);
        return Response.json({ objects: [], truncated: false });
      }
      return init?.method === "PUT"
        ? new Response(null, { status: 201, headers: { etag: '"empty-folder"' } })
        : new Response(null, { status: 404 });
    },
  });

  const clientSpy = spyOn(takosStorage, "createTakosStorageClient");
  try {
    // Flood with unique unauthenticated space_id values across GET and POST.
    for (let i = 0; i < 100; i += 1) {
      const spaceId = `unauth-space-${i}-${"x".repeat(64)}`;
      const res = await app.request(
        `https://office.example/mcp?space_id=${encodeURIComponent(spaceId)}`,
        {
          method: i % 2 === 0 ? "POST" : "GET",
          headers: i % 3 === 0 ? { authorization: "Bearer wrong-token" } : {},
          ...(i % 2 === 0 ? { body: "{}" } : {}),
        },
      );
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "Unauthorized" });
    }
    expect(clientSpy).toHaveBeenCalledTimes(0);
    expect(storageCalls).toBe(0);

    // Positive control: authenticated standalone /mcp still routes to caller space_id.
    const authed = await app.request(
      "https://office.example/mcp?space_id=workspace-b",
      {
        method: "POST",
        headers: {
          authorization: "Bearer standalone-mcp",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "docs_list", arguments: {} },
        }),
      },
    );
    expect(authed.status).toBe(200);
    expect(await authed.text()).not.toContain('"isError":true');
    expect(clientSpy).toHaveBeenCalledTimes(1);
    expect(requestedPrefixes).toContain("office/v1/records/workspace-b/");
  } finally {
    clientSpy.mockRestore();
  }
});

test("Interface OAuth /mcp invokes UserInfo exactly once per authorized request", async () => {
  let userInfoCalls = 0;
  const { app } = createOfficeApp(
    {
      APP_URL: "https://office.example",
      OIDC_ISSUER_URL: "https://accounts.example",
      APP_WORKSPACE_ID: "workspace_a",
      APP_CAPSULE_ID: "capsule_office",
      OBJECT_STORAGE_API_URL: "https://storage.example/o",
      OBJECT_STORAGE_ACCESS_TOKEN: "storage-call-token",
      TAKOS_SPACE_ID: "workspace_a",
    },
    {
      interfaceUserInfoFetch: async () => {
        userInfoCalls += 1;
        return Response.json({
          token_use: "interface_oauth",
          sub: "principal_office",
          aud: "https://office.example/mcp",
          scope: "mcp.invoke",
          takosumi: {
            workspace_id: "workspace_a",
            capsule_id: "capsule_office",
            interface_id: "interface_office_mcp",
            interface_binding_id: "binding_office_mcp",
            interface_resolved_revision: 4,
          },
        });
      },
    },
  );
  const res = await app.fetch(
    new Request("https://office.example/mcp", {
      method: "POST",
      headers: {
        accept: "application/json, text/event-stream",
        authorization: "Bearer taksrv_single_check",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "office-test", version: "1.0.0" },
        },
      }),
    }),
  );
  expect(res.status).toBe(200);
  expect(userInfoCalls).toBe(1);
});

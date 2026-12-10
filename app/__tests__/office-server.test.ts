import { expect, test } from "bun:test";

import { createOfficeApp } from "../server.ts";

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

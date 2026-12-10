import { describe, expect, test } from "bun:test";
import { createOfficeApp } from "../server.ts";
import type { OfficeObjectBucketBinding } from "../shared/runtime-storage.ts";

function createMockEdgeBucket(): OfficeObjectBucketBinding {
  const store = new Map<
    string,
    { body: string; contentType: string; etag: string }
  >();
  let version = 0;

  function preconditionError(): Error {
    const error = new Error("precondition failed");
    error.name = "precondition_failed";
    return error;
  }

  return {
    async head(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        etag: entry.etag,
        contentType: entry.contentType,
      };
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      const bytes = new TextEncoder().encode(entry.body);
      return {
        key,
        etag: entry.etag,
        contentType: entry.contentType,
        body: new Blob([bytes]).stream(),
      };
    },
    async put(key, body, options) {
      if (typeof body !== "string" && !(body instanceof ArrayBuffer)) {
        throw new TypeError("EdgeObjects.put requires string, ArrayBuffer, or stream");
      }
      if (options) {
        const allowed = new Set(["contentLength", "contentType", "ifMatch", "ifNoneMatch"]);
        for (const optionKey of Object.keys(options)) {
          if (!allowed.has(optionKey)) {
            throw new TypeError(`Unexpected put option: ${optionKey}`);
          }
        }
      }
      const existing = store.get(key);
      if (options?.ifNoneMatch === "*" && existing) {
        throw preconditionError();
      }
      if (options?.ifMatch !== undefined && existing?.etag !== options.ifMatch) {
        throw preconditionError();
      }
      const text =
        typeof body === "string" ? body : new TextDecoder().decode(body);
      version += 1;
      const etag = `"v${version}"`;
      store.set(key, {
        body: text,
        contentType: options?.contentType ?? "application/json; charset=utf-8",
        etag,
      });
      return { key, etag };
    },
    async delete(key) {
      store.delete(key);
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      const objects = [...store.keys()]
        .filter((key) => key.startsWith(prefix))
        .sort()
        .map((key) => ({ key }));
      return { objects, truncated: false };
    },
  };
}

describe("embedded Edge ObjectBucket storage", () => {
  test("serves healthz, document CRUD, shell items/search, and MCP from bound BUCKET", async () => {
    const bucket = createMockEdgeBucket();
    const env = {
      ALLOW_UNAUTHENTICATED_ACCESS: "1",
      MCP_AUTH_TOKEN: "test-mcp-token-0123456789abcdef",
      TAKOS_SPACE_ID: "ws_edge_demo",
      BUCKET: bucket,
    } as unknown as Record<string, string | undefined>;
    const { app } = createOfficeApp(env);

    const health = await app.fetch(new Request("https://office.example/healthz"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({
      status: "ok",
      service: "takos-office",
    });

    const created = await app.fetch(
      new Request("https://office.example/docs/api/documents", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "Edge Welcome Doc" }),
      }),
    );
    expect(created.status).toBe(201);
    const doc = (await created.json()) as { id: string; title: string };
    expect(doc.title).toBe("Edge Welcome Doc");

    const fetched = await app.fetch(
      new Request(`https://office.example/docs/api/documents/${doc.id}`),
    );
    expect(fetched.status).toBe(200);
    const etag = fetched.headers.get("etag");
    expect(etag).toBeTruthy();
    const fetchedDoc = (await fetched.json()) as { title: string };
    expect(fetchedDoc.title).toBe("Edge Welcome Doc");

    const itemsRes = await app.fetch(
      new Request("https://office.example/api/office/items"),
    );
    expect(itemsRes.status).toBe(200);
    const items = (await itemsRes.json()) as { items: Array<{ id: string }> };
    expect(items.items.some((item) => item.id === doc.id)).toBe(true);

    const mcpRes = await app.fetch(
      new Request("https://office.example/mcp", {
        method: "POST",
        headers: {
          authorization: "Bearer test-mcp-token-0123456789abcdef",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "test", version: "1.0.0" },
          },
        }),
      }),
    );
    expect(mcpRes.status).toBe(200);

    const staleDelete = await app.fetch(
      new Request(`https://office.example/docs/api/documents/${doc.id}`, {
        method: "DELETE",
        headers: { "if-match": '"stale-revision"' },
      }),
    );
    expect(staleDelete.status).toBe(409);

    const deleted = await app.fetch(
      new Request(`https://office.example/docs/api/documents/${doc.id}`, {
        method: "DELETE",
        headers: { "if-match": etag! },
      }),
    );
    expect(deleted.status).toBe(200);
    expect(
      (
        await app.fetch(
          new Request(`https://office.example/docs/api/documents/${doc.id}`),
        )
      ).status,
    ).toBe(404);
  });

  test("fails closed when OBJECT_STORAGE_API_URL is set without token even if BUCKET is bound", async () => {
    const bucket = createMockEdgeBucket();
    const env = {
      ALLOW_UNAUTHENTICATED_ACCESS: "1",
      MCP_ALLOW_UNAUTHENTICATED: "1",
      OBJECT_STORAGE_API_URL: "https://storage.example/o",
      TAKOS_SPACE_ID: "ws_edge_demo",
      BUCKET: bucket,
    } as unknown as Record<string, string | undefined>;
    const { app } = createOfficeApp(env);

    const health = await app.fetch(new Request("https://office.example/healthz"));
    expect(health.status).toBe(503);
  });
});

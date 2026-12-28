import { describe, expect, test } from "bun:test";
import { createOfficeApp } from "../server.ts";
import type { OfficeObjectBucketBinding } from "../shared/runtime-storage.ts";

function createMockEdgeBucket(): OfficeObjectBucketBinding {
  const store = new Map<
    string,
    { body: string; contentType: string; etag: string }
  >();
  let version = 0;

  return {
    async head(key) {
      const entry = store.get(key);
      if (!entry) return null;
      return {
        key,
        etag: entry.etag,
        httpEtag: `"${entry.etag}"`,
        httpMetadata: { contentType: entry.contentType },
      };
    },
    async get(key) {
      const entry = store.get(key);
      if (!entry) return null;
      const bytes = new TextEncoder().encode(entry.body);
      return {
        key,
        etag: entry.etag,
        httpEtag: `"${entry.etag}"`,
        httpMetadata: { contentType: entry.contentType },
        body: new Blob([bytes]).stream(),
      };
    },
    async put(key, body, options) {
      if (typeof body !== "string" && !(body instanceof ArrayBuffer)) {
        throw new TypeError("R2Bucket.put requires string, ArrayBuffer, or stream");
      }
      if (options) {
        const allowed = new Set(["httpMetadata", "customMetadata", "onlyIf"]);
        for (const optionKey of Object.keys(options)) {
          if (!allowed.has(optionKey)) {
            throw new TypeError(`Unexpected R2 put option: ${optionKey}`);
          }
        }
      }
      const existing = store.get(key);
      for (const tag of Object.values(options?.onlyIf ?? {})) {
        if (tag?.includes('"')) throw new TypeError("R2 conditional ETags must be unquoted");
      }
      if (existing && (options?.onlyIf?.etagDoesNotMatch === "*" ||
        existing.etag === options?.onlyIf?.etagDoesNotMatch)) {
        return null;
      }
      if (
        options?.onlyIf?.etagMatches !== undefined &&
        (!existing ||
          existing.etag !== options.onlyIf.etagMatches)
      ) {
        return null;
      }
      const text =
        typeof body === "string" ? body : new TextDecoder().decode(body);
      version += 1;
      const etag = `v${version}`;
      store.set(key, {
        body: text,
        contentType:
          options?.httpMetadata?.contentType ??
          "application/json; charset=utf-8",
        etag,
      });
      return {
        key,
        etag,
        httpEtag: `"${etag}"`,
        httpMetadata: {
          contentType:
            options?.httpMetadata?.contentType ??
            "application/json; charset=utf-8",
        },
      };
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

  test("maps R2Bucket onlyIf null returns to HTTP 412 and keeps worker-manifest.json SHA-256 pinned", async () => {
    const { createHash } = await import("node:crypto");
    const { readFile } = await import("node:fs/promises");
    const { createBucketStorageFetch } = await import(
      "../shared/runtime-storage.ts"
    );
    const bucket = createMockEdgeBucket();
    const fetchImpl = createBucketStorageFetch(bucket);

    const first = await fetchImpl("https://bucket.internal/o/doc.json", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-none-match": "*",
      },
      body: JSON.stringify({ v: 1 }),
    });
    expect(first.status).toBe(200);
    const etag1 = first.headers.get("etag");
    expect(etag1).toBe('"v1"');

    const dup = await fetchImpl("https://bucket.internal/o/doc.json", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-none-match": "*",
      },
      body: JSON.stringify({ v: 2 }),
    });
    expect(dup.status).toBe(412);

    const stale = await fetchImpl("https://bucket.internal/o/doc.json", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-match": '"wrong"',
      },
      body: JSON.stringify({ v: 2 }),
    });
    expect(stale.status).toBe(412);

    const updated = await fetchImpl("https://bucket.internal/o/doc.json", {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        "if-match": etag1!,
      },
      body: JSON.stringify({ v: 2 }),
    });
    expect(updated.status).toBe(200);
    expect(updated.headers.get("etag")).toBe('"v2"');
    for (const header of [etag1!, 'W/"v2"', '"v1", "v2"', '"*"', "", '"v2', "v2"]) {
      const refused = await fetchImpl("https://bucket.internal/o/doc.json", {
        method: "PUT", headers: { "if-match": header }, body: "stale",
      });
      expect(refused.status).toBe(412);
    }
    const duplicate = await fetchImpl("https://bucket.internal/o/doc.json", {
      method: "PUT", headers: { "if-none-match": '"v2"' }, body: "duplicate",
    });
    expect(duplicate.status).toBe(412);
    const invalidDelete = await fetchImpl("https://bucket.internal/o/doc.json", {
      method: "DELETE", headers: { "if-match": 'W/"v2"' },
    });
    expect(invalidDelete.status).toBe(412);
    const saved = await fetchImpl("https://bucket.internal/o/doc.json");
    expect(saved.headers.get("etag")).toBe('"v2"');
    expect(await saved.json()).toEqual({ v: 2 });

    const manifestBytes = await readFile(
      new URL(
        "../../deploy/takoform-edge-v2/artifacts/worker-manifest.json",
        import.meta.url,
      ),
    );
    const variablesTf = await readFile(
      new URL("../../deploy/takoform-edge-v2/variables.tf", import.meta.url),
      "utf8",
    );
    const sha = createHash("sha256").update(manifestBytes).digest("hex");
    expect(variablesTf).toContain(`default     = "${sha}"`);
  });

  test("standalone BUCKET-backed /mcp rejects unauthenticated arbitrary space_id before touching BUCKET", async () => {
    let bucketCalls = 0;
    const rawBucket = createMockEdgeBucket();
    const countedBucket: OfficeObjectBucketBinding = {
      head: (key) => { bucketCalls += 1; return rawBucket.head(key); },
      get: (key) => { bucketCalls += 1; return rawBucket.get(key); },
      put: (key, body, options) => { bucketCalls += 1; return rawBucket.put(key, body, options); },
      delete: (key) => { bucketCalls += 1; return rawBucket.delete(key); },
      list: (options) => { bucketCalls += 1; return rawBucket.list(options); },
    };
    const env = {
      ALLOW_UNAUTHENTICATED_ACCESS: "1",
      MCP_AUTH_TOKEN: "test-mcp-token-0123456789abcdef",
      TAKOS_SPACE_ID: "ws_edge_demo",
      BUCKET: countedBucket,
    } as unknown as Record<string, string | undefined>;
    const { app } = createOfficeApp(env);

    for (let i = 0; i < 50; i += 1) {
      const res = await app.fetch(
        new Request(`https://office.example/mcp?space_id=unauth-${i}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        }),
      );
      expect(res.status).toBe(401);
    }
    expect(bucketCalls).toBe(0);

    const authed = await app.fetch(
      new Request("https://office.example/mcp?space_id=ws_custom", {
        method: "POST",
        headers: {
          authorization: "Bearer test-mcp-token-0123456789abcdef",
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "docs_list", arguments: {} },
        }),
      }),
    );
    expect(authed.status).toBe(200);
    expect(bucketCalls).toBeGreaterThan(0);
  });
});

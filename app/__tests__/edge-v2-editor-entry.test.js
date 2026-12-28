import { describe, expect, test } from "bun:test";
import worker from "../../deploy/takoform-edge-v2/artifacts/worker/index.mjs";
import docsAssets from "../../deploy/takoform-edge-v2/artifacts/worker/assets-docs.mjs";

const origin = "https://office.example.test";
const request = (path, method = "GET", accept = "*/*") =>
  new Request(`${origin}${path}`, { method, headers: { accept } });

describe("Edge v2 Office editor entry URLs", () => {
  for (const editor of ["docs", "slide", "sheet"]) {
    test(`${editor} canonicalizes the bare GET and HEAD paths`, async () => {
      const path = `/${editor}?space_id=workspace%2Fone&new=1`;
      for (const method of ["GET", "HEAD"]) {
        const response = await worker.fetch(request(path, method, "text/html"), {}, {});
        expect(response.status).toBe(308);
        expect(response.headers.get("location")).toBe(
          `${origin}/${editor}/?space_id=workspace%2Fone&new=1`,
        );
        expect((await response.arrayBuffer()).byteLength).toBe(0);
      }

      const index = await worker.fetch(request(`/${editor}/`), {}, {});
      expect(index.status).toBe(200);
      expect(index.headers.get("content-type")?.startsWith("text/html")).toBe(true);
      expect((await index.text()).length).toBeGreaterThan(0);
    });
  }

  test("deep routes and JavaScript assets keep their existing behavior", async () => {
    const deep = await worker.fetch(request("/docs/deep?space_id=qa", "GET", "text/html"), {}, {});
    expect(deep.status).toBe(200);
    expect(deep.headers.get("content-type")?.startsWith("text/html")).toBe(true);

    const key = Object.keys(docsAssets).find((path) => /^docs\/assets\/.+\.js$/u.test(path));
    expect(key).toBeDefined();
    const js = await worker.fetch(request(`/${key}`), {}, {});
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")?.startsWith("text/javascript")).toBe(true);
    expect((await js.arrayBuffer()).byteLength).toBeGreaterThan(0);
    const head = await worker.fetch(request(`/${key}`, "HEAD"), {}, {});
    expect(head.status).toBe(200);
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    const post = await worker.fetch(request("/docs", "POST"), {}, {});
    expect(post.status).toBe(404);
  });
});

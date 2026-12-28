/**
 * Multi-module pure Web-Standard ESM bundler for Takos Office Edge 2.0.0.
 *
 * Splits the three editor SPA asset maps into separate ES modules so every
 * artifact stays well below the 16 MiB per-file limit and 128 MiB total limit
 * of Worker/2.0.0, with zero static node:* or cloudflare:* imports, and emits
 * `deploy/takoform-edge-v2/artifacts/worker-manifest.json` (`moduleType: "esm"`).
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { build, stop } from "esbuild";

type StaticAsset = { contentType: string; body: string };

const rootDir = new URL("../", import.meta.url);
const artifactsDir = new URL(
  "../deploy/takoform-edge-v2/artifacts/",
  import.meta.url,
);
const outDir = new URL("worker/", artifactsDir);
const tempEntryFile = new URL(
  "../dist/edge-worker-entry.generated.ts",
  import.meta.url,
);

const DEFAULT_BASE_URL = process.env.EDGE_V2_ARTIFACT_BASE_URL?.replace(
  /\/+$/u,
  "",
);
if (
  !DEFAULT_BASE_URL ||
  !/^https:\/\/raw\.githubusercontent\.com\/takos-inc\/takos-office\/[0-9a-f]{40}\/deploy\/takoform-edge-v2\/artifacts\/worker$/u.test(
    DEFAULT_BASE_URL,
  )
) {
  throw new Error(
    "EDGE_V2_ARTIFACT_BASE_URL must pin the immutable raw GitHub artifact directory to a 40-character source commit SHA",
  );
}

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const editors = ["docs", "slide", "sheet"] as const;

function contentTypeFor(path: string): string {
  if (path.endsWith(".html")) return "text/html; charset=utf-8";
  if (path.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (path.endsWith(".css")) return "text/css; charset=utf-8";
  if (path.endsWith(".json")) return "application/json; charset=utf-8";
  if (path.endsWith(".webmanifest")) {
    return "application/manifest+json; charset=utf-8";
  }
  if (path.endsWith(".svg")) return "image/svg+xml";
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".jpg") || path.endsWith(".jpeg")) return "image/jpeg";
  if (path.endsWith(".webp")) return "image/webp";
  if (path.endsWith(".ico")) return "image/x-icon";
  if (path.endsWith(".woff2")) return "font/woff2";
  if (path.endsWith(".woff")) return "font/woff";
  return "application/octet-stream";
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(
      ...bytes.subarray(offset, offset + chunkSize),
    );
  }
  return btoa(binary);
}

async function collectAssets(
  dir: URL,
  prefix: string,
  target: Record<string, StaticAsset>,
): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    const relativePath = `${prefix}${entry.name}`;
    const url = new URL(entry.name, dir);
    if (entry.isDirectory()) {
      await collectAssets(
        new URL(`${entry.name}/`, dir),
        `${relativePath}/`,
        target,
      );
      continue;
    }
    if (!entry.isFile()) continue;
    const bytes = await readFile(url);
    target[relativePath] = {
      contentType: contentTypeFor(relativePath),
      body: bytesToBase64(bytes),
    };
  }
}

function createEdgeEntrySource(publicAssets: Record<string, StaticAsset>): string {
  return `import { createOfficeApp } from "../app/server.ts";
import docsAssets from "./assets-docs.mjs";
import slideAssets from "./assets-slide.mjs";
import sheetAssets from "./assets-sheet.mjs";

const EDITORS = ${JSON.stringify(editors)};
const PUBLIC_ASSETS = ${JSON.stringify(publicAssets)};
const ASSET_GROUPS = [PUBLIC_ASSETS, docsAssets, slideAssets, sheetAssets];

function ownAsset(assetPath) {
  for (const group of ASSET_GROUPS) {
    if (Object.hasOwn(group, assetPath)) return group[assetPath];
  }
  return undefined;
}

function decodeBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function isNavigationRequest(request) {
  return request.method === "GET" &&
    (request.headers.get("accept") ?? "").includes("text/html");
}

function hasFileExtension(pathname) {
  const segment = pathname.split("/").pop() ?? "";
  return segment.includes(".");
}

function cacheControlFor(assetPath) {
  if (assetPath.endsWith("index.html") || assetPath.endsWith(".webmanifest")) {
    return "no-cache";
  }
  if (EDITORS.some((editor) => assetPath.startsWith(editor + "/assets/"))) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=86400";
}

function isAppRoute(pathname) {
  if (pathname === "/" || pathname === "/mcp" || pathname === "/health" || pathname === "/healthz") {
    return true;
  }
  if (pathname.includes("/api/") || pathname.includes("/files/")) return true;
  return false;
}

function resolveAssetPath(pathname) {
  let p;
  try {
    p = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (p === "" || p === "/") return "index.html";
  if (p.endsWith("/")) p += "index.html";
  return p.startsWith("/") ? p.slice(1) : p;
}

function spaFallback(pathname) {
  const seg = pathname.split("/")[1];
  return EDITORS.includes(seg) ? seg + "/index.html" : null;
}

function assetResponse(assetPath, request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: "GET, HEAD" },
    });
  }
  const asset = ownAsset(assetPath);
  if (!asset) return new Response("Not found", { status: 404 });
  const body = request.method === "HEAD" ? null : decodeBase64(asset.body);
  return new Response(body, {
    headers: {
      "content-type": asset.contentType,
      "cache-control": cacheControlFor(assetPath),
      "x-content-type-options": "nosniff",
    },
  });
}

let cachedEnv = null;
let cachedApp = null;
function getApp(env) {
  if (cachedApp && cachedEnv === env) return cachedApp;
  cachedEnv = env;
  cachedApp = createOfficeApp(env).app;
  return cachedApp;
}

function withManagedWorkerDefaults(env) {
  return { ...env, TAKOS_NATIVE_RENDERING: env?.TAKOS_NATIVE_RENDERING ?? "0" };
}

export default {
  fetch(request, env, ctx) {
    const url = new URL(request.url);
    if ((request.method === "GET" || request.method === "HEAD") &&
        EDITORS.some((editor) => url.pathname === "/" + editor)) {
      url.pathname += "/";
      return Response.redirect(url.toString(), 308);
    }
    if (isAppRoute(url.pathname)) {
      const runtimeEnv = withManagedWorkerDefaults(env);
      return getApp(runtimeEnv).fetch(request, runtimeEnv, ctx);
    }
    const assetPath = resolveAssetPath(url.pathname);
    if (assetPath === null) {
      return new Response("Bad Request", { status: 400 });
    }
    if (ownAsset(assetPath)) return assetResponse(assetPath, request);
    if (!hasFileExtension(assetPath) && isNavigationRequest(request)) {
      const fallback = spaFallback(url.pathname);
      if (fallback && ownAsset(fallback)) return assetResponse(fallback, request);
    }
    return new Response("Not found", { status: 404 });
  },
};
`;
}

await mkdir(outDir, { recursive: true });
await mkdir(new URL("../dist/", import.meta.url), { recursive: true });

for (const editor of editors) {
  const editorAssets: Record<string, StaticAsset> = {};
  await collectAssets(
    new URL(`app/${editor}/dist/`, rootDir),
    `${editor}/`,
    editorAssets,
  );
  const content = `export default ${JSON.stringify(editorAssets)};\n`;
  await writeFile(new URL(`assets-${editor}.mjs`, outDir), content, "utf8");
}

const publicAssets: Record<string, StaticAsset> = {};
await collectAssets(new URL("app/public/", rootDir), "", publicAssets);
await writeFile(tempEntryFile, createEdgeEntrySource(publicAssets), "utf8");

try {
  await build({
    entryPoints: [tempEntryFile.pathname],
    outfile: new URL("index.mjs", outDir).pathname,
    bundle: true,
    minify: true,
    legalComments: "none",
    charset: "ascii",
    format: "esm",
    platform: "browser",
    target: "es2022",
    conditions: ["workerd", "worker", "browser"],
    external: [
      "./assets-docs.mjs",
      "./assets-slide.mjs",
      "./assets-sheet.mjs",
    ],
    logLevel: "warning",
  });
} finally {
  stop();
  await rm(tempEntryFile, { force: true });
}

const emittedFiles = [
  "index.mjs",
  "assets-docs.mjs",
  "assets-slide.mjs",
  "assets-sheet.mjs",
];
const manifestFiles: Array<{
  path: string;
  url: string;
  sha256: string;
  moduleType: "esm";
}> = [];
let totalBytes = 0;
for (const name of emittedFiles) {
  const fileUrl = new URL(name, outDir);
  let text = await readFile(fileUrl, "utf8");
  if (!text.endsWith("\n")) {
    text += "\n";
    await writeFile(fileUrl, text, "utf8");
  }
  if (/(from|import)\s*["'](node:|cloudflare:|canvas)/u.test(text)) {
    throw new Error(`Forbidden non-portable import detected in ${name}`);
  }
  const bytes = Buffer.from(text, "utf8");
  const size = bytes.byteLength;
  if (size > MAX_FILE_BYTES) {
    throw new Error(`${name} exceeds 16 MiB limit (${size} bytes)`);
  }
  totalBytes += size;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  manifestFiles.push({
    path: name,
    url: `${DEFAULT_BASE_URL}/${name}`,
    sha256,
    moduleType: "esm",
  });
  console.log(`${name}: ${size} bytes (${(size / 1024 / 1024).toFixed(2)} MiB)`);
}
if (totalBytes > MAX_TOTAL_BYTES) {
  throw new Error(`Total bundle exceeds 128 MiB limit (${totalBytes} bytes)`);
}
const manifestJson =
  JSON.stringify({ entrypoint: "index.mjs", files: manifestFiles }, null, 2) +
  "\n";
await writeFile(new URL("worker-manifest.json", artifactsDir), manifestJson, "utf8");
const manifestSha256 = createHash("sha256")
  .update(manifestJson, "utf8")
  .digest("hex");
console.log(
  `Total Edge 2.0.0 bundle: ${totalBytes} bytes (${(totalBytes / 1024 / 1024).toFixed(2)} MiB), worker-manifest.json sha256=${manifestSha256}`,
);

/**
 * Server-side image loading for slide exports (PNG screenshot + PDF).
 *
 * Image elements carry an http(s) URL or a `data:image/...;base64` URL (both
 * validated at write time). Export rendering runs both in Bun/Node (PDF and
 * node-canvas screenshots, including when `TAKOS_NATIVE_RENDERING=0`) and in
 * Workers (`global_fetch_strictly_public`). The fetch path therefore enforces
 * strict host-literal checks on every initial URL and redirect hop (stripping
 * trailing DNS root dots, rejecting single-label/internal hostnames, and
 * blocking all RFC 6890 non-global IPv4/IPv6 ranges including NAT64 and SIIT),
 * resolves DNS and pins connections to validated public IP addresses on
 * Node/Bun runtimes to prevent DNS/rebinding SSRF, caps the body size, and
 * requires a magic-verified image content-type. Image failures return `null`
 * for a placeholder; caller cancellation propagates to stop the export.
 */

import { MAX_RASTER_PIXELS } from "../../../shared/lib/office-raster.ts";
import { exportImageInfo } from "./image-metadata.ts";

export const MAX_EXPORT_IMAGE_BYTES = 5 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 5_000;
const MAX_REDIRECTS = 5;
const NATIVE_FETCH = globalThis.fetch;
const NODE_SCHEME = ["no", "de"].join("");

export interface LoadedImage {
  /** A `data:<mime>;base64,<...>` URL usable by node-canvas and jsPDF. */
  dataUrl: string;
  /** Actual magic-validated format, including existing GIF/BMP support. */
  format: string;
  width: number;
  height: number;
  byteLength: number;
}

export type ResolvedAddress = {
  address: string;
  family: 4 | 6;
};

export type HostLookup = (
  hostname: string,
) => Promise<ReadonlyArray<ResolvedAddress>>;

/** Minimal fetch shape (so tests can pass a plain stub). */
type FetchLike = (
  input: string,
  init?: { signal?: AbortSignal; redirect?: RequestRedirect },
) => Promise<Response>;

type NodeLookupOptions = {
  all?: boolean;
  family?: number;
  verbatim?: boolean;
};

type NodeLookupEntry = { address: string; family: number };

type NodeDnsModule = {
  lookup(
    hostname: string,
    options: { all: true; verbatim?: boolean },
  ): Promise<NodeLookupEntry[]>;
};

type NodeIncomingMessage = {
  statusCode?: number;
  headers: Record<string, string | string[] | undefined>;
  on(event: "data", listener: (chunk: Uint8Array) => void): void;
  on(event: "end" | "aborted" | "close", listener: () => void): void;
  on(event: "error", listener: (error: Error) => void): void;
  pause(): void;
  resume(): void;
  destroy(error?: Error): void;
};

type NodeClientRequest = {
  on(event: "error", listener: (error: Error) => void): void;
  destroy(error?: Error): void;
  end(): void;
};

type NodeHttpModule = {
  request(
    options: Record<string, unknown>,
    callback: (res: NodeIncomingMessage) => void,
  ): NodeClientRequest;
};

type NodeNetModules = {
  dns: NodeDnsModule;
  http: NodeHttpModule;
  https: NodeHttpModule;
};

let nodeModulesPromise: Promise<NodeNetModules> | null = null;

function isCloudflareWorkerRuntime(): boolean {
  const nav = (globalThis as { navigator?: { userAgent?: string } }).navigator;
  return nav?.userAgent === "Cloudflare-Workers";
}

function isNodeOrBunRuntime(): boolean {
  if (isCloudflareWorkerRuntime()) return false;
  if (typeof (globalThis as { Bun?: unknown }).Bun !== "undefined") return true;
  const proc = (
    globalThis as { process?: { versions?: { node?: string; bun?: string } } }
  ).process;
  return Boolean(proc?.versions?.node || proc?.versions?.bun);
}

async function loadNodeNetModules(): Promise<NodeNetModules> {
  if (!nodeModulesPromise) {
    const specifier = (name: string) => `${NODE_SCHEME}:${name}`;
    nodeModulesPromise = Promise.all([
      import(specifier("dns/promises")),
      import(specifier("http")),
      import(specifier("https")),
    ])
      .then(([dns, http, https]) => ({
        dns: dns as unknown as NodeDnsModule,
        http: http as unknown as NodeHttpModule,
        https: https as unknown as NodeHttpModule,
      }))
      .catch((error) => {
        nodeModulesPromise = null;
        throw error;
      });
  }
  return nodeModulesPromise;
}

async function defaultNodeLookup(
  hostname: string,
): Promise<ReadonlyArray<ResolvedAddress>> {
  const { dns } = await loadNodeNetModules();
  const entries = await dns.lookup(hostname, { all: true, verbatim: true });
  return entries.map((entry) => ({
    address: entry.address,
    family: entry.family === 6 || entry.address.includes(":") ? 6 : 4,
  }));
}

const DATA_IMAGE_RE =
  /^data:image\/(png|jpeg|jpg|gif|bmp|webp);base64,([a-z0-9+/=\s]+)$/i;

/** Parse a `data:image/...;base64` URL with no network access. */
export function parseDataImageUrl(url: string): LoadedImage | null {
  if (url.length > Math.ceil(MAX_EXPORT_IMAGE_BYTES * 4 / 3) + 128) return null;
  const match = url.trim().match(DATA_IMAGE_RE);
  if (!match) return null;
  try {
    const binary = atob(match[2].replace(/\s/g, ""));
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return loadedImage(bytes, `image/${match[1].toLowerCase()}`);
  } catch { return null; }
}

function loadedImage(bytes: Uint8Array, mime: string): LoadedImage | null {
  if (!bytes.length || bytes.length > MAX_EXPORT_IMAGE_BYTES) return null;
  try {
    const info = exportImageInfo(bytes, mime);
    return { dataUrl: `data:${info.mime};base64,${toBase64(bytes)}`, format: info.format,
      width: info.width, height: info.height, byteLength: bytes.length };
  } catch { return null; }
}

/** True for an IPv4 address in any RFC 6890 non-global/special-purpose range. */
function isPrivateIpv4(a: number, b: number, c: number, d: number): boolean {
  if (
    !Number.isInteger(a) || !Number.isInteger(b) ||
    !Number.isInteger(c) || !Number.isInteger(d) ||
    a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255
  ) {
    return true;
  }
  if (a === 0 || a === 127 || a === 10) return true;
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC 1918
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24 6to4 relay anycast
  if (a === 192 && b === 168) return true; // RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 TEST-NET-3
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT (RFC 6598)
  if (a >= 224) return true; // multicast / reserved / broadcast
  return false;
}

/**
 * Parse an IPv6 literal (already bracket-stripped) into its 8 16-bit hextets,
 * expanding `::` and any embedded dotted IPv4 tail (`::ffff:127.0.0.1`).
 * Returns null for anything that is not a well-formed IPv6 literal.
 */
function parseIpv6(input: string): number[] | null {
  let s = input;
  // Fold an embedded dotted IPv4 tail (`...:a.b.c.d`) into two hextets so the
  // generic parser below sees a pure-hex address.
  const lastColon = s.lastIndexOf(":");
  if (lastColon !== -1 && s.slice(lastColon + 1).includes(".")) {
    const m = s.slice(lastColon + 1).match(
      /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/,
    );
    if (!m) return null;
    const p = m.slice(1, 5).map(Number);
    if (p.some((n) => n > 255)) return null;
    s = s.slice(0, lastColon + 1) +
      (((p[0] << 8) | p[1]).toString(16)) + ":" +
      (((p[2] << 8) | p[3]).toString(16));
  }

  const parts = s.split("::");
  if (parts.length > 2) return null; // at most one "::"
  const head = parts[0] === "" ? [] : parts[0].split(":");
  const tail = parts.length === 2 ? (parts[1] === "" ? [] : parts[1].split(":"))
    : [];
  let groupStrs: string[];
  if (parts.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groupStrs = [...head, ...Array(missing).fill("0"), ...tail];
  } else {
    groupStrs = head;
  }
  if (groupStrs.length !== 8) return null;
  const groups: number[] = [];
  for (const g of groupStrs) {
    if (!/^[0-9a-f]{1,4}$/i.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups;
}

/**
 * True for any IPv6 literal outside globally routable unicast (2000::/3 minus
 * RFC 6890/9637 special-purpose sub-blocks) or an IPv4-mapped address whose
 * embedded IPv4 is non-global. Blocks loopback, unspecified, link-local,
 * site-local, ULA, multicast, deprecated IPv4-compatible (::/96), SIIT
 * IPv4-translated (::ffff:0:0:0/96), NAT64 (64:ff9b::/96 and 64:ff9b:1::/48),
 * discard (100::/64), Teredo/IETF protocol (2001::/23), 6to4 (2002::/16), and
 * documentation (2001:db8::/32, 3fff::/20). Fails closed on unparseable input.
 */
function isPrivateIpv6(host: string): boolean {
  const g = parseIpv6(host);
  if (!g) return true; // unparseable IPv6 literal -> block
  // IPv4-mapped ::ffff:a.b.c.d: evaluate embedded IPv4 against RFC 6890.
  if (
    g[0] === 0 && g[1] === 0 && g[2] === 0 &&
    g[3] === 0 && g[4] === 0 && g[5] === 0xffff
  ) {
    return isPrivateIpv4(
      (g[6] >> 8) & 0xff,
      g[6] & 0xff,
      (g[7] >> 8) & 0xff,
      g[7] & 0xff,
    );
  }
  // Only IANA Global Unicast (2000::/3) is globally routable.
  if ((g[0] & 0xe000) !== 0x2000) return true;
  if (g[0] === 0x2001 && g[1] < 0x0200) return true; // 2001::/23 (Teredo, ORCHID, benchmarking)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // 2001:db8::/32 documentation
  if (g[0] === 0x2002) return true; // 2002::/16 6to4 (deprecated, embeds IPv4)
  if (g[0] === 0x3fff && g[1] < 0x1000) return true; // 3fff::/20 documentation (RFC 9637)
  return false;
}

/** True only when `ip` is a valid, globally routable IPv4 or IPv6 literal. */
export function isPublicIpAddress(ip: string): boolean {
  let clean = ip.trim().toLowerCase();
  if (clean.startsWith("[") && clean.endsWith("]")) {
    clean = clean.slice(1, -1);
  }
  if (!clean) return false;
  if (clean.includes(":")) return !isPrivateIpv6(clean);
  const v4 = clean.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!v4) return false;
  return !isPrivateIpv4(
    Number(v4[1]),
    Number(v4[2]),
    Number(v4[3]),
    Number(v4[4]),
  );
}

const BLOCKED_HOST_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
] as const;

/**
 * Host-literal SSRF guard: reject non-http(s) URLs, trailing-dot internal
 * FQDNs, single-label internal hostnames, reserved suffixes, and any RFC 6890
 * non-global IPv4/IPv6 literal (including NAT64 and SIIT transition prefixes).
 * Combined with DNS resolution and IP-pinned connections in `loadImageForExport`
 * on Node/Bun runtimes (and `global_fetch_strictly_public` on Workers).
 */
export function isFetchableImageHost(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
  if (parsed.username || parsed.password) return false;
  let host = parsed.hostname.toLowerCase();
  // WHATWG URL keeps IPv6 literals bracketed (e.g. "[::1]").
  if (host.startsWith("[") && host.endsWith("]")) {
    return !isPrivateIpv6(host.slice(1, -1));
  }
  if (host === "" || host.startsWith(".") || host.includes("..")) return false;
  // Normalize trailing DNS root dot(s) before applying suffix/label checks.
  host = host.replace(/\.+$/u, "");
  if (host === "") return false;
  if (host.includes(":")) return !isPrivateIpv6(host);

  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    return !isPrivateIpv4(
      Number(v4[1]),
      Number(v4[2]),
      Number(v4[3]),
      Number(v4[4]),
    );
  }

  // Reject single-label internal hostnames (localhost, Docker/K8s services)
  // and reserved local/internal suffixes.
  if (!host.includes(".")) return false;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return false;
  }
  const labels = host.split(".");
  if (labels.some((label) => label === "")) return false;
  if (/^\d+$/u.test(labels[labels.length - 1])) return false;
  return true;
}

type ValidatedTarget = {
  normalizedHost: string;
  isIpLiteral: boolean;
  addresses: ReadonlyArray<ResolvedAddress>;
};

async function raceWithAbort<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () =>
      reject(
        signal.reason ??
          new DOMException("The operation was aborted", "AbortError"),
      );
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

async function resolveValidatedTarget(
  parsed: URL,
  lookupHost: HostLookup,
  signal: AbortSignal,
): Promise<ValidatedTarget | null> {
  const rawHost = parsed.hostname.toLowerCase();
  if (rawHost.startsWith("[") && rawHost.endsWith("]")) {
    const ip = rawHost.slice(1, -1);
    if (!isPublicIpAddress(ip)) return null;
    return {
      normalizedHost: ip,
      isIpLiteral: true,
      addresses: [{ address: ip, family: 6 }],
    };
  }
  const normalizedHost = rawHost.replace(/\.+$/u, "");
  if (/^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalizedHost)) {
    if (!isPublicIpAddress(normalizedHost)) return null;
    return {
      normalizedHost,
      isIpLiteral: true,
      addresses: [{ address: normalizedHost, family: 4 }],
    };
  }

  const resolved = await raceWithAbort(lookupHost(normalizedHost), signal);
  signal.throwIfAborted();
  if (!resolved || resolved.length === 0) return null;
  const validated: ResolvedAddress[] = [];
  for (const entry of resolved) {
    if (!entry || typeof entry.address !== "string") return null;
    if (!isPublicIpAddress(entry.address)) return null;
    const family: 4 | 6 = entry.address.includes(":") ? 6 : 4;
    validated.push({ address: entry.address, family });
  }
  return {
    normalizedHost,
    isIpLiteral: false,
    addresses: validated,
  };
}

/**
 * Issue a single non-redirecting HTTP(S) GET request pinned exclusively to
 * pre-validated IP address(es), preventing DNS rebinding while preserving the
 * Host header and TLS SNI / certificate hostname verification.
 */
export async function fetchWithPinnedAddresses(
  parsed: URL,
  target: ValidatedTarget,
  signal: AbortSignal,
): Promise<Response> {
  signal.throwIfAborted();
  const { http, https } = await loadNodeNetModules();
  signal.throwIfAborted();
  const isHttps = parsed.protocol === "https:";
  const transport = isHttps ? https : http;
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
  const path = `${parsed.pathname}${parsed.search}`;

  return await new Promise<Response>((resolve, reject) => {
    let settled = false;
    let streamClosed = false;
    let activeRes: NodeIncomingMessage | null = null;
    let streamCtrl: ReadableStreamDefaultController<Uint8Array> | null = null;

    const cleanup = () => {
      signal.removeEventListener("abort", onAbort);
    };

    const abortError = () =>
      signal.reason instanceof Error
        ? signal.reason
        : new DOMException("The operation was aborted", "AbortError");

    const onAbort = () => {
      cleanup();
      const err = abortError();
      req.destroy(err);
      activeRes?.destroy(err);
      if (!settled) {
        settled = true;
        reject(err);
      } else if (streamCtrl && !streamClosed) {
        streamClosed = true;
        try {
          streamCtrl.error(err);
        } catch {
          // already closed or errored
        }
      }
    };

    const lookup = (
      _hostname: string,
      optionsOrCb: unknown,
      maybeCb?: (
        err: Error | null,
        address: string | NodeLookupEntry[],
        family?: number,
      ) => void,
    ) => {
      const cb =
        typeof optionsOrCb === "function"
          ? (optionsOrCb as typeof maybeCb)
          : maybeCb;
      const opts =
        typeof optionsOrCb === "object" && optionsOrCb !== null
          ? (optionsOrCb as NodeLookupOptions)
          : undefined;
      if (opts?.all) {
        cb?.(
          null,
          target.addresses.map((entry) => ({
            address: entry.address,
            family: entry.family,
          })),
        );
        return;
      }
      const preferred =
        opts?.family === 4 || opts?.family === 6
          ? target.addresses.find((entry) => entry.family === opts.family) ??
            target.addresses[0]
          : target.addresses[0];
      cb?.(null, preferred.address, preferred.family);
    };

    const reqOptions: Record<string, unknown> = {
      protocol: parsed.protocol,
      hostname: target.normalizedHost,
      port,
      path,
      method: "GET",
      agent: false,
      headers: { connection: "close" },
      lookup,
      ...(isHttps && !target.isIpLiteral
        ? { servername: target.normalizedHost }
        : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      activeRes = res;
      const status = res.statusCode ?? 500;
      if (status < 200 || status > 599) {
        cleanup();
        res.on("error", () => {});
        res.destroy();
        if (!settled) {
          settled = true;
          reject(new Error(`Unexpected HTTP status: ${status}`));
        }
        return;
      }
      const headers = new Headers();
      for (const [key, value] of Object.entries(res.headers)) {
        if (value === undefined) continue;
        if (Array.isArray(value)) {
          for (const v of value) headers.append(key, v);
        } else {
          headers.set(key, value);
        }
      }

      if (status === 204 || status === 205 || status === 304) {
        cleanup();
        res.on("error", () => {});
        res.destroy();
        if (!settled) {
          settled = true;
          resolve(new Response(null, { status, headers }));
        }
        return;
      }

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          streamCtrl = controller;
          res.on("data", (chunk) => {
            if (streamClosed) return;
            const copy = new Uint8Array(
              chunk.buffer.slice(
                chunk.byteOffset,
                chunk.byteOffset + chunk.byteLength,
              ),
            );
            try {
              controller.enqueue(copy);
              if (
                controller.desiredSize !== null &&
                controller.desiredSize <= 0
              ) {
                res.pause();
              }
            } catch {
              streamClosed = true;
              res.destroy();
            }
          });
          res.on("end", () => {
            cleanup();
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.close();
              } catch {
                // already closed
              }
            }
          });
          res.on("error", (err) => {
            cleanup();
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.error(err);
              } catch {
                // already closed
              }
            }
          });
          res.on("aborted", () => {
            cleanup();
            if (!streamClosed) {
              streamClosed = true;
              try {
                controller.error(abortError());
              } catch {
                // already closed
              }
            }
          });
        },
        pull() {
          if (!streamClosed) res.resume();
        },
        cancel() {
          cleanup();
          streamClosed = true;
          res.destroy();
          req.destroy();
        },
      });

      if (!settled) {
        settled = true;
        resolve(new Response(body, { status, headers }));
      }
    });

    req.on("error", (err) => {
      cleanup();
      if (!settled) {
        settled = true;
        reject(err);
      } else if (streamCtrl && !streamClosed) {
        streamClosed = true;
        try {
          streamCtrl.error(err);
        } catch {
          // already closed
        }
      }
    });

    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) {
      onAbort();
      return;
    }
    req.end();
  });
}

/** Load a data URL or return `null` on image failure; caller cancellation throws. */
export async function loadImageForExport(
  url: string,
  fetchImpl: FetchLike = fetch,
  signal?: AbortSignal,
  lookupHost?: HostLookup,
): Promise<LoadedImage | null> {
  signal?.throwIfAborted();
  const inline = parseDataImageUrl(url);
  if (inline) return inline;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!isFetchableImageHost(url)) return null;

  const usePinnedNodeTransport =
    fetchImpl === NATIVE_FETCH && isNodeOrBunRuntime();
  const effectiveLookupHost: HostLookup | null =
    lookupHost ?? (usePinnedNodeTransport ? defaultNodeLookup : null);

  const controller = new AbortController();
  const abort = () => controller.abort(signal?.reason);
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const responses: Response[] = [];
  const discardBody = (response: Response) => {
    // Cancellation may itself return a pending promise. Initiate it without
    // adding an unbounded wait; the shared abort signal also retires fetch IO.
    if (response.body && !response.body.locked) void response.body.cancel().catch(() => {});
  };
  const fetchHop = async (hopUrl: string): Promise<Response | null> => {
    let hopParsed: URL;
    try {
      hopParsed = new URL(hopUrl);
    } catch {
      return null;
    }
    if (hopParsed.protocol !== "http:" && hopParsed.protocol !== "https:") {
      return null;
    }
    if (!isFetchableImageHost(hopUrl)) return null;

    let validatedTarget: ValidatedTarget | null = null;
    if (effectiveLookupHost) {
      validatedTarget = await resolveValidatedTarget(
        hopParsed,
        effectiveLookupHost,
        controller.signal,
      );
      if (!validatedTarget) return null;
    }

    if (usePinnedNodeTransport) {
      if (!validatedTarget) return null;
      return await fetchWithPinnedAddresses(
        hopParsed,
        validatedTarget,
        controller.signal,
      );
    }

    return await fetchImpl(hopUrl, {
      signal: controller.signal,
      redirect: "manual",
    });
  };
  try {
    // Follow redirects manually so each hop's target host AND resolved IP(s)
    // are validated BEFORE the request is issued. With `redirect: "follow"` a
    // public URL could 302 to an internal host (169.254.169.254 / RFC1918) or
    // a DNS-rebinding domain and the runtime would fire that internal GET
    // before we ever saw the final target.
    let current = url;
    let res = await fetchHop(current);
    if (!res) return null;
    responses.push(res);
    controller.signal.throwIfAborted();
    for (let hops = 0; res.status >= 300 && res.status < 400; hops++) {
      if (hops >= MAX_REDIRECTS) return null;
      const location = res.headers.get("location");
      if (!location) return null;
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        return null;
      }
      if (next.protocol !== "http:" && next.protocol !== "https:") return null;
      if (!isFetchableImageHost(next.toString())) return null;
      current = next.toString();
      discardBody(res);
      const nextRes = await fetchHop(current);
      if (!nextRes) return null;
      res = nextRes;
      responses.push(res);
      controller.signal.throwIfAborted();
    }
    if (!res.ok) return null;

    const mime = (res.headers.get("content-type") ?? "")
      .split(";")[0]
      .trim()
      .toLowerCase();
    if (!/^image\/(png|x-png|jpeg|jpg|pjpeg|gif|bmp|x-bmp|x-ms-bmp|webp)$/.test(mime) || !res.body) return null;
    const reader = res.body.getReader();
    const cancelRead = () => { void reader.cancel(controller.signal.reason).catch(() => {}); };
    controller.signal.addEventListener("abort", cancelRead, { once: true });
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      controller.signal.throwIfAborted();
      while (true) {
        const { value, done } = await reader.read();
        controller.signal.throwIfAborted();
        if (done) break;
        total += value.byteLength;
        if (total > MAX_EXPORT_IMAGE_BYTES) {
          controller.abort();
          void reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    } finally {
      controller.signal.removeEventListener("abort", cancelRead);
      reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    return loadedImage(bytes, mime);
  } catch {
    signal?.throwIfAborted();
    return null;
  } finally {
    signal?.removeEventListener("abort", abort);
    controller.abort();
    for (const response of responses) discardBody(response);
    clearTimeout(timer);
  }
}

/** Share the existing deck byte/pixel budget across delivery formats, before decode. */
export async function loadImagesForExport(
  elements: Iterable<{ id: string; type: string; imageUrl?: string }>,
  fetchImpl: FetchLike = fetch,
  signal?: AbortSignal,
  lookupHost?: HostLookup,
): Promise<Map<string, LoadedImage>> {
  signal?.throwIfAborted();
  const images = new Map<string, LoadedImage>();
  const cached = new Map<string, LoadedImage | null>();
  let bytes = 0, pixels = 0;
  for (const element of elements) {
    signal?.throwIfAborted();
    if (element.type !== "image" || !element.imageUrl) continue;
    const url = element.imageUrl;
    if (!cached.has(url)) {
      let loaded: LoadedImage | null = null;
      if (bytes < MAX_EXPORT_IMAGE_BYTES && pixels < MAX_RASTER_PIXELS) {
        loaded = await loadImageForExport(url, fetchImpl, signal, lookupHost);
        signal?.throwIfAborted();
        if (loaded && (bytes + loaded.byteLength > MAX_EXPORT_IMAGE_BYTES ||
            pixels + loaded.width * loaded.height > MAX_RASTER_PIXELS)) loaded = null;
      }
      if (loaded) { bytes += loaded.byteLength; pixels += loaded.width * loaded.height; }
      cached.set(url, loaded);
    }
    const loaded = cached.get(url);
    if (loaded) images.set(element.id, loaded);
  }
  return images;
}

function toBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

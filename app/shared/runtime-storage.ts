import type {
  ObjectStorageAuthorization,
  ObjectStorageFetch,
  ObjectStoragePermission,
} from "./lib/takos-storage.ts";
import { createTakosStorageClient } from "./lib/takos-storage.ts";
import { appRuntimeAccessToken } from "./app-auth.ts";
import type { OfficeServerFetchOptions } from "./server-options.ts";
import { envValue, type RuntimeEnv } from "./runtime-env.ts";

export type OfficeStorageOptions = OfficeServerFetchOptions & {
  runtimeFetch?: ObjectStorageFetch;
};

export type OfficeObjectBucketObject = {
  readonly key?: string;
  readonly etag?: string;
  readonly httpEtag?: string;
  readonly httpMetadata?: { readonly contentType?: string };
  readonly body?: ReadableStream<Uint8Array> | null;
  arrayBuffer?: () => Promise<ArrayBuffer>;
};

export type OfficeObjectBucketBinding = {
  head(key: string): Promise<OfficeObjectBucketObject | null>;
  get(key: string): Promise<OfficeObjectBucketObject | null>;
  put(
    key: string,
    body: string | ArrayBuffer | ReadableStream<Uint8Array>,
    options?: {
      readonly httpMetadata?: { readonly contentType?: string };
      readonly onlyIf?: {
        readonly etagMatches?: string;
        readonly etagDoesNotMatch?: string;
      };
    },
  ): Promise<OfficeObjectBucketObject | null>;
  delete(key: string): Promise<void>;
  list(options?: {
    readonly prefix?: string;
    readonly cursor?: string;
    readonly limit?: number;
  }): Promise<{
    readonly objects: readonly { readonly key: string }[];
    readonly truncated: boolean;
    readonly cursor?: string;
  }>;
};

export function officeBucketBinding(
  env: RuntimeEnv,
): OfficeObjectBucketBinding | undefined {
  const candidate = (env as { BUCKET?: unknown }).BUCKET;
  if (!candidate || typeof candidate !== "object") return undefined;
  const bucket = candidate as Partial<OfficeObjectBucketBinding>;
  if (
    typeof bucket.head !== "function" ||
    typeof bucket.get !== "function" ||
    typeof bucket.put !== "function" ||
    typeof bucket.delete !== "function" ||
    typeof bucket.list !== "function"
  ) {
    return undefined;
  }
  return bucket as OfficeObjectBucketBinding;
}

export function usesRuntimeStorage(env: RuntimeEnv): boolean {
  return env.TAKOSUMI_CONTROL_API_URL !== undefined;
}

export function usesBucketStorage(env: RuntimeEnv): boolean {
  return (
    !usesRuntimeStorage(env) &&
    !envValue(env, "OBJECT_STORAGE_API_URL") &&
    !envValue(env, "OBJECT_STORAGE_ACCESS_TOKEN") &&
    officeBucketBinding(env) !== undefined
  );
}

export function hasOfficeStorage(env: RuntimeEnv): boolean {
  return !!(
    usesRuntimeStorage(env) ||
    envValue(env, "OBJECT_STORAGE_ACCESS_TOKEN") ||
    usesBucketStorage(env)
  );
}

/**
 * The deployment's storage namespace, shared by the suite and every editor.
 * UI/storage ownership is independent of whether MCP Interface OAuth is
 * enabled. A standalone bearer deployment may still be pinned to one
 * Workspace and must not accept a caller-selected alternate owner.
 * In App mode TAKOS_SPACE_ID is also a fixed data coordinate, never membership authority.
 */
export function officeStorageNamespace(env: RuntimeEnv): {
  readonly defaultSpaceId: string | undefined;
  readonly managedWorkspaceId: string | undefined;
  /** App mode without a namespace to pin to: callers must not choose one. */
  readonly namespaceMissing: boolean;
} {
  const defaultSpaceId =
    envValue(env, "TAKOS_SPACE_ID") ?? (usesBucketStorage(env) ? "default" : undefined);
  const appMode = envValue(env, "APP_CAPSULE_ID") !== undefined;
  const managedWorkspaceId =
    envValue(env, "APP_WORKSPACE_ID") ?? (appMode ? defaultSpaceId : undefined);
  return {
    defaultSpaceId,
    managedWorkspaceId,
    namespaceMissing: appMode && !managedWorkspaceId,
  };
}

// Office emits a single strong HTTP entity tag for the stored revision.
// R2's structured condition expects the opaque value, without HTTP quotes.
// Never turn a weak tag, a list or a quoted wildcard into a broader condition.
function bucketEtag(raw: string): string | undefined {
  const match = /^"([!#-~]+)"$/u.exec(raw.trim());
  return match && match[1] !== "*" ? match[1] : undefined;
}

function formatHttpEtag(found: OfficeObjectBucketObject): string | undefined {
  if (found.httpEtag) return found.httpEtag;
  if (!found.etag) return undefined;
  return found.etag.startsWith('"') ? found.etag : `"${found.etag}"`;
}

export function createBucketStorageFetch(
  bucket: OfficeObjectBucketBinding,
): ObjectStorageFetch {
  return async (input, init = {}) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const url = new URL(rawUrl);
    const method = (init.method ?? "GET").toUpperCase();
    const headers = new Headers(init.headers);

    if (url.pathname === "/o" || url.pathname === "/o/") {
      if (method !== "GET" && method !== "HEAD") {
        return new Response("Method Not Allowed", { status: 405 });
      }
      const prefix = url.searchParams.get("prefix") ?? undefined;
      const cursor = url.searchParams.get("cursor") ?? undefined;
      const page = await bucket.list({
        ...(prefix !== undefined ? { prefix } : {}),
        ...(cursor !== undefined ? { cursor } : {}),
      });
      return Response.json({
        objects: page.objects.map((entry) => ({ key: entry.key })),
        truncated: page.truncated,
        ...(page.cursor !== undefined ? { cursor: page.cursor } : {}),
      });
    }

    if (!url.pathname.startsWith("/o/")) {
      return new Response("Not Found", { status: 404 });
    }
    let key: string;
    try {
      key = decodeURIComponent(url.pathname.slice(3));
    } catch {
      return new Response("Bad Request", { status: 400 });
    }

    if (method === "GET" || method === "HEAD") {
      const found =
        method === "HEAD" ? await bucket.head(key) : await bucket.get(key);
      if (!found) return new Response("Not Found", { status: 404 });
      const etag = formatHttpEtag(found);
      const contentType =
        found.httpMetadata?.contentType ?? "application/json; charset=utf-8";
      const responseHeaders = new Headers({ "content-type": contentType });
      if (etag) responseHeaders.set("etag", etag);
      if (method === "HEAD") {
        return new Response(null, { status: 200, headers: responseHeaders });
      }
      const body =
        typeof found.arrayBuffer === "function"
          ? await found.arrayBuffer()
          : (found.body ?? "");
      return new Response(body, { status: 200, headers: responseHeaders });
    }

    if (method === "PUT") {
      const contentType =
        headers.get("content-type") ?? "application/json; charset=utf-8";
      const match = headers.get("if-match");
      const none = headers.get("if-none-match");
      const ifMatch = match === null ? undefined : bucketEtag(match);
      const ifNoneMatch =
        none === null ? undefined : none === "*" ? "*" : bucketEtag(none);
      if (
        (match !== null && !ifMatch) ||
        (none !== null && !ifNoneMatch) ||
        (match !== null && none !== null)
      ) {
        return new Response("Precondition Failed", { status: 412 });
      }
      const bodyText =
        typeof init.body === "string"
          ? init.body
          : await new Response(init.body ?? "").text();
      const onlyIf =
        ifMatch !== undefined || ifNoneMatch !== undefined
          ? {
              ...(ifMatch !== undefined ? { etagMatches: ifMatch } : {}),
              ...(ifNoneMatch !== undefined
                ? { etagDoesNotMatch: ifNoneMatch }
                : {}),
            }
          : undefined;
      const written = await bucket.put(key, bodyText, {
        httpMetadata: { contentType },
        ...(onlyIf ? { onlyIf } : {}),
      });
      if (!written) {
        return new Response("Precondition Failed", { status: 412 });
      }
      const etag = formatHttpEtag(written);
      return new Response(null, {
        status: 200,
        headers: etag ? { etag } : undefined,
      });
    }

    if (method === "DELETE") {
      const ifMatch = headers.get("if-match") ?? undefined;
      if (ifMatch !== undefined) {
        const current = await bucket.head(key);
        if (!current) return new Response(null, { status: 404 });
        const currentEtag = formatHttpEtag(current);
        const expected = bucketEtag(ifMatch);
        if (
          !currentEtag ||
          !expected ||
          bucketEtag(currentEtag) !== expected
        ) {
          return new Response("Precondition Failed", { status: 412 });
        }
      }
      await bucket.delete(key);
      return new Response(null, { status: 204 });
    }

    return new Response("Method Not Allowed", { status: 405 });
  };
}

/** Stores with runtime credentials belong to the incoming request, not a shared user cache. */
export function createOfficeStorageClient(
  env: RuntimeEnv,
  request: Request | undefined,
  spaceId: string,
  options: OfficeStorageOptions = {},
) {
  const runtimeStorage = usesRuntimeStorage(env);
  if (usesBucketStorage(env) && !options.storageFetch) {
    return createTakosStorageClient(
      "https://bucket.internal/o",
      "edge-bucket",
      spaceId,
      envValue(env, "OBJECT_STORAGE_KEY_PREFIX") ?? "",
      {
        fetchImpl: createBucketStorageFetch(officeBucketBinding(env)!),
        signal: request?.signal,
      },
    );
  }
  const controlApiUrl = env.TAKOSUMI_CONTROL_API_URL;
  if (runtimeStorage && !request) throw new RuntimeStorageError("storage_runtime_session_required", 401);
  let principal: Promise<string> | undefined;
  const authorizationForOperation = runtimeStorage
    ? createRuntimeStorageAuthorization({
        controlApiUrl: controlApiUrl ?? "",
        fetchImpl: options.runtimeFetch,
        signal: request?.signal,
        accessToken: () => principal ??= (async () => {
          const result = await appRuntimeAccessToken(env, request!, { spaceId, fetchImpl: options.appUserInfoFetch });
          if (result instanceof Response) {
            // A session that could not be checked is not a missing session.
            throw new RuntimeStorageError(
              result.status === 503 ? "storage_runtime_unavailable" : "storage_runtime_session_required",
              result.status,
            );
          }
          return result;
        })(),
      })
    : undefined;
  return createTakosStorageClient(
    envValue(env, "OBJECT_STORAGE_API_URL") ?? "http://localhost:8787",
    envValue(env, "OBJECT_STORAGE_ACCESS_TOKEN") ?? "",
    spaceId,
    envValue(env, "OBJECT_STORAGE_KEY_PREFIX") ?? "",
    { fetchImpl: options.storageFetch, authorizationForOperation, signal: runtimeStorage ? request?.signal : undefined },
  );
}

export function runtimeStorageErrorResponse(error: unknown): Response | undefined {
  return error instanceof RuntimeStorageError
    ? Response.json({ error: error.code }, {
        status: error.status,
        ...(error.code === "storage_runtime_unavailable" ? { headers: { "Retry-After": "5" } } : {}),
      })
    : undefined;
}

type RuntimeStorageOptions = {
  controlApiUrl: string;
  accessToken: () => Promise<string>;
  fetchImpl?: ObjectStorageFetch;
  now?: () => number;
  signal?: AbortSignal;
};

type SelectedStorage = { id: string; resource: string };

export class RuntimeStorageError extends Error {
  constructor(readonly code: string, readonly status = 503) {
    super(code);
    this.name = "RuntimeStorageError";
  }
}

/** One authenticated HTTP request owns this closure; never cache it by Workspace. */
export function createRuntimeStorageAuthorization(options: RuntimeStorageOptions) {
  const configuredBase = credentialFreeHttpsUrl(options.controlApiUrl);
  if (!configuredBase) throw new RuntimeStorageError("storage_control_url_invalid");
  const base = configuredBase;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  let selected: Promise<SelectedStorage> | undefined;

  async function coreRequest(path: string, token: string, init?: RequestInit) {
    if (!validBearer(token)) {
      throw new RuntimeStorageError("storage_runtime_session_required", 401);
    }
    const signal = AbortSignal.any([
      AbortSignal.timeout(5000),
      ...(options.signal ? [options.signal] : []),
    ]);
    try {
      signal.throwIfAborted();
      const response = await fetchImpl(new URL(path, `${base.replace(/\/$/u, "")}/`), {
        ...init,
        headers: {
          accept: "application/json",
          authorization: `Bearer ${token}`,
          ...(init?.body ? { "content-type": "application/json" } : {}),
        },
        redirect: "manual",
        signal,
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        throw new RuntimeStorageError(
          response.status === 401 || response.status === 403
            ? "storage_runtime_authorization_denied"
            : "storage_runtime_unavailable",
          response.status === 401 || response.status === 403 ? response.status : 503,
        );
      }
      return await readJson(response, signal);
    } catch (error) {
      if (error instanceof RuntimeStorageError) throw error;
      throw new RuntimeStorageError("storage_runtime_unavailable");
    }
  }

  async function discover(permission: ObjectStoragePermission, token: string) {
    const query = new URLSearchParams({
      type: "storage.object",
      phase: "Resolved",
      permission,
      limit: "2",
    });
    const body = await coreRequest(`api/v1/interfaces?${query}`, token);
    if (
      !isRecord(body) ||
      !Array.isArray(body.interfaces) ||
      body.interfaces.length !== 1 ||
      body.nextCursor !== undefined
    ) {
      throw new RuntimeStorageError("storage_interface_selection_required");
    }
    const iface = body.interfaces[0];
    if (
      !isRecord(iface) || !isRecord(iface.metadata) ||
      typeof iface.metadata.id !== "string" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(iface.metadata.id) ||
      !isRecord(iface.spec) || iface.spec.type !== "storage.object" ||
      iface.spec.version !== "1" || !isRecord(iface.spec.access) ||
      typeof iface.spec.access.resourceUriInput !== "string" ||
      !isRecord(iface.status) || iface.status.phase !== "Resolved" ||
      !isRecord(iface.status.resolvedInputs)
    ) {
      throw new RuntimeStorageError("storage_interface_invalid");
    }
    const resource = credentialFreeHttpsUrl(
      iface.status.resolvedInputs[iface.spec.access.resourceUriInput],
    );
    if (!resource || !new URL(resource).pathname.endsWith("/o")) {
      throw new RuntimeStorageError("storage_interface_invalid");
    }
    return { id: iface.metadata.id, resource };
  }

  return async (permission: ObjectStoragePermission): Promise<ObjectStorageAuthorization> => {
    const principalToken = await options.accessToken();
    // A rejected selection stays rejected for this request; never rediscover a replacement.
    selected ??= discover(permission, principalToken);
    const target = await selected;
    const body = await coreRequest(
      `api/v1/interfaces/${encodeURIComponent(target.id)}/token`,
      principalToken,
      { method: "POST", body: JSON.stringify({ permission, dataScope: "app-shared.v1" }) },
    );
    const expiresAt = isRecord(body) && typeof body.expires_at === "string"
      ? Date.parse(body.expires_at)
      : NaN;
    const currentTime = now();
    if (
      !isRecord(body) || !validBearer(body.access_token) ||
      body.token_type !== "Bearer" || body.token_use !== "interface_app_data" || body.scope !== permission ||
      body.resource !== target.resource ||
      !Number.isSafeInteger(body.expires_in) ||
      (body.expires_in as number) <= 0 || (body.expires_in as number) > 60 ||
      !Number.isFinite(expiresAt) || expiresAt <= currentTime ||
      expiresAt > currentTime + 60_000
    ) {
      throw new RuntimeStorageError("storage_invocation_authorization_invalid");
    }
    return { apiUrl: target.resource, accessToken: body.access_token };
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validBearer(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 4096 &&
    !/\s/u.test(value);
}

function credentialFreeHttpsUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || value !== value.trim() || value.length > 2048) return;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return;
    return url.href;
  } catch { return; }
}

async function readJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new RuntimeStorageError("storage_runtime_response_invalid");
  const chunks: Uint8Array[] = [];
  let length = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    signal.throwIfAborted();
    while (true) {
      const part = await reader.read();
      signal.throwIfAborted();
      if (part.done) break;
      length += part.value.byteLength;
      if (length > 32 * 1024) {
        await reader.cancel();
        throw new RuntimeStorageError("storage_runtime_response_invalid");
      }
      chunks.push(part.value);
    }
    const body = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    void reader.cancel().catch(() => {});
    throw new RuntimeStorageError("storage_runtime_response_invalid");
  } finally { signal.removeEventListener("abort", abort); reader.releaseLock(); }
}

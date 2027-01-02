import { readUserInfo } from "./userinfo.ts";

const MAX_INTERFACE_BEARER_LENGTH = 8_192;
const MAX_EVIDENCE_ID_LENGTH = 512;
const INTERFACE_TOKEN_PREFIX = "taksrv_";
const INTERFACE_PERMISSION_PATTERN = /^[\x21\x23-\x5b\x5d-\x7e]{1,256}$/u;

export interface InterfaceOAuthOptions {
  readonly issuerUrl?: string;
  readonly expectedAudience: string;
  readonly expectedWorkspaceId?: string;
  readonly expectedCapsuleId?: string;
  readonly fetchImpl?: (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => Promise<Response>;
}

export interface InterfaceOAuthAuthorization {
  readonly subject: string;
  readonly workspaceId?: string;
  readonly capsuleId: string;
  readonly interfaceId: string;
  readonly interfaceBindingId: string;
  readonly interfaceResolvedRevision: number;
  readonly audience: string;
  readonly permission: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_EVIDENCE_ID_LENGTH &&
    value === value.trim() &&
    !/\s/u.test(value)
  );
}

function validPermission(value: unknown): value is string {
  return typeof value === "string" && INTERFACE_PERMISSION_PATTERN.test(value);
}

function userInfoEndpoint(issuerUrl?: string): URL | null {
  if (!issuerUrl?.trim()) return null;
  try {
    const issuer = new URL(issuerUrl);
    if (
      issuer.protocol !== "https:" ||
      issuer.username !== "" ||
      issuer.password !== "" ||
      issuer.pathname !== "/" ||
      issuer.search !== "" ||
      issuer.hash !== ""
    ) {
      return null;
    }
    return new URL("/oauth/userinfo", issuer.origin);
  } catch {
    return null;
  }
}

export function canonicalInterfaceResourceUri(value: string): string | null {
  try {
    const resource = new URL(value);
    if (
      resource.protocol !== "https:" ||
      resource.username !== "" ||
      resource.password !== "" ||
      resource.search !== "" ||
      resource.hash !== ""
    ) {
      return null;
    }
    return resource.href;
  } catch {
    return null;
  }
}

function requestTargetsResource(
  request: Request,
  resourceUri: string,
): boolean {
  try {
    const requestUrl = new URL(request.url);
    const resourceUrl = new URL(resourceUri);
    const resourcePath = resourceUrl.pathname.replace(/\/$/u, "");
    return (
      requestUrl.origin === resourceUrl.origin &&
      (requestUrl.pathname === resourcePath ||
        requestUrl.pathname.startsWith(`${resourcePath}/`))
    );
  } catch {
    return false;
  }
}

export function hasValidInterfaceOAuthConfiguration(input: {
  readonly issuerUrl?: string;
  readonly audience?: string;
  readonly workspaceId?: string;
  readonly capsuleId?: string;
}): boolean {
  return (
    userInfoEndpoint(input.issuerUrl) !== null &&
    canonicalInterfaceResourceUri(input.audience ?? "") !== null &&
    (input.workspaceId === undefined || boundedId(input.workspaceId)) &&
    boundedId(input.capsuleId)
  );
}

/**
 * The proven authority behind one Interface credential, null when it is refused,
 * or "unavailable" when the sign-in service did not answer either way.
 */
export async function authorizeInterfaceOAuthBearer(
  request: Request,
  token: string,
  expectedPermission: string,
  options: InterfaceOAuthOptions,
): Promise<InterfaceOAuthAuthorization | "unavailable" | null> {
  const endpoint = userInfoEndpoint(options.issuerUrl);
  const expectedAudience = canonicalInterfaceResourceUri(
    options.expectedAudience,
  );
  const expectedWorkspaceId = options.expectedWorkspaceId?.trim();
  const expectedCapsuleId = options.expectedCapsuleId?.trim();
  if (
    !endpoint ||
    !expectedAudience ||
    (options.expectedWorkspaceId !== undefined && !boundedId(expectedWorkspaceId)) ||
    !boundedId(expectedCapsuleId) ||
    !validPermission(expectedPermission) ||
    !requestTargetsResource(request, expectedAudience) ||
    !token.startsWith(INTERFACE_TOKEN_PREFIX) ||
    token.length <= INTERFACE_TOKEN_PREFIX.length ||
    token.length > MAX_INTERFACE_BEARER_LENGTH ||
    token !== token.trim() ||
    /\s/u.test(token)
  ) {
    return null;
  }

  const reply = await readUserInfo(endpoint, token, 10_000, options.fetchImpl);
  if (reply.kind === "unavailable") return "unavailable";
  if (reply.kind === "refused") return null;
  const claims = reply.claims;
  if (!isRecord(claims) || !isRecord(claims.takosumi)) return null;
  const evidence = claims.takosumi;
  if (
    claims.token_use !== "interface_oauth" ||
    !boundedId(claims.sub) ||
    claims.aud !== expectedAudience ||
    claims.scope !== expectedPermission ||
    (evidence.workspace_id !== undefined && !boundedId(evidence.workspace_id)) ||
    (expectedWorkspaceId !== undefined && evidence.workspace_id !== undefined &&
      evidence.workspace_id !== expectedWorkspaceId) ||
    evidence.capsule_id !== expectedCapsuleId ||
    !boundedId(evidence.interface_id) ||
    !boundedId(evidence.interface_binding_id) ||
    !Number.isSafeInteger(evidence.interface_resolved_revision) ||
    (evidence.interface_resolved_revision as number) <= 0
  ) {
    return null;
  }

  return {
    subject: claims.sub,
    ...(boundedId(evidence.workspace_id) ? { workspaceId: evidence.workspace_id } : {}),
    capsuleId: expectedCapsuleId,
    interfaceId: evidence.interface_id,
    interfaceBindingId: evidence.interface_binding_id,
    interfaceResolvedRevision: evidence.interface_resolved_revision as number,
    audience: expectedAudience,
    permission: expectedPermission,
  };
}

export async function verifyInterfaceOAuthBearer(
  request: Request,
  token: string,
  expectedPermission: string,
  options: InterfaceOAuthOptions,
): Promise<boolean> {
  const authorization = await authorizeInterfaceOAuthBearer(
    request,
    token,
    expectedPermission,
    options,
  );
  return authorization !== null && authorization !== "unavailable";
}

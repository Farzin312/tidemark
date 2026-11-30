import { MCP_SCOPES } from './types';

/**
 * Canonical resource URI for RFC 8707 audience comparison (04 §2.3 step 3): lower-case scheme and
 * host, no default port, no trailing slash, no query/fragment. Returns null for non-http(s) or
 * unparseable input.
 */
export function canonicalizeResourceUri(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (u.username || u.password || u.hash || u.search) return null;
  // WHATWG URL already lower-cases scheme/host and drops default ports.
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${path}`;
}

export interface MetadataConfig {
  issuer: string;
  resource: string;
  resourceName: string;
  resourceDocumentation?: string;
  clientIdMetadataDocumentSupported: boolean;
}

/** RFC 9728 Protected Resource Metadata (`/.well-known/oauth-protected-resource[/api/mcp]`). */
export function buildProtectedResourceMetadata(cfg: MetadataConfig): Record<string, unknown> {
  return {
    resource: cfg.resource,
    authorization_servers: [cfg.issuer],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: cfg.resourceName,
    ...(cfg.resourceDocumentation ? { resource_documentation: cfg.resourceDocumentation } : {}),
  };
}

/** RFC 8414 Authorization Server Metadata (`/.well-known/oauth-authorization-server`). */
export function buildAuthorizationServerMetadata(cfg: MetadataConfig): Record<string, unknown> {
  const i = cfg.issuer;
  return {
    issuer: i,
    authorization_endpoint: `${i}/oauth/authorize`,
    token_endpoint: `${i}/oauth/token`,
    registration_endpoint: `${i}/oauth/register`,
    revocation_endpoint: `${i}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    revocation_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post'],
    scopes_supported: [...MCP_SCOPES],
    authorization_response_iss_parameter_supported: true,
    ...(cfg.clientIdMetadataDocumentSupported ? { client_id_metadata_document_supported: true } : {}),
  };
}

// ─────────────────────────────────────────── redirect URIs (04 §2.4, RFC 8252 §7.3)

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '[::1]']);

function parse(uri: string): URL | null {
  try {
    return new URL(uri);
  } catch {
    return null;
  }
}

/** `http://127.0.0.1:<port>/…` or `http://[::1]:<port>/…` (`localhost` is not accepted: RFC 8252 §8.3). */
export function isLoopbackRedirectUri(uri: string): boolean {
  const u = parse(uri);
  return !!u && u.protocol === 'http:' && LOOPBACK_HOSTS.has(u.hostname) && !u.username && !u.password && !u.hash;
}

/** Registration-time rule: `https://` (no fragment, no credentials) or loopback `http://`. */
export function isAllowedRedirectUriForRegistration(uri: string, allowedCustomSchemes: readonly string[] = []): boolean {
  const u = parse(uri);
  if (!u || u.hash || u.username || u.password) return false;
  if (u.protocol === 'https:') return true;
  if (u.protocol === 'http:') return isLoopbackRedirectUri(uri);
  return allowedCustomSchemes.includes(u.protocol.replace(/:$/, ''));
}

/**
 * Authorization-time match. `https://` (and allow-listed custom schemes): exact string match, no
 * wildcards. Loopback IP URIs: same scheme, same loopback host, same path and query, ANY port
 * (RFC 8252 §7.3 ephemeral ports).
 */
export function redirectUriMatches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  if (!isLoopbackRedirectUri(registered) || !isLoopbackRedirectUri(requested)) return false;
  const r = parse(registered)!;
  const q = parse(requested)!;
  return r.protocol === q.protocol && r.hostname === q.hostname && r.pathname === q.pathname && r.search === q.search;
}

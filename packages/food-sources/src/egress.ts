/**
 * Outbound-request guard (SSRF defence, 02 §7.5).
 *
 * Two profiles:
 *  - `strict_public`  — food-source APIs, recipe URL import. HTTPS only, default port, public unicast addresses only.
 *  - `model_provider` — user-configured LLM/STT base URLs. HTTP(S) on any port; private/loopback/ULA hosts are
 *                       allowed (Ollama, LM Studio, vLLM on the LAN) but cloud-metadata and link-local ranges stay blocked.
 *
 * Always blocked in every profile: 169.254.0.0/16 (incl. 169.254.169.254), fe80::/10, fd00:ec2::254, ::/128,
 * 0.0.0.0/8, 100.100.100.200, multicast, reserved/broadcast — including IPv4-mapped (::ffff:a.b.c.d), NAT64
 * (64:ff9b::/96), IPv4-compatible and 6to4 (2002::/16) encodings of those IPv4 ranges.
 *
 * DNS pinning: the hostname is resolved once, *every* returned address is checked, and the socket is forced to
 * the validated address through the `lookup` hook (no second resolution → no DNS-rebinding window). Redirects are
 * followed manually and each hop is re-validated from scratch.
 */
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { isIP } from 'node:net';

export type EgressProfile = 'strict_public' | 'model_provider';

export type IpClass =
  | 'public'
  | 'metadata'
  | 'unspecified'
  | 'loopback'
  | 'private'
  | 'unique_local'
  | 'cgnat'
  | 'link_local'
  | 'multicast'
  | 'documentation'
  | 'benchmark'
  | 'reserved';

export type EgressErrorCode =
  | 'EGRESS_INVALID_URL'
  | 'EGRESS_BLOCKED'
  | 'EGRESS_DNS_FAILED'
  | 'EGRESS_TOO_MANY_REDIRECTS'
  | 'EGRESS_TIMEOUT'
  | 'EGRESS_RESPONSE_TOO_LARGE'
  | 'EGRESS_NETWORK';

export class EgressError extends Error {
  readonly code: EgressErrorCode;
  constructor(code: EgressErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'EgressError';
    this.code = code;
  }
}

/** Classes each profile may connect to. Anything else is blocked. */
const ALLOWED: Record<EgressProfile, ReadonlySet<IpClass>> = {
  strict_public: new Set<IpClass>(['public']),
  model_provider: new Set<IpClass>(['public', 'loopback', 'private', 'unique_local', 'cgnat']),
};

// ─────────────────────────────────────────── IP parsing

/** Parse an IPv4/IPv6 literal (no zone ids) to bytes. Returns null when not a valid literal. */
export function parseIp(input: string): Uint8Array | null {
  let s = input.trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (s.includes('%')) return null; // zone ids are never acceptable for egress
  const v = isIP(s);
  if (v === 4) return Uint8Array.from(s.split('.').map(Number));
  if (v !== 6) return null;
  // Rewrite an embedded dotted IPv4 tail (::ffff:169.254.169.254) as two hex groups (::ffff:a9fe:a9fe).
  const lastColon = s.lastIndexOf(':');
  const last = s.slice(lastColon + 1);
  if (last.includes('.')) {
    const v4 = last.split('.').map(Number);
    s = `${s.slice(0, lastColon + 1)}${((v4[0]! << 8) | v4[1]!).toString(16)}:${((v4[2]! << 8) | v4[3]!).toString(16)}`;
  }
  let groups: number[];
  if (s.includes('::')) {
    const [l = '', r = ''] = s.split('::');
    const left = l ? l.split(':').map((g) => parseInt(g, 16)) : [];
    const right = r ? r.split(':').map((g) => parseInt(g, 16)) : [];
    groups = [...left, ...new Array<number>(Math.max(0, 8 - left.length - right.length)).fill(0), ...right];
  } else {
    groups = s.split(':').map((g) => parseInt(g, 16));
  }
  if (groups.length !== 8 || groups.some((g) => !Number.isInteger(g) || g < 0 || g > 0xffff)) return null;
  const out = new Uint8Array(16);
  groups.forEach((g, i) => {
    out[i * 2] = g >> 8;
    out[i * 2 + 1] = g & 0xff;
  });
  return out;
}

const inV4 = (b: Uint8Array, base: [number, number, number, number], prefix: number): boolean => {
  const ip = ((b[0]! << 24) >>> 0) + (b[1]! << 16) + (b[2]! << 8) + b[3]!;
  const net = ((base[0] << 24) >>> 0) + (base[1] << 16) + (base[2] << 8) + base[3];
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return ((ip & mask) >>> 0) === ((net & mask) >>> 0);
};

function classifyV4(b: Uint8Array): IpClass {
  if (inV4(b, [169, 254, 169, 254], 32) || inV4(b, [100, 100, 100, 200], 32)) return 'metadata';
  if (inV4(b, [0, 0, 0, 0], 8)) return 'unspecified';
  if (inV4(b, [127, 0, 0, 0], 8)) return 'loopback';
  if (inV4(b, [169, 254, 0, 0], 16)) return 'link_local';
  if (inV4(b, [10, 0, 0, 0], 8) || inV4(b, [172, 16, 0, 0], 12) || inV4(b, [192, 168, 0, 0], 16)) return 'private';
  if (inV4(b, [100, 64, 0, 0], 10)) return 'cgnat';
  if (inV4(b, [192, 0, 2, 0], 24) || inV4(b, [198, 51, 100, 0], 24) || inV4(b, [203, 0, 113, 0], 24)) return 'documentation';
  if (inV4(b, [198, 18, 0, 0], 15)) return 'benchmark';
  if (inV4(b, [224, 0, 0, 0], 4)) return 'multicast';
  if (inV4(b, [240, 0, 0, 0], 4) || inV4(b, [192, 0, 0, 0], 24) || inV4(b, [192, 88, 99, 0], 24)) return 'reserved';
  return 'public';
}

const startsWith = (b: Uint8Array, prefix: number[], bits?: number): boolean => {
  const totalBits = bits ?? prefix.length * 8;
  for (let i = 0; i < Math.ceil(totalBits / 8); i++) {
    const remaining = totalBits - i * 8;
    const mask = remaining >= 8 ? 0xff : (0xff << (8 - remaining)) & 0xff;
    if (((b[i] ?? 0) & mask) !== ((prefix[i] ?? 0) & mask)) return false;
  }
  return true;
};
const allZero = (b: Uint8Array, from: number, to: number): boolean => b.subarray(from, to).every((x) => x === 0);

function classifyV6(b: Uint8Array): IpClass {
  if (allZero(b, 0, 16)) return 'unspecified'; // ::/128
  if (allZero(b, 0, 15) && b[15] === 1) return 'loopback'; // ::1
  // fd00:ec2::254 (AWS IMDS over IPv6)
  if (startsWith(b, [0xfd, 0x00, 0x0e, 0xc2]) && allZero(b, 4, 14) && b[14] === 0x02 && b[15] === 0x54) return 'metadata';
  // Embedded IPv4: mapped ::ffff:0:0/96, NAT64 64:ff9b::/96, IPv4-compatible ::/96, 6to4 2002::/16
  if (allZero(b, 0, 10) && b[10] === 0xff && b[11] === 0xff) return classifyV4(b.subarray(12, 16));
  if (startsWith(b, [0x00, 0x64, 0xff, 0x9b]) && allZero(b, 4, 12)) return worstOfEmbedded(classifyV4(b.subarray(12, 16)));
  if (allZero(b, 0, 12)) return worstOfEmbedded(classifyV4(b.subarray(12, 16)));
  if (startsWith(b, [0x20, 0x02])) return worstOfEmbedded(classifyV4(b.subarray(2, 6)));
  if (startsWith(b, [0xfe, 0x80], 10)) return 'link_local'; // fe80::/10
  if (startsWith(b, [0xfc], 7)) return 'unique_local'; // fc00::/7
  if (startsWith(b, [0xff])) return 'multicast';
  if (startsWith(b, [0x20, 0x01, 0x0d, 0xb8])) return 'documentation'; // 2001:db8::/32
  if (startsWith(b, [0x01, 0x00]) && allZero(b, 2, 8)) return 'reserved'; // 100::/64 discard
  if (startsWith(b, [0x20, 0x01, 0x00, 0x00])) return 'reserved'; // Teredo 2001::/32
  if (startsWith(b, [0x20, 0x01, 0x00, 0x02]) && allZero(b, 4, 6)) return 'benchmark'; // 2001:2::/48
  if (startsWith(b, [0x20], 3)) return 'public'; // 2000::/3 global unicast
  return 'reserved';
}

/** Translation/tunnel encodings never reach private space legitimately: anything non-public becomes 'reserved' unless it is metadata. */
function worstOfEmbedded(c: IpClass): IpClass {
  if (c === 'public' || c === 'metadata' || c === 'unspecified' || c === 'link_local') return c;
  return 'reserved';
}

export function classifyIp(ip: string): IpClass {
  const b = parseIp(ip);
  if (!b) throw new EgressError('EGRESS_INVALID_URL', `not an IP literal: ${ip}`);
  return b.length === 4 ? classifyV4(b) : classifyV6(b);
}

export function isIpAllowed(ip: string, profile: EgressProfile): { allowed: boolean; ipClass: IpClass } {
  const ipClass = classifyIp(ip);
  return { allowed: ALLOWED[profile].has(ipClass), ipClass };
}

// ─────────────────────────────────────────── URL + DNS checks

export interface ResolvedAddress {
  address: string;
  family: 4 | 6;
}
export type Resolver = (hostname: string) => Promise<ResolvedAddress[]>;

export const systemResolver: Resolver = async (hostname) => {
  const res = await dnsLookup(hostname, { all: true, verbatim: true });
  return res.map((r) => ({ address: r.address, family: r.family === 6 ? 6 : 4 }));
};

/** Validates scheme, credentials, port and literal-IP hosts. Returns the parsed URL. */
export function checkUrl(raw: string | URL, profile: EgressProfile): URL {
  let url: URL;
  try {
    url = typeof raw === 'string' ? new URL(raw) : new URL(raw.href);
  } catch {
    throw new EgressError('EGRESS_INVALID_URL', 'invalid URL');
  }
  const allowedSchemes = profile === 'strict_public' ? ['https:'] : ['https:', 'http:'];
  if (!allowedSchemes.includes(url.protocol)) throw new EgressError('EGRESS_INVALID_URL', `scheme ${url.protocol} not allowed for ${profile}`);
  if (url.username || url.password) throw new EgressError('EGRESS_INVALID_URL', 'credentials in URL are not allowed');
  if (profile === 'strict_public' && url.port !== '' && url.port !== '443') throw new EgressError('EGRESS_INVALID_URL', 'non-default port not allowed');
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new EgressError('EGRESS_INVALID_URL', 'missing host');
  if (parseIp(host)) {
    const { allowed, ipClass } = isIpAllowed(host, profile);
    if (!allowed) throw new EgressError('EGRESS_BLOCKED', `destination ${ipClass} address blocked for ${profile}`);
  } else if (profile === 'strict_public' && (host === 'localhost' || host.endsWith('.localhost') || !host.includes('.'))) {
    throw new EgressError('EGRESS_BLOCKED', 'non-public hostname blocked for strict_public');
  }
  return url;
}

/** Resolve once and require *every* address to be allowed (a single bad record blocks the request). */
export async function resolveAndCheck(hostname: string, profile: EgressProfile, resolver: Resolver = systemResolver): Promise<ResolvedAddress[]> {
  const host = hostname.replace(/^\[|\]$/g, '');
  if (parseIp(host)) {
    const { allowed, ipClass } = isIpAllowed(host, profile);
    if (!allowed) throw new EgressError('EGRESS_BLOCKED', `destination ${ipClass} address blocked for ${profile}`);
    return [{ address: host, family: isIP(host) === 6 ? 6 : 4 }];
  }
  let addrs: ResolvedAddress[];
  try {
    addrs = await resolver(host);
  } catch (err) {
    throw new EgressError('EGRESS_DNS_FAILED', `DNS lookup failed for ${host}`, { cause: err });
  }
  if (addrs.length === 0) throw new EgressError('EGRESS_DNS_FAILED', `no addresses for ${host}`);
  for (const a of addrs) {
    const { allowed, ipClass } = isIpAllowed(a.address, profile);
    if (!allowed) throw new EgressError('EGRESS_BLOCKED', `${host} resolves to a ${ipClass} address; blocked for ${profile}`);
  }
  return addrs;
}

// ─────────────────────────────────────────── pinned fetch

export interface SafeFetchOptions {
  profile: EgressProfile;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  resolver?: Resolver;
}

export interface SafeResponse {
  status: number;
  headers: Record<string, string>;
  url: string;
  /** Validated IP the final hop connected to. */
  remoteAddress: string;
  body: Buffer;
  text(): string;
  json<T = unknown>(): T;
}

const SENSITIVE_HEADERS = ['authorization', 'cookie', 'proxy-authorization', 'x-api-key', 'api-key'];

export async function safeFetch(rawUrl: string, opts: SafeFetchOptions): Promise<SafeResponse> {
  const maxRedirects = opts.maxRedirects ?? 3;
  const deadline = Date.now() + (opts.timeoutMs ?? 15_000);
  let url = checkUrl(rawUrl, opts.profile);
  let method = opts.method ?? 'GET';
  let body = opts.body;
  let headers: Record<string, string> = { ...(opts.headers ?? {}) };
  for (let hop = 0; ; hop++) {
    const [pinned] = await resolveAndCheck(url.hostname, opts.profile, opts.resolver);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new EgressError('EGRESS_TIMEOUT', 'request deadline exceeded');
    const res = await requestOnce(url, pinned!, { method, headers, body, timeoutMs: remaining, maxBytes: opts.maxBytes ?? 2 * 1024 * 1024 });
    if (res.status >= 300 && res.status < 400 && res.headers.location) {
      if (hop >= maxRedirects) throw new EgressError('EGRESS_TOO_MANY_REDIRECTS', `more than ${maxRedirects} redirects`);
      const next = checkUrl(new URL(res.headers.location, url), opts.profile);
      if (next.origin !== url.origin) {
        headers = Object.fromEntries(Object.entries(headers).filter(([k]) => !SENSITIVE_HEADERS.includes(k.toLowerCase())));
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === 'POST')) {
        method = 'GET';
        body = undefined;
      }
      url = next;
      continue;
    }
    return res;
  }
}

function requestOnce(
  url: URL,
  pinned: ResolvedAddress,
  o: { method: string; headers: Record<string, string>; body: string | Buffer | undefined; timeoutMs: number; maxBytes: number },
): Promise<SafeResponse> {
  const lib = url.protocol === 'https:' ? https : http;
  // Force the socket to the validated address; TLS SNI/Host still use the hostname.
  const lookup: LookupFunction = (_hostname, options, cb) => {
    if ((options as { all?: boolean }).all) {
      (cb as unknown as (e: null, a: { address: string; family: number }[]) => void)(null, [{ address: pinned.address, family: pinned.family }]);
    } else {
      cb(null, pinned.address, pinned.family);
    }
  };
  return new Promise<SafeResponse>((resolve, reject) => {
    const req = lib.request(
      url,
      {
        method: o.method,
        headers: { 'accept-encoding': 'identity', ...o.headers },
        lookup,
        agent: false,
        timeout: o.timeoutMs,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        const declared = Number(res.headers['content-length'] ?? 0);
        if (declared > o.maxBytes) {
          res.destroy();
          reject(new EgressError('EGRESS_RESPONSE_TOO_LARGE', `response larger than ${o.maxBytes} bytes`));
          return;
        }
        res.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size > o.maxBytes) {
            res.destroy();
            reject(new EgressError('EGRESS_RESPONSE_TOO_LARGE', `response larger than ${o.maxBytes} bytes`));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const body = Buffer.concat(chunks);
          const headers: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v;
          resolve({
            status: res.statusCode ?? 0,
            headers,
            url: url.href,
            remoteAddress: res.socket?.remoteAddress ?? pinned.address,
            body,
            text: () => body.toString('utf8'),
            json: <T>() => JSON.parse(body.toString('utf8')) as T,
          });
        });
        res.on('error', (err) => reject(new EgressError('EGRESS_NETWORK', 'response stream error', { cause: err })));
      },
    );
    req.setTimeout(o.timeoutMs, () => req.destroy(new EgressError('EGRESS_TIMEOUT', 'request timed out')));
    req.on('error', (err) => reject(err instanceof EgressError ? err : new EgressError('EGRESS_NETWORK', 'network error', { cause: err })));
    if (o.body !== undefined) req.write(o.body);
    req.end();
  });
}

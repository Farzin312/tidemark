import type {
  AuditEvent,
  ConsentRecord,
  OAuthClientRecord,
  OAuthStorePort,
  RateLimiterPort,
  RevokedReason,
  TokenRecord,
} from './types';

/**
 * In-memory `OAuthStorePort` for tests and single-process dev. Production uses the PostgreSQL
 * implementation in `@cadence/app` (`mcp_oauth_clients`, `mcp_tokens`, `consent_records`).
 */
export class InMemoryOAuthStore implements OAuthStorePort {
  readonly clients = new Map<string, OAuthClientRecord>();
  readonly tokens = new Map<string, TokenRecord>();
  readonly consents: ConsentRecord[] = [];
  readonly audit: AuditEvent[] = [];
  readonly userStatus = new Map<string, 'active' | 'disabled' | 'deleted'>();

  async insertClient(client: OAuthClientRecord): Promise<void> {
    this.clients.set(client.id, { ...client });
  }
  async findClientByClientId(clientId: string): Promise<OAuthClientRecord | null> {
    for (const c of this.clients.values()) if (c.clientId === clientId) return { ...c };
    return null;
  }
  async findClientById(id: string): Promise<OAuthClientRecord | null> {
    const c = this.clients.get(id);
    return c ? { ...c } : null;
  }
  async markClientConsented(id: string): Promise<void> {
    const c = this.clients.get(id);
    if (c) c.expiresAt = null;
  }

  async insertToken(token: TokenRecord): Promise<void> {
    for (const t of this.tokens.values()) if (t.tokenHash === token.tokenHash) throw new Error('duplicate token_hash');
    this.tokens.set(token.id, { ...token });
  }
  async findTokenByHash(tokenHash: string): Promise<TokenRecord | null> {
    for (const t of this.tokens.values()) if (t.tokenHash === tokenHash) return { ...t };
    return null;
  }
  async consumeToken(id: string, at: Date): Promise<boolean> {
    const t = this.tokens.get(id);
    if (!t || t.consumedAt !== null || t.revokedAt !== null) return false;
    t.consumedAt = at;
    return true;
  }
  async revokeToken(id: string, reason: RevokedReason, at: Date): Promise<void> {
    const t = this.tokens.get(id);
    if (t && !t.revokedAt) {
      t.revokedAt = at;
      t.revokedReason = reason;
    }
  }
  async revokeFamily(familyId: string, reason: RevokedReason, at: Date): Promise<number> {
    let n = 0;
    for (const t of this.tokens.values()) {
      if (t.familyId === familyId && !t.revokedAt) {
        t.revokedAt = at;
        t.revokedReason = reason;
        n++;
      }
    }
    return n;
  }
  async touchToken(id: string, lastUsedAt: Date, newExpiresAt?: Date): Promise<void> {
    const t = this.tokens.get(id);
    if (!t) return;
    t.lastUsedAt = lastUsedAt;
    if (newExpiresAt) t.expiresAt = newExpiresAt;
  }

  async findLatestConsent(userId: string, clientRowId: string): Promise<ConsentRecord | null> {
    const matches = this.consents.filter((c) => c.userId === userId && c.clientRowId === clientRowId);
    return matches.length ? { ...matches[matches.length - 1]! } : null;
  }
  async insertConsent(consent: ConsentRecord): Promise<void> {
    this.consents.push({ ...consent });
  }

  async getUserStatus(userId: string): Promise<'active' | 'disabled' | 'deleted' | null> {
    return this.userStatus.get(userId) ?? null;
  }
  async appendAudit(event: AuditEvent): Promise<void> {
    this.audit.push(event);
  }
}

export class InMemoryRateLimiter implements RateLimiterPort {
  private readonly windows = new Map<string, { start: number; count: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  async consume(key: string, limit: number, windowMs: number): Promise<{ allowed: boolean; retryAfterS: number }> {
    const t = this.now();
    let w = this.windows.get(key);
    if (!w || t - w.start >= windowMs) {
      w = { start: t, count: 0 };
      this.windows.set(key, w);
    }
    w.count++;
    const allowed = w.count <= limit;
    return { allowed, retryAfterS: allowed ? 0 : Math.ceil((w.start + windowMs - t) / 1000) };
  }
}

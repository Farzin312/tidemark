/**
 * AI data-egress consents (`consent_records`, append-only). Users decide per consent type, either globally
 * (`subject_type = 'none'`) or for one model connection (`subject_type = 'model_connection'`).
 *
 * Resolution (`hasGrantedConsent`): a connection-scoped decision, when one exists, wins over the global one — so a
 * user can grant remote vision globally yet revoke it for one provider, or grant only a single provider. Otherwise the
 * latest global decision applies. No row = not granted.
 */
import { ConsentTypeUserManaged, type ConsentStatusDto, type UpdateConsentInput } from '@cadence/contracts';
import { identityRepo, type UserTx } from '@cadence/db';
import type { ActorContext } from '../core';
import { audit } from '../core';
import { Errors } from '../errors';

export const USER_MANAGED_CONSENTS = ConsentTypeUserManaged.options;
export type UserManagedConsent = (typeof USER_MANAGED_CONSENTS)[number];
export const AI_EGRESS_POLICY_VERSION = 'ai-egress@1';

interface LatestRow {
  consent_type: UserManagedConsent;
  subject_type: 'none' | 'model_connection';
  subject_id: string | null;
  decision: 'granted' | 'revoked' | 'denied';
  created_at: Date;
}

/** Latest decision per (consent_type, subject) for the user-managed AI consent types. */
async function latestDecisions(tx: UserTx): Promise<LatestRow[]> {
  const { rows } = await tx.query<LatestRow>(
    `SELECT DISTINCT ON (consent_type, subject_type, subject_id) consent_type, subject_type, subject_id, decision, created_at
       FROM consent_records
      WHERE user_id = $1 AND consent_type = ANY($2::text[]) AND subject_type IN ('none', 'model_connection')
      ORDER BY consent_type, subject_type, subject_id, created_at DESC, id DESC`,
    [tx.userId, USER_MANAGED_CONSENTS],
  );
  return rows;
}

function toStatus(r: LatestRow): ConsentStatusDto {
  return {
    consent_type: r.consent_type,
    decision: r.decision === 'granted' ? 'granted' : 'revoked',
    subject_type: r.subject_type,
    subject_id: r.subject_id,
    updated_at: r.created_at.toISOString(),
  };
}

/**
 * Every user-managed consent type gets a global entry (`decision: 'none'` when never decided), followed by any
 * connection-scoped decisions.
 */
export async function listConsents(tx: UserTx): Promise<ConsentStatusDto[]> {
  const rows = await latestDecisions(tx);
  const out: ConsentStatusDto[] = [];
  for (const type of USER_MANAGED_CONSENTS) {
    const global = rows.find((r) => r.consent_type === type && r.subject_type === 'none');
    out.push(global ? toStatus(global) : { consent_type: type, decision: 'none', subject_type: 'none', subject_id: null, updated_at: null });
  }
  for (const r of rows) if (r.subject_type === 'model_connection') out.push(toStatus(r));
  return out;
}

export async function updateConsent(tx: UserTx, ctx: ActorContext, input: UpdateConsentInput): Promise<ConsentStatusDto[]> {
  if (ctx.actor !== 'user') throw Errors.forbidden('Consent can only be changed by the account owner');
  const subjectType = input.subject_type ?? 'none';
  const subjectId = subjectType === 'model_connection' ? (input.subject_id ?? null) : null;
  if (subjectId) {
    const { rows } = await tx.query(`SELECT 1 FROM model_connections WHERE id = $1 AND (user_id = $2 OR user_id IS NULL)`, [subjectId, tx.userId]);
    if (!rows[0]) throw Errors.notFound('Model connection');
  }
  const rec = await identityRepo.recordConsent(tx, {
    consentType: input.consent_type,
    decision: input.decision,
    policyVersion: AI_EGRESS_POLICY_VERSION,
    sourceChannel: 'ui',
    subjectType,
    subjectId,
  });
  await audit(tx, ctx, {
    action: 'consent.update',
    entityType: 'consent_record',
    entityId: rec.id,
    metadata: { consent_type: input.consent_type, decision: input.decision, subject_type: subjectType, ...(subjectId ? { subject_id: subjectId } : {}) },
  });
  return listConsents(tx);
}

/** True when the connection-scoped decision (if any) — else the global decision — is `granted`. */
export async function hasGrantedConsent(tx: UserTx, consentType: UserManagedConsent, connectionId?: string | null): Promise<boolean> {
  const { rows } = await tx.query<{ subject_type: 'none' | 'model_connection'; decision: string }>(
    `SELECT DISTINCT ON (subject_type) subject_type, decision
       FROM consent_records
      WHERE user_id = $1 AND consent_type = $2
        AND (subject_type = 'none' OR (subject_type = 'model_connection' AND subject_id = $3::uuid))
      ORDER BY subject_type, created_at DESC, id DESC`,
    [tx.userId, consentType, connectionId ?? null],
  );
  const scoped = rows.find((r) => r.subject_type === 'model_connection');
  if (scoped) return scoped.decision === 'granted';
  return rows.find((r) => r.subject_type === 'none')?.decision === 'granted';
}

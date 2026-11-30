'use client';

import type { SettingsDto } from '@cadence/contracts';
import { Check, Copy, Loader2, LogOut, MonitorSmartphone, Trash2, UserPlus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { api, ApiError, type InviteCreatedDto, type InviteDto } from '../../lib/client/api';
import { fmtDate, fmtRelative, localDate } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { useToast } from '../ui/Toast';
import { cx, Field, InlineError, LoadError, Segmented, SkeletonRows } from '../ui/kit';

/** Copies text and confirms in place. Falls back to selecting the text when the clipboard is blocked. */
export function CopyButton({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.setTimeout(() => setDone(false), 1800);
    } catch {
      toast.push({ title: "Couldn't reach the clipboard", detail: 'Select the text and copy it manually.', tone: 'attn' });
    }
  };
  return (
    <button type="button" className={cx('btn btn-sm tactile', className)} onClick={() => void copy()} aria-live="polite">
      {done ? <Check size={13} className="text-ok" /> : <Copy size={13} />} {done ? 'Copied' : label}
    </button>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2">
      <dt className="text-[12.5px] text-ink-3">{label}</dt>
      <dd className="min-w-0 text-right text-[13.5px] font-medium text-ink">{children}</dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── account & security

export function AccountSecurity({ account, isDemo }: { account: SettingsDto['account']; isDemo: boolean }) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<'here' | 'everywhere' | null>(null);
  const [confirming, setConfirming] = useState(false);

  const signOut = async (everywhere: boolean) => {
    setBusy(everywhere ? 'everywhere' : 'here');
    try {
      await api.auth.logout({ everywhere });
    } catch (error) {
      // The cookie may already be gone; either way the next page is the sign-in screen.
      if (!(error instanceof ApiError && error.unauthenticated)) toast.fail(everywhere ? "Couldn't confirm every device was signed out" : "Couldn't sign out cleanly", error);
    } finally {
      router.replace('/login');
    }
  };

  return (
    <div className="panel px-5 py-5">
      <dl className="divide-y divide-line">
        <Row label="Signed in as">
          <span className="num break-all">{account.email ?? '—'}</span>
          {isDemo ? <span className="chip ml-2">demo</span> : null}
        </Row>
        <Row label="Role">
          <span className="chip chip-accent">{account.role}</span>
        </Row>
        <Row label="Member since">{fmtDate(localDate(new Date(account.created_at)), { weekday: false, year: true })}</Row>
        <Row label="Last sign-in">{account.last_login_at ? fmtRelative(account.last_login_at) : '—'}</Row>
      </dl>

      <div className="mt-4 grid gap-3 border-t border-line pt-4 sm:grid-cols-2">
        <div className="rounded-xl border border-line px-4 py-3.5">
          <p className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            <LogOut size={15} aria-hidden /> Sign out
          </p>
          <p className="mt-1 text-[12.5px] leading-snug text-ink-3">Ends the session in this browser only. Other devices stay signed in.</p>
          <button type="button" className="btn tactile mt-3" disabled={busy !== null} onClick={() => void signOut(false)}>
            {busy === 'here' ? <Loader2 size={14} className="animate-spin" /> : null} Sign out
          </button>
        </div>

        <div className="rounded-xl border border-line px-4 py-3.5">
          <p className="flex items-center gap-2 text-[14px] font-semibold text-ink">
            <MonitorSmartphone size={15} aria-hidden /> Sign out all devices
          </p>
          <p className="mt-1 text-[12.5px] leading-snug text-ink-3">Ends every session for this account — every browser and every installed app, including this one. Use it if a device is lost or shared.</p>
          {confirming ? (
            <div className="rise mt-3 flex flex-wrap items-center gap-2">
              <button type="button" className="btn btn-ink tactile" disabled={busy !== null} onClick={() => void signOut(true)}>
                {busy === 'everywhere' ? <Loader2 size={14} className="animate-spin" /> : null} Yes, sign out everywhere
              </button>
              <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </div>
          ) : (
            <button type="button" className="btn tactile mt-3" onClick={() => setConfirming(true)}>
              Sign out all devices
            </button>
          )}
        </div>
      </div>
      <p className="mt-3 text-[11.5px] leading-snug text-ink-3">Connected apps keep their own access. Revoke those under Connected apps.</p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── invites

type InviteState = 'pending' | 'accepted' | 'revoked' | 'expired';

function inviteState(i: InviteDto, now: number): InviteState {
  if (i.consumed_at) return 'accepted';
  if (i.revoked_at) return 'revoked';
  if (new Date(i.expires_at).getTime() < now) return 'expired';
  return 'pending';
}

const STATE_CHIP: Record<InviteState, string> = { pending: 'chip-accent', accepted: 'chip-ok', revoked: 'chip-dashed', expired: 'chip-dashed' };

/** The shareable sign-up link. The server's invite URL carries the token; the sign-up screen here lives at /setup. */
function setupLink(created: InviteCreatedDto): string {
  try {
    const url = new URL(created.invite_url);
    const token = url.searchParams.get('invite') ?? url.searchParams.get('token');
    if (!token) return created.invite_url;
    return `${url.origin}/setup?invite=${encodeURIComponent(token)}&email=${encodeURIComponent(created.email)}`;
  } catch {
    return created.invite_url;
  }
}

/** Owner / admin only: invite people to this instance, copy the one-time link, revoke unused invites. */
export function InvitesPanel({ instance }: { instance: SettingsDto['instance'] }) {
  const toast = useToast();
  const invites = useApi('invites', (signal) => api.auth.invites.list(signal));
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  // Links are shown once by the server; they live only in this tab until it closes.
  const [links, setLinks] = useState<Record<string, string>>({});
  const [blocked, setBlocked] = useState(false);

  const singleUser = instance.mode === 'single_user' || blocked;
  const forbiddenList = invites.error instanceof ApiError && (invites.error.status === 403 || invites.error.code === 'POLICY_DENIED' || invites.error.code === 'FORBIDDEN');
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  // Read once per render; invite expiry is day-scale, so second-level drift is irrelevant.
  const [now] = useState(() => Date.now());

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await api.auth.invites.create({ email: email.trim().toLowerCase(), role });
      setLinks((m) => ({ ...m, [created.id]: setupLink(created) }));
      setEmail('');
      invites.reload();
      toast.push({ title: `Invite ready for ${created.email}`, detail: 'Copy the link below — it is shown once', tone: 'ok' });
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 403 || cause.code === 'POLICY_DENIED' || cause.code === 'FORBIDDEN')) setBlocked(true);
      else setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (invite: InviteDto) => {
    setRevoking(invite.id);
    try {
      await api.auth.invites.revoke(invite.id);
      setLinks((m) => {
        const next = { ...m };
        delete next[invite.id];
        return next;
      });
      invites.reload();
      toast.push({ title: 'Invite revoked', detail: `${invite.email} can no longer use that link`, tone: 'ok' });
    } catch (cause) {
      toast.fail('The invite was not revoked', cause);
    } finally {
      setRevoking(null);
    }
  };

  return (
    <div className="panel px-5 py-5">
      {singleUser ? (
        <div className="rounded-xl border border-dashed border-line-strong px-4 py-3.5">
          <p className="text-[14px] font-semibold text-ink">This instance is set up for one person.</p>
          <p className="mt-1 max-w-[66ch] text-[12.5px] leading-snug text-ink-2">
            Invitations are switched off in single-user mode, so nobody else can create an account here. To share it with family or friends, whoever runs the server can set <code className="num rounded bg-surface px-1 py-0.5 text-[12px]">CADENCE_MODE=multi_user</code> and
            restart — then invites appear here. Your data stays separate from theirs either way.
          </p>
        </div>
      ) : (
        <form
          className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (validEmail && !busy) void create();
          }}
        >
          <Field label="Their email">
            <input className="input" type="email" autoComplete="off" spellCheck={false} placeholder="sam@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          <div>
            <span className="label">Role</span>
            <Segmented
              label="Role for the invited person"
              value={role}
              onChange={setRole}
              options={[
                { value: 'member', label: 'Member', tip: 'Their own private data; no instance controls' },
                { value: 'admin', label: 'Admin', tip: 'Can also invite people and manage the instance' },
              ]}
            />
          </div>
          <button type="submit" className="btn btn-primary tactile" disabled={!validEmail || busy}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={15} />} Create invite
          </button>
        </form>
      )}
      {error ? <InlineError error={error} /> : null}

      <div className="mt-5 border-t border-line pt-4">
        <p className="eyebrow mb-2">Invites</p>
        {invites.initial ? (
          <SkeletonRows rows={2} />
        ) : forbiddenList ? (
          <p className="text-[12.5px] text-ink-3">Only an owner or admin can see this instance&apos;s invites.</p>
        ) : invites.data === null ? (
          <LoadError error={invites.error} what="the invites" onRetry={invites.reload} compact />
        ) : invites.data.length === 0 ? (
          <p className="text-[12.5px] leading-snug text-ink-3">{singleUser ? 'No invites exist.' : 'No invites yet. Each one is tied to an email address and works once.'}</p>
        ) : (
          <ul className="divide-y divide-line">
            {invites.data.map((invite) => {
              const state = inviteState(invite, now);
              const link = links[invite.id];
              return (
                <li key={invite.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
                    <span className="num min-w-0 flex-1 break-all text-[13.5px] font-semibold text-ink">{invite.email}</span>
                    <span className="chip">{invite.role}</span>
                    <span className={cx('chip', STATE_CHIP[state])}>{state}</span>
                    {state === 'pending' ? (
                      <button type="button" className="btn btn-quiet btn-sm" disabled={revoking === invite.id} onClick={() => void revoke(invite)}>
                        {revoking === invite.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />} Revoke
                      </button>
                    ) : null}
                  </div>
                  <p className="mt-1 text-[11.5px] text-ink-3">
                    Created {fmtRelative(invite.created_at)}
                    {state === 'pending' ? ` · expires ${fmtDate(localDate(new Date(invite.expires_at)), { year: true })}` : ''}
                    {invite.consumed_at ? ` · accepted ${fmtRelative(invite.consumed_at)}` : ''}
                    {invite.revoked_at ? ` · revoked ${fmtRelative(invite.revoked_at)}` : ''}
                  </p>
                  {link && state === 'pending' ? (
                    <div className="rise mt-2.5 flex flex-wrap items-center gap-2 rounded-xl border border-accent/50 bg-accent-soft/40 px-3 py-2.5">
                      <input className="input input-sm num min-w-0 flex-1 !bg-transparent" readOnly aria-label={`Invite link for ${invite.email}`} value={link} onFocus={(e) => e.currentTarget.select()} />
                      <CopyButton text={link} label="Copy link" />
                      <p className="w-full text-[11.5px] leading-snug text-ink-2">Shown once. Send it to {invite.email} yourself — this instance does not email it. Anyone holding the link can sign up as them until it is used, revoked or expires.</p>
                    </div>
                  ) : state === 'pending' ? (
                    <p className="mt-1 text-[11.5px] leading-snug text-ink-3">The link was shown when this invite was created and can&apos;t be displayed again. Lost it? Revoke this one and create another.</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

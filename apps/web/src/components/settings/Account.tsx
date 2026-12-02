'use client';

import type { SettingsDto } from '@cadence/contracts';
import { Check, Copy, Download, Loader2, Share, Trash2, UserPlus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, type ReactNode } from 'react';
import { api, ApiError, type InviteCreatedDto, type InviteDto, type ManagedUserDto } from '../../lib/client/api';
import { fmtDate, fmtRelative, localDate } from '../../lib/client/format';
import { useApi } from '../../lib/client/hooks';
import { clearCachedUnits } from '../../lib/client/units';
import { useToast } from '../ui/Toast';
import { cx, Field, InlineError, LoadError, Segmented, SkeletonRows } from '../ui/kit';
import { useInstallPrompt } from './install';

/** Copies text and confirms in place. */
export function CopyButton({ text, label = 'Copy', className }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      window.setTimeout(() => setDone(false), 1800);
    } catch {
      toast.push({ title: "Couldn't reach the clipboard", detail: 'Select and copy manually.', tone: 'attn' });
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
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
      <dt className="shrink-0 text-[12.5px] text-ink-3">{label}</dt>
      <dd className="min-w-0 break-words text-right text-[13.5px] font-medium text-ink">{children}</dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── account & security

/** One action as a hairline row: what it does on the left, the control on the right. */
function ActionRow({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 border-t border-line py-4">
      <div className="min-w-0">
        <p className="text-[13.5px] font-medium text-ink">{title}</p>
        <p className="mt-0.5 text-[12px] leading-snug text-ink-3">{note}</p>
      </div>
      <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>
    </div>
  );
}

/** Mirrors the server's rules so most mistakes are caught before the request. */
const MIN_PASSWORD_LENGTH = 12;
const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{2,31}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function AccountSecurity({
  account,
  username,
  isDemo,
  onChanged,
}: {
  account: SettingsDto['account'];
  username?: string | null;
  isDemo: boolean;
  /** Called after the username or email changed, so the session and settings can be re-read. */
  onChanged?: () => void;
}) {
  const router = useRouter();
  const toast = useToast();
  const [busy, setBusy] = useState<'here' | 'everywhere' | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [editing, setEditing] = useState<'details' | 'password' | null>(null);

  const signOut = async (everywhere: boolean) => {
    setBusy(everywhere ? 'everywhere' : 'here');
    try {
      await api.auth.logout({ everywhere });
      clearCachedUnits();
      router.replace('/login');
    } catch (error) {
      if (error instanceof ApiError && error.unauthenticated) {
        clearCachedUnits();
        router.replace('/login');
        return;
      }
      toast.fail(everywhere ? "Couldn't sign out all devices" : "Couldn't sign out cleanly", error);
      setBusy(null);
      setConfirming(false);
    }
  };

  return (
    <div>
      <dl className="divide-y divide-line rounded-xl border border-line bg-surface px-3.5">
        <Row label="Signed in as">
          <span className="inline-flex flex-wrap items-center justify-end gap-x-2 gap-y-0.5">
            {username ? <span className="num font-semibold text-ink">@{username}</span> : null}
            <span className={cx('num break-all', username ? 'text-[12.5px] text-ink-3' : 'text-ink')}>{account.email ?? '—'}</span>
            {isDemo ? <span className="chip">demo</span> : null}
          </span>
        </Row>
        <Row label="Role">
          <span className="chip chip-accent">{account.role}</span>
        </Row>
        <Row label="Member since">{fmtDate(localDate(new Date(account.created_at)), { weekday: false, year: true })}</Row>
        <Row label="Last sign-in">{account.last_login_at ? fmtRelative(account.last_login_at) : '—'}</Row>
      </dl>

      <div className="mt-2">
        <ActionRow title="Account details" note={isDemo ? 'The demo account cannot be edited.' : 'Your username and the email you sign in with.'}>
          <button type="button" className="btn tactile" disabled={isDemo} aria-expanded={editing === 'details'} onClick={() => setEditing((e) => (e === 'details' ? null : 'details'))}>
            {editing === 'details' ? 'Close' : 'Edit'}
          </button>
        </ActionRow>
        {editing === 'details' ? (
          <AccountDetailsForm
            username={username ?? ''}
            email={account.email ?? ''}
            onDone={() => {
              setEditing(null);
              onChanged?.();
            }}
          />
        ) : null}
        <ActionRow title="Password" note={isDemo ? 'The demo account cannot be edited.' : 'Changing it signs out every other device.'}>
          <button type="button" className="btn tactile" disabled={isDemo} aria-expanded={editing === 'password'} onClick={() => setEditing((e) => (e === 'password' ? null : 'password'))}>
            {editing === 'password' ? 'Close' : 'Change password'}
          </button>
        </ActionRow>
        {editing === 'password' ? <PasswordForm onDone={() => setEditing(null)} /> : null}
        <ActionRow title="Sign out" note="This browser only.">
          <button type="button" className="btn tactile" disabled={busy !== null} onClick={() => void signOut(false)}>
            {busy === 'here' ? <Loader2 size={14} className="animate-spin" /> : null} Sign out
          </button>
        </ActionRow>
        <ActionRow title="Sign out all devices" note="Signs out all browsers and revokes connected MCP apps.">
          {confirming ? (
            <>
              <button type="button" className="btn btn-ink tactile" disabled={busy !== null} onClick={() => void signOut(true)}>
                {busy === 'everywhere' ? <Loader2 size={14} className="animate-spin" /> : null} Confirm
              </button>
              <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => setConfirming(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="btn tactile" disabled={busy !== null} onClick={() => setConfirming(true)}>
              Sign out all devices
            </button>
          )}
        </ActionRow>
      </div>
    </div>
  );
}

/** Inline detail under an action row: hangs off a left rule, never a box. */
function InlineForm({ label, onSubmit, children }: { label: string; onSubmit: () => void; children: ReactNode }) {
  return (
    <form
      aria-label={label}
      className="animate-enter mb-4 border-l-2 border-line-strong pl-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
    </form>
  );
}

function AccountDetailsForm({ username, email, onDone }: { username: string; email: string; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(username);
  const [mail, setMail] = useState(email);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const nextName = name.trim().toLowerCase();
  const nextMail = mail.trim().toLowerCase();
  const nameChanged = nextName !== username.toLowerCase();
  const mailChanged = nextMail !== email.toLowerCase();
  const nameBad = nameChanged && !USERNAME_RE.test(nextName);
  const mailBad = mailChanged && !EMAIL_RE.test(nextMail);
  const dirty = nameChanged || mailChanged;

  const submit = async () => {
    if (!dirty || nameBad || mailBad || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.auth.updateAccount({
        ...(nameChanged ? { username: nextName } : {}),
        ...(mailChanged ? { email: nextMail } : {}),
        ...(mailChanged && password ? { current_password: password } : {}),
      });
      toast.push({ title: 'Account details saved', detail: [nameChanged ? `@${nextName}` : null, mailChanged ? nextMail : null].filter(Boolean).join(' · '), tone: 'ok' });
      onDone();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <InlineForm label="Account details" onSubmit={() => void submit()}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Username" hint={nameBad ? <span className="text-err">3–32 characters: letters, digits, . _ -</span> : 'Lowercase. You can sign in with it.'}>
          <input className="input num text-[13.5px]" autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={32} aria-invalid={nameBad} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Email" hint={mailBad ? <span className="text-err">Enter a valid email address.</span> : undefined}>
          <input className="input text-[13.5px]" type="email" autoComplete="email" spellCheck={false} maxLength={254} aria-invalid={mailBad} value={mail} onChange={(e) => setMail(e.target.value)} />
        </Field>
        {mailChanged ? (
          <Field label="Current password" hint="Needed to change your email. Leave blank if this account has no password." className="sm:col-span-2">
            <input className="input" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
        ) : null}
      </div>
      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary tactile" disabled={!dirty || nameBad || mailBad || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Save details
        </button>
        <p aria-live="polite" className="text-[12px]">
          {busy ? <span className="font-medium text-ink-2">Saving…</span> : dirty ? <span className="font-medium text-attn">Unsaved changes</span> : <span className="text-ink-3">Up to date</span>}
        </p>
      </div>
    </InlineForm>
  );
}

function PasswordForm({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const hintId = useId();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const short = next !== '' && next.length < MIN_PASSWORD_LENGTH;
  const mismatch = again !== '' && again !== next;
  const ready = next.length >= MIN_PASSWORD_LENGTH && again === next;

  const submit = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.auth.changePassword({ ...(current ? { current_password: current } : {}), new_password: next });
      toast.push({ title: 'Password changed', detail: 'Every other device was signed out', tone: 'ok' });
      onDone();
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  return (
    <InlineForm label="Change password" onSubmit={() => void submit()}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Current password" hint="Leave blank only if this account has no password yet." className="sm:col-span-2">
          <input className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
        </Field>
        <Field label="New password" hint={<span id={hintId} className={short ? 'text-err' : undefined}>At least {MIN_PASSWORD_LENGTH} characters.</span>}>
          <input className="input" type="password" autoComplete="new-password" minLength={MIN_PASSWORD_LENGTH} maxLength={1024} aria-invalid={short} aria-describedby={hintId} value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="Repeat new password" hint={mismatch ? <span className="text-err">The two passwords differ.</span> : undefined}>
          <input className="input" type="password" autoComplete="new-password" maxLength={1024} aria-invalid={mismatch} value={again} onChange={(e) => setAgain(e.target.value)} />
        </Field>
      </div>
      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
        </div>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="submit" className="btn btn-primary tactile" disabled={!ready || busy}>
          {busy ? <Loader2 size={14} className="animate-spin" /> : null} Change password
        </button>
        <p aria-live="polite" className="text-[12px]">
          {busy ? (
            <span className="font-medium text-ink-2">Saving…</span>
          ) : ready ? (
            <span className="font-medium text-ok">Ready to update</span>
          ) : short || mismatch ? (
            <span className="font-medium text-err">Check requirements above</span>
          ) : (
            <span className="text-ink-3">Enter a new password</span>
          )}
        </p>
      </div>
    </InlineForm>
  );
}

// ─────────────────────────────────────────────────────────────── install on a phone

const IOS_STEPS: ReactNode[] = [
  <>
    Open this page in <strong className="font-semibold text-ink">Safari</strong>.
  </>,
  <>
    Tap the <strong className="font-semibold text-ink">Share</strong> button <Share size={13} className="mx-0.5 inline align-[-2px] text-ink-2" aria-hidden /> in the toolbar.
  </>,
  <>
    Choose <strong className="font-semibold text-ink">Add to Home Screen</strong>, then <strong className="font-semibold text-ink">Add</strong>.
  </>,
];

/**
 * Puts Tidemark on a Home Screen. Chromium browsers (Android, and Chrome or Edge on a computer) hand over a
 * native prompt, so that is one tap; Safari on iPhone and iPad has no such prompt, so the three steps are spelled
 * out. The block for the device in hand comes first.
 */
export function InstallPanel() {
  const toast = useToast();
  const installer = useInstallPrompt();
  const [busy, setBusy] = useState(false);

  const install = async () => {
    setBusy(true);
    const outcome = await installer.install();
    setBusy(false);
    if (outcome === 'accepted') toast.push({ title: 'Tidemark installed', detail: 'Open it from your Home Screen', tone: 'ok' });
    else if (outcome === 'unavailable') toast.push({ title: "The browser didn't offer an install", detail: 'Use its menu: Install app, or Add to Home screen.', tone: 'attn' });
  };

  const chromium = (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5 py-4">
      <div className="min-w-0">
        <p className="text-[13.5px] font-medium text-ink">Android, and Chrome or Edge on a computer</p>
        <p className="mt-0.5 max-w-[58ch] text-[12px] leading-snug text-ink-3">
          {installer.canInstall ? 'One tap. Tidemark then opens full screen from your Home Screen or dock.' : 'No Install button here? Open the browser menu (⋮) and choose Install app or Add to Home screen.'}
        </p>
      </div>
      <button type="button" className="btn btn-primary tactile shrink-0" disabled={!installer.canInstall || busy} onClick={() => void install()}>
        {busy ? <Loader2 size={14} className="animate-spin" /> : <Download size={15} />} Install
      </button>
    </div>
  );

  const ios = (
    <div className="py-4">
      <p className="text-[13.5px] font-medium text-ink">iPhone and iPad</p>
      <ol className="mt-2.5 space-y-2">
        {IOS_STEPS.map((step, i) => (
          <li key={i} className="flex gap-3 text-[12.5px] leading-snug text-ink-3">
            <span className="num w-4 shrink-0 font-semibold text-accent-ink" aria-hidden>
              {i + 1}
            </span>
            <span className="min-w-0">{step}</span>
          </li>
        ))}
      </ol>
    </div>
  );

  return (
    <div>
      {installer.installed ? (
        <p className="mb-1 flex items-center gap-2 text-[12.5px] font-medium text-ink-2">
          <Check size={14} className="text-ok" aria-hidden /> Installed on this device.
        </p>
      ) : null}
      <div className="divide-y divide-line [&>*:first-child]:pt-0 [&>*:last-child]:pb-0">
        {installer.platform === 'ios' ? ios : chromium}
        {installer.platform === 'ios' ? chromium : ios}
      </div>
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

function isForbidden(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 403 || error.code === 'POLICY_DENIED' || error.code === 'FORBIDDEN');
}

/**
 * The link an invited person opens. The token rides in the URL fragment (`/setup#invite=…&email=…`), which
 * browsers never send to a server, so it stays out of access logs and referrers. Older `?invite=` /
 * `?token=` server responses are rewritten to the same fragment form.
 */
function setupLink(created: InviteCreatedDto): string {
  try {
    const url = new URL(created.invite_url);
    const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
    const token = fragment.get('invite') ?? fragment.get('token') ?? url.searchParams.get('invite') ?? url.searchParams.get('token');
    if (!token) return created.invite_url;
    return `${url.origin}/setup#invite=${encodeURIComponent(token)}&email=${encodeURIComponent(created.email)}`;
  } catch {
    return created.invite_url;
  }
}

/** Create, copy and revoke invites. Only an owner may grant the admin role; admins invite members. */
export function InvitesPanel({ instance, isOwner = false }: { instance: SettingsDto['instance']; isOwner?: boolean }) {
  const toast = useToast();
  const invites = useApi('invites', (signal) => api.auth.invites.list(signal));
  const [email, setEmail] = useState('');
  const [pickedRole, setPickedRole] = useState<'member' | 'admin'>('member');
  const [busy, setBusy] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [blocked, setBlocked] = useState(false);

  const role = isOwner ? pickedRole : 'member';
  const singleUser = instance.mode === 'single_user' || blocked;
  const forbiddenList = isForbidden(invites.error);
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const [now] = useState(() => Date.now());

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const created = await api.auth.invites.create({ email: email.trim().toLowerCase(), role });
      setLinks((m) => ({ ...m, [created.id]: setupLink(created) }));
      setEmail('');
      invites.reload();
      toast.push({ title: `Invite ready for ${created.email}`, detail: 'Shown once — copy the link below.', tone: 'ok' });
    } catch (cause) {
      if (isForbidden(cause)) setBlocked(true);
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
      toast.push({ title: 'Invite revoked', detail: invite.email, tone: 'ok' });
    } catch (cause) {
      toast.fail('The invite was not revoked', cause);
    } finally {
      setRevoking(null);
    }
  };

  return (
    <div className="min-w-0">
      {singleUser ? (
        <p className="text-[13px] leading-snug text-ink-3">Invites are off while this instance runs in single-user mode.</p>
      ) : (
        <form
          className={cx('grid min-w-0 grid-cols-1 gap-3 sm:items-end', isOwner ? 'sm:grid-cols-[minmax(0,1fr)_auto_auto]' : 'sm:grid-cols-[minmax(0,1fr)_auto]')}
          onSubmit={(e) => {
            e.preventDefault();
            if (validEmail && !busy) void create();
          }}
        >
          <Field label="Email">
            <input className="input" type="email" autoComplete="off" spellCheck={false} placeholder="name@example.com" value={email} onChange={(e) => setEmail(e.target.value)} />
          </Field>
          {isOwner ? (
            <div>
              <span className="label">Role</span>
              <Segmented
                label="Role for the invited person"
                value={pickedRole}
                onChange={setPickedRole}
                options={[
                  { value: 'member', label: 'Member' },
                  { value: 'admin', label: 'Admin' },
                ]}
              />
            </div>
          ) : null}
          <button type="submit" className="btn btn-primary tactile" disabled={!validEmail || busy}>
            {busy ? <Loader2 size={14} className="animate-spin" /> : <UserPlus size={15} />} {isOwner ? 'Create invite' : 'Invite member'}
          </button>
        </form>
      )}
      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
        </div>
      ) : null}

      <div className="mt-6">
        {invites.initial ? (
          <SkeletonRows rows={2} />
        ) : forbiddenList ? (
          <p className="border-t border-line pt-4 text-[12.5px] text-ink-3">Owner or admin access required.</p>
        ) : invites.data === null ? (
          <LoadError error={invites.error} what="the invites" onRetry={invites.reload} compact />
        ) : invites.data.length === 0 ? (
          <p className="border-t border-line pt-4 text-[12.5px] text-ink-3">No invites yet.</p>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {invites.data.map((invite) => {
              const state = inviteState(invite, now);
              const link = links[invite.id];
              return (
                <li key={invite.id} className="py-3.5">
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                    <span className="num min-w-0 flex-1 break-all text-[13.5px] font-semibold text-ink">{invite.email}</span>
                    <span className="chip">{invite.role}</span>
                    <span className={cx('chip', STATE_CHIP[state])}>{state}</span>
                    {isOwner && invite.invited_by ? (
                      <span className="chip chip-dashed" data-tip="Who created this invite" data-tip-align="right">
                        by {invite.invited_by}
                      </span>
                    ) : null}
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
                    {!link && state === 'pending' ? ' · link shown once on creation — revoke and recreate if lost' : ''}
                  </p>
                  {link && state === 'pending' ? (
                    <div className="animate-enter mt-3 border-l-2 border-accent pl-3">
                      <p className="eyebrow !text-accent-ink">One-time link</p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                        <input className="input input-sm num min-w-0 flex-1 basis-[220px]" readOnly aria-label={`Invite link for ${invite.email}`} value={link} onFocus={(e) => e.currentTarget.select()} />
                        <CopyButton text={link} label="Copy link" />
                      </div>
                      <p className="mt-1.5 text-[11.5px] text-ink-3">Shown once. Copy it now and send it yourself.</p>
                    </div>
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

// ─────────────────────────────────────────────────────────────── members (owner only)

const STATUS_CHIP: Record<ManagedUserDto['status'], { cls: string; label: string }> = {
  active: { cls: 'chip-ok', label: 'active' },
  disabled: { cls: 'chip-err', label: 'disabled' },
  pending_deletion: { cls: 'chip-dashed', label: 'pending deletion' },
};

/** Every account on the instance, with Disable / Re-enable. The owner's own row is never actionable. */
export function MembersPanel({ currentUserId }: { currentUserId: string }) {
  const toast = useToast();
  const users = useApi('auth-users', (signal) => api.auth.users.list(signal));
  const [changing, setChanging] = useState<string | null>(null);

  const setStatus = async (user: ManagedUserDto, status: 'active' | 'disabled') => {
    setChanging(user.id);
    const who = user.username ? `@${user.username}` : (user.email ?? user.display_name ?? 'Member');
    try {
      await api.auth.users.setStatus(user.id, status);
      toast.push({ title: status === 'disabled' ? `${who} disabled` : `${who} re-enabled`, detail: status === 'disabled' ? 'Sign-in is blocked until re-enabled.' : 'They can sign in again.', tone: 'ok' });
      users.reload();
    } catch (cause) {
      toast.fail(status === 'disabled' ? 'The account was not disabled' : 'The account was not re-enabled', cause);
    } finally {
      setChanging(null);
    }
  };

  if (users.initial) return <SkeletonRows rows={2} />;
  if (isForbidden(users.error)) return <p className="text-[12.5px] text-ink-3">Owner access required.</p>;
  if (users.data === null) return <LoadError error={users.error} what="the member list" onRetry={users.reload} compact />;
  if (users.data.length === 0) return <p className="text-[12.5px] text-ink-3">No members yet.</p>;

  return (
    <ul className="divide-y divide-line border-t border-line">
      {users.data.map((user) => {
        const self = user.id === currentUserId;
        const locked = self || user.role === 'owner';
        const handle = user.username ? `@${user.username}` : null;
        const primary = handle ?? user.display_name ?? user.email ?? 'Unnamed account';
        const secondary = [handle ? user.display_name : null, primary === user.email ? null : user.email].filter(Boolean);
        const status = STATUS_CHIP[user.status] ?? STATUS_CHIP.active;
        return (
          <li key={user.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3.5">
            <div className="min-w-0 flex-1 basis-[220px]">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className={cx('min-w-0 break-all text-[13.5px] font-semibold text-ink', handle && 'num')}>{primary}</span>
                {self ? <span className="chip">you</span> : null}
                <span className={cx('chip', user.role === 'owner' && 'chip-accent')}>{user.role}</span>
                <span className={cx('chip', status.cls)}>{status.label}</span>
              </p>
              <p className="mt-1 break-all text-[11.5px] text-ink-3">
                {secondary.map((line) => (
                  <span key={line}>{line} · </span>
                ))}
                {user.last_login_at ? `last sign-in ${fmtRelative(user.last_login_at)}` : 'never signed in'}
              </p>
            </div>
            {user.status === 'pending_deletion' ? null : user.status === 'disabled' ? (
              <button type="button" className="btn btn-sm tactile" disabled={locked || changing !== null} onClick={() => void setStatus(user, 'active')}>
                {changing === user.id ? <Loader2 size={13} className="animate-spin" /> : null} Re-enable
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                disabled={locked || changing !== null}
                title={self ? 'You cannot disable your own account' : user.role === 'owner' ? 'The owner cannot be disabled' : undefined}
                onClick={() => void setStatus(user, 'disabled')}
              >
                {changing === user.id ? <Loader2 size={13} className="animate-spin" /> : null} Disable
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

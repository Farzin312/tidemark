'use client';

import { ArrowRight, Check, ChevronDown, Clock, Info, Loader2, ShieldAlert, ShieldCheck, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import type { ActivityItemDto, InboxItemDto } from '@cadence/contracts';
import { api, notifyDataChanged } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { fmtRelative, fmtTime, titleCase } from '../../lib/client/format';
import { ChangeTable } from '../coach/Cards';
import { IconManualHand, IconMcpPlug, IconSpark, IconSystemGear, type CadenceIcon, type IconTone } from '../ui/CadenceIcons';
import { TideMascot } from '../mascot/TideMascot';
import { useSharedSettings } from '../../lib/client/units';
import { cx } from '../ui/kit';
import { useToast } from '../ui/Toast';

type Channel = ActivityItemDto['source_channel'];

export type ReceiptScope = 'athlete' | 'system' | 'all';

const ATHLETE_DOMAINS = new Set(['meal_entry', 'food', 'food_alias', 'recipe', 'diary_day', 'hydration', 'biometrics', 'workout_session', 'workout_template', 'exercise', 'exercise_variant', 'exercise_set', 'exercise_history', 'cardio_activity', 'body_measurement', 'goal']);

export function matchesScope(item: Pick<ActivityItemDto, 'kind' | 'action' | 'entity_type'>, scope: ReceiptScope) {
  if (scope === 'all') return true;
  // Historic receipts can use a short action such as cardio.logged with the canonical cardio_activity entity.
  const athlete = item.kind !== 'security_event' && (ATHLETE_DOMAINS.has(item.entity_type ?? '') || ATHLETE_DOMAINS.has(item.action.split('.', 1)[0] ?? ''));
  return scope === 'athlete' ? athlete : !athlete;
}

export function ReceiptScopeFilter({ scope, onChange }: { scope: ReceiptScope; onChange: (scope: ReceiptScope) => void }) {
  return (
    <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Receipt scope">
      {([['athlete', 'Training & fuel'], ['system', 'Security & system'], ['all', 'All']] as const).map(([value, label]) => (
        <button key={value} type="button" className="pill" data-tone="quiet" data-on={scope === value} aria-pressed={scope === value} onClick={() => onChange(value)}>{label}</button>
      ))}
    </div>
  );
}

/**
 * Who wrote a receipt. Each channel has its own bespoke glyph and Cobalt & Tangerine Pop tint (never a coloured
 * dot): Tangerine hand for manual, Electric Cobalt spark for the AI Coach, Ocean Sky plug for a connected MCP app,
 * Berry Violet gear for the system. (`tone: 'ink'` follows the chip's own ink colour.)
 */
export const CHANNEL_META: Record<Channel, { label: string; tip: string; icon: CadenceIcon; tone: IconTone; cls: string; bar: string }> = {
  manual: { label: 'Manual', tip: 'Logged directly in the app', icon: IconManualHand, tone: 'coral', cls: 'chip-coral', bar: 'var(--coral)' },
  agent: { label: 'AI Coach', tip: 'Written by Coach', icon: IconSpark, tone: 'accent', cls: 'chip-accent', bar: 'var(--accent)' },
  mcp: { label: 'MCP', tip: 'Written by a connected app', icon: IconMcpPlug, tone: 'cobalt', cls: 'chip-cobalt', bar: 'var(--cobalt)' },
  system: { label: 'System', tip: 'Scheduled or automatic', icon: IconSystemGear, tone: 'ink', cls: 'chip-violet', bar: 'var(--violet)' },
};

/** Who did it. MCP client names are self-asserted, so they are always labelled as such. */
export function ChannelBadge({ channel, client }: { channel: Channel; client?: string | null }) {
  const c = CHANNEL_META[channel];
  return (
    <span className={cx('chip', c.cls)} data-tip={channel === 'mcp' && client ? `Connected app "${client}" (self-reported)` : `Written via ${c.label}`}>
      <c.icon size={13} tone={c.tone} />
      {c.label}
      {channel === 'mcp' && client ? <span className="max-w-[9ch] truncate font-medium">· {client}</span> : null}
    </span>
  );
}

function receiptTitle(item: ActivityItemDto) {
  const clean = (item.title.trim() || item.action).replace(/\s*\(\s*\)$/, '').trim();
  const words = clean.replace(/[._]/g, ' ');
  switch (words.toLowerCase()) {
    case 'hydration log': return 'Hydration logged';
    case 'meal created': return 'Meal logged';
    case 'workout session start': return 'Workout session started';
    case 'workout session finish': return 'Workout session finished';
    case 'workout session abandon': return 'Workout session abandoned';
    case 'workout session reopen': return 'Workout session reopened';
    default: return clean === clean.toLowerCase() ? words.charAt(0).toUpperCase() + words.slice(1) : clean;
  }
}

/** One audit receipt: expandable metadata and quick Undo while available. */
export function ReceiptRow({ item, now, dense = false }: { item: ActivityItemDto; now: number; dense?: boolean }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<'idle' | 'busy' | 'undone'>('idle');
  const expired = item.undo?.expires_at ? new Date(item.undo.expires_at).getTime() < now : false;
  const canUndo = item.undo !== null && !expired && state !== 'undone' && item.outcome === 'success';

  const undo = async () => {
    if (!item.undo) return;
    setState('busy');
    try {
      await api.undo(item.undo);
      setState('undone');
      notifyDataChanged();
      toast.push({ title: 'Undone', detail: receiptTitle(item), tone: 'ok' });
    } catch (error) {
      setState('idle');
      toast.fail("Couldn't undo that", error);
    }
  };

  return (
    <li className={cx('hair', dense ? 'py-2.5' : 'py-3.5')}>
      <div className="flex items-start gap-2.5 sm:gap-3">
        <span className="num mt-0.5 w-[38px] shrink-0 text-[12px] text-ink-3 sm:w-[42px]" title={new Date(item.occurred_at).toLocaleString()}>
          {fmtTime(item.occurred_at)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className={cx('min-w-0 break-words text-[14px] font-semibold text-ink', state === 'undone' && 'line-through decoration-ink-3')}>{receiptTitle(item)}</p>
            <ChannelBadge channel={item.source_channel} client={item.mcp_client_name} />
            {item.outcome !== 'success' ? (
              <span className="chip chip-err">
                <ShieldAlert size={11} aria-hidden /> {item.outcome}
              </span>
            ) : null}
            {state === 'undone' ? <span className="chip chip-dashed">undone</span> : null}
          </div>
          {item.detail ? <p className="mt-0.5 break-words text-[12.5px] leading-snug text-ink-2">{item.detail}</p> : null}
          {canUndo ? (
            <div className="mt-2 sm:hidden">
              <button type="button" className="btn btn-sm min-h-11 sm:min-h-9" onClick={() => void undo()} disabled={state === 'busy'}>
                {state === 'busy' ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={13} />} Undo
              </button>
            </div>
          ) : null}
          {open ? (
            <dl className="animate-enter mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 overflow-hidden border-l-2 border-accent/60 py-1 pl-3 text-[12px] sm:gap-x-4">
              <Meta k="Action" v={item.action} />
              <Meta k="Actor" v={titleCase(item.actor_type)} />
              <Meta k="When" v={`${new Date(item.occurred_at).toLocaleString()} · ${fmtRelative(item.occurred_at, now)}`} />
              {item.entity_type ? <Meta k="Entity" v={`${item.entity_type}${item.entity_id ? ` · ${item.entity_id.slice(0, 8)}…` : ''}`} /> : null}
              <Meta k="Outcome" v={item.outcome} />
              <Meta k="Undo" v={item.undo ? (expired ? 'window closed' : `via ${item.undo.tool}${item.undo.expires_at ? ` until ${fmtTime(item.undo.expires_at)}` : ''}`) : 'not reversible'} />
              <Meta k="Receipt" v={item.id} />
            </dl>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canUndo ? (
            <button type="button" className="btn btn-sm hidden min-h-11 sm:min-h-9 sm:inline-flex" onClick={() => void undo()} disabled={state === 'busy'}>
              {state === 'busy' ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={13} />} Undo
            </button>
          ) : null}
          <button type="button" className="btn btn-quiet btn-icon btn-sm min-h-11 sm:min-h-9 !w-9" aria-expanded={open} aria-label={open ? 'Hide receipt details' : 'Show receipt details'} onClick={() => setOpen((v) => !v)}>
            <ChevronDown size={15} className={cx('transition-transform duration-150', open && 'rotate-180')} />
          </button>
        </div>
      </div>
    </li>
  );
}

function Meta({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt className="shrink-0 font-semibold uppercase tracking-[0.1em] text-ink-3">{k}</dt>
      <dd className="num min-w-0 break-all text-ink-2">{v}</dd>
    </>
  );
}

const CATEGORY_LABEL: Record<InboxItemDto['category'], string> = {
  proposal_pending: 'Proposal',
  sync_conflict: 'Sync conflict',
  undo_available: 'Undo available',
  system: 'System',
  missed_log_question: 'Question',
  daily_digest: 'Daily digest',
  weekly_digest: 'Weekly digest',
  workout_reminder: 'Reminder',
  goal_progress: 'Goal',
  suggestion: 'Suggestion',
};

type InboxAction = 'accept' | 'reject' | 'snooze' | 'dismiss';

const DONE_LABEL: Record<InboxAction, string> = { accept: 'approved', reject: 'declined', snooze: 'snoozed', dismiss: 'dismissed' };

/** A proposal the server can apply or reject from the Inbox (a goal proposal or a Tier-3 tool call). */
function isDecision(item: InboxItemDto): boolean {
  const type = (item.action as { type?: unknown } | null)?.type;
  return item.category === 'proposal_pending' && (type === 'review_goal_proposal' || type === 'confirm_tool' || type === 'confirm_proposal');
}

/** `2450 → 2350 kcal` pairs quoted in a proposal's body, for a before/after when no structured diff is loaded. */
export function arrowPairs(text: string | null): { before: string; after: string }[] {
  if (!text) return [];
  const pairs: { before: string; after: string }[] = [];
  for (const m of text.matchAll(/(-?[\d.,]+)\s*(?:→|->)\s*(-?[\d.,]+)\s*([a-zA-Z%/]+)?/g)) {
    const unit = m[3] ? ` ${m[3]}` : '';
    pairs.push({ before: `${m[1]}${unit}`, after: `${m[2]}${unit}` });
  }
  return pairs;
}

/**
 * An Inbox item. Proposals show a crystal-clear before → after (the goal comparison when the page loaded it,
 * else the pairs quoted in the body), the explain-why note, and tactile Approve / Decline. Everything else keeps
 * Accept / Snooze / Dismiss. `card` renders the roomier Activity Inbox row: still a frameless hairline row (no
 * box), with larger type and a soft explain-why well.
 */
export function InboxRow({
  item,
  onActed,
  compact = false,
  highlighted = false,
  card = false,
  diff = null,
}: {
  item: InboxItemDto;
  onActed?: (id: string, action: InboxAction) => void;
  compact?: boolean;
  /** Deep-linked target (`/activity?item=…`): an accent rule on the left. */
  highlighted?: boolean;
  card?: boolean;
  /** Structured comparison (`{ field: { current, proposed } }`) for a goal proposal. */
  diff?: Record<string, unknown> | null;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<InboxAction | null>(null);
  const [gone, setGone] = useState<InboxAction | null>(null);
  const actionable = item.status !== 'acted' && item.status !== 'dismissed' && item.status !== 'expired';
  const decision = isDecision(item);
  const pairs = diff ? [] : arrowPairs(item.body);

  const act = async (action: InboxAction) => {
    setBusy(action);
    try {
      await api.inbox.act(item.id, action);
      playSound(action === 'accept' ? (decision ? 'goal' : 'log') : 'tap');
      setGone(action);
      onActed?.(item.id, action);
      notifyDataChanged();
      toast.push({ title: action === 'accept' ? (decision ? 'Approved' : 'Accepted') : action === 'reject' ? 'Declined' : action === 'snooze' ? 'Snoozed' : 'Dismissed', detail: item.title, tone: 'ok' });
    } catch (error) {
      playSound('error');
      toast.fail('Nothing was changed', error);
    } finally {
      setBusy(null);
    }
  };

  const frame = card
    ? cx('hair animate-enter', compact ? 'py-3.5' : 'py-4 sm:py-5', highlighted && 'border-l-2 border-accent bg-accent-soft/40 pl-3 sm:pl-4')
    : cx('hair', compact ? 'py-3' : 'py-4', highlighted && 'border-l-2 border-accent pl-3');

  if (gone) {
    return (
      <li data-inbox-id={item.id} className={cx(frame, 'flex items-center gap-2 text-[12.5px] text-ink-3')}>
        {gone === 'accept' ? <ShieldCheck size={15} className="shrink-0 text-ok" aria-hidden /> : <Check size={14} className="shrink-0 text-ink-3" aria-hidden />}
        <span className="truncate">{item.title}</span> — {gone === 'accept' && !decision ? 'accepted' : DONE_LABEL[gone]}
      </li>
    );
  }

  const btn = cx('btn btn-sm min-h-11 sm:min-h-9', card && 'sm:min-h-10');
  return (
    <li data-inbox-id={item.id} aria-current={highlighted ? 'true' : undefined} className={frame}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx('chip', item.category === 'proposal_pending' ? 'chip-accent' : item.category === 'sync_conflict' ? 'chip-attn' : '')}>
          {decision ? <ShieldAlert size={11} aria-hidden /> : null}
          {CATEGORY_LABEL[item.category]}
        </span>
        <p className={cx('min-w-0 flex-1 break-words font-semibold text-ink', card ? 'text-[15px] tracking-[-0.01em]' : 'text-[14px]')}>{item.title}</p>
        <span className="num text-[12px] text-ink-3">{fmtRelative(item.created_at)}</span>
      </div>
      {item.body ? <p className="mt-1 break-words text-[13px] leading-snug text-ink-2">{item.body}</p> : null}

      {decision && diff ? <ChangeTable data={diff} /> : null}
      {decision && pairs.length > 0 ? (
        <ul className="mt-3 grid gap-1.5" aria-label="Proposed change">
          {pairs.map((p, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface px-3 py-2 text-[13px]">
              <span className="eyebrow !text-ink-3">Before</span>
              <span className="num text-ink-3 line-through decoration-line-strong">{p.before}</span>
              <ArrowRight size={14} className="shrink-0 text-ink-3" aria-label="becomes" />
              <span className="eyebrow !text-accent-ink">After</span>
              <span className="num font-semibold text-ink">{p.after}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {item.explain_why ? (
        <p className={cx('mt-2.5 flex items-start gap-2 break-words text-[12px] leading-snug text-ink-3', card ? 'rounded-lg bg-surface px-3 py-2' : 'border-l-2 border-line pl-2.5')}>
          {card ? <Info size={13} className="mt-px shrink-0 text-ink-3" aria-hidden /> : null}
          <span className="min-w-0">{item.explain_why}</span>
        </p>
      ) : null}
      {actionable ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          <button type="button" className={cx(btn, 'btn-primary')} disabled={busy !== null} onClick={() => void act('accept')}>
            {busy === 'accept' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {decision ? 'Approve' : 'Accept'}
          </button>
          {decision ? (
            <button type="button" className={btn} disabled={busy !== null} onClick={() => void act('reject')}>
              {busy === 'reject' ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />} Decline
            </button>
          ) : null}
          <button type="button" className={cx(btn, decision && 'btn-quiet')} disabled={busy !== null} onClick={() => void act('snooze')}>
            {busy === 'snooze' ? <Loader2 size={13} className="animate-spin" /> : <Clock size={13} />} Snooze
          </button>
          {decision ? null : (
            <button type="button" className={cx(btn, 'btn-quiet')} disabled={busy !== null} onClick={() => void act('dismiss')}>
              {busy === 'dismiss' ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />} Dismiss
            </button>
          )}
        </div>
      ) : (
        <p className="mt-2 text-[12px] text-ink-3">{titleCase(item.status)}</p>
      )}
    </li>
  );
}

/** Tide (the studio Fox/Shiba) for an empty Activity view; nothing when the companion is switched off. */
export function ActivityEmptyArt() {
  const settings = useSharedSettings();
  if (settings?.data?.preferences['ui.mascot_enabled'] === false) return null;
  return <TideMascot stage="steady" mood="encouraging" size={84} ariaLabel="Tide, your training companion, waiting for your next log" />;
}

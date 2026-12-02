'use client';

import { Bot, Check, ChevronDown, Clock, Hand, Loader2, Plug, Server, ShieldAlert, Undo2, X } from 'lucide-react';
import { useState } from 'react';
import type { ActivityItemDto, InboxItemDto } from '@cadence/contracts';
import { api, notifyDataChanged } from '../../lib/client/api';
import { fmtRelative, fmtTime, titleCase } from '../../lib/client/format';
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

const CHANNEL: Record<Channel, { label: string; icon: typeof Hand; cls: string }> = {
  manual: { label: 'Manual', icon: Hand, cls: '' },
  agent: { label: 'AI Coach', icon: Bot, cls: 'chip-accent' },
  mcp: { label: 'MCP', icon: Plug, cls: 'chip-gold' },
  system: { label: 'System', icon: Server, cls: 'chip-dashed' },
};

/** Who did it. MCP client names are self-asserted, so they are always labelled as such. */
export function ChannelBadge({ channel, client }: { channel: Channel; client?: string | null }) {
  const c = CHANNEL[channel];
  return (
    <span className={cx('chip', c.cls)} data-tip={channel === 'mcp' && client ? `Connected app "${client}" (self-reported)` : `Written via ${c.label}`}>
      <c.icon size={11} aria-hidden />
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
        <span className="num mt-0.5 w-[38px] shrink-0 text-[11.5px] text-ink-3 sm:w-[42px]" title={new Date(item.occurred_at).toLocaleString()}>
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
            <dl className="animate-enter mt-2.5 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 overflow-hidden rounded-xl bg-surface px-3 py-2.5 text-[11.5px] sm:gap-x-4">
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

/** Inbox item with quiet rationale metadata and Accept / Snooze / Dismiss actions. */
export function InboxRow({
  item,
  onActed,
  compact = false,
  highlighted = false,
}: {
  item: InboxItemDto;
  onActed?: (id: string, action: 'accept' | 'snooze' | 'dismiss') => void;
  compact?: boolean;
  /** Deep-linked target (`/activity?item=…`): a quiet accent rule on the left. */
  highlighted?: boolean;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [gone, setGone] = useState<string | null>(null);
  const actionable = item.status !== 'acted' && item.status !== 'dismissed' && item.status !== 'expired';

  const act = async (action: 'accept' | 'snooze' | 'dismiss') => {
    setBusy(action);
    try {
      await api.inbox.act(item.id, action);
      setGone(action);
      onActed?.(item.id, action);
      notifyDataChanged();
      toast.push({ title: action === 'accept' ? 'Accepted' : action === 'snooze' ? 'Snoozed' : 'Dismissed', detail: item.title, tone: 'ok' });
    } catch (error) {
      toast.fail('Nothing was changed', error);
    } finally {
      setBusy(null);
    }
  };

  if (gone) {
    return (
      <li data-inbox-id={item.id} className={cx('hair flex items-center gap-2 py-3 text-[12.5px] text-ink-3', highlighted && 'border-l-2 border-accent pl-3')}>
        <Check size={14} className="shrink-0 text-ok" aria-hidden /> <span className="truncate">{item.title}</span> — {gone === 'accept' ? 'accepted' : gone === 'snooze' ? 'snoozed' : 'dismissed'}
      </li>
    );
  }

  return (
    <li data-inbox-id={item.id} aria-current={highlighted ? 'true' : undefined} className={cx('hair', compact ? 'py-3' : 'py-4', highlighted && 'border-l-2 border-accent pl-3')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={cx('chip', item.category === 'proposal_pending' ? 'chip-accent' : item.category === 'sync_conflict' ? 'chip-attn' : '')}>{CATEGORY_LABEL[item.category]}</span>
        <p className="min-w-0 flex-1 break-words text-[14px] font-semibold text-ink">{item.title}</p>
        <span className="num text-[11px] text-ink-3">{fmtRelative(item.created_at)}</span>
      </div>
      {item.body ? <p className="mt-1 break-words text-[13px] leading-snug text-ink-2">{item.body}</p> : null}
      {item.explain_why ? (
        <p className="mt-1.5 break-words border-l-2 border-line pl-2.5 text-[12px] leading-snug text-ink-3">{item.explain_why}</p>
      ) : null}
      {actionable ? (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          <button type="button" className="btn btn-primary btn-sm min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => void act('accept')}>
            {busy === 'accept' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Accept
          </button>
          <button type="button" className="btn btn-sm min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => void act('snooze')}>
            {busy === 'snooze' ? <Loader2 size={13} className="animate-spin" /> : <Clock size={13} />} Snooze
          </button>
          <button type="button" className="btn btn-quiet btn-sm min-h-11 sm:min-h-9" disabled={busy !== null} onClick={() => void act('dismiss')}>
            {busy === 'dismiss' ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />} Dismiss
          </button>
        </div>
      ) : (
        <p className="mt-2 text-[11.5px] text-ink-3">{titleCase(item.status)}</p>
      )}
    </li>
  );
}

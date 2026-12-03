'use client';

import { ArrowRight, Check, ChevronDown, ChevronRight, CircleAlert, Cpu, Loader2, ShieldAlert, Undo2, X } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { distanceMeters, type OfflineCommand } from '@cadence/domain';
import type { CommandResultDto, PrepState } from '@cadence/contracts';
import { api, ApiError, DATA_EVENT, notifyDataChanged, runUndo, type CommandResponse, type FoodMatchQuality, type FoodSearchResponseDto, type FoodSearchResult, type StagedItemDto, type UndoAction } from '../../lib/client/api';
import { humanizeError, humanizeWarning } from '../../lib/client/humanize';
import { formatFoodDisplayName } from '../../lib/client/foods';
import { fmt, localDate, titleCase } from '../../lib/client/format';
import { energyValue, formatDistance, formatEnergy, formatFluid, formatLength, formatWeight, weightDeltaUnit, weightDeltaValue, useUnits, type Units } from '../../lib/client/units';
import { useNow } from '../../lib/client/hooks';
import { playSound } from '../../lib/client/sound';
import { gramsFor, macrosFor, type MacroLine, type StagedRow } from '../../lib/client/staging';
import { Delta, Num } from '../ui/Num';
import { IconSpark } from '../ui/CadenceIcons';
import { cx, Skeleton } from '../ui/kit';
import { PrepToggle, StagingList } from '../nutrition/StagingList';
import { useCoach, type EngineInfo } from './CoachProvider';
import { Markdown } from './Markdown';

// ─────────────────────────────────────────────────────────────── Engine badge

function costLabel(result: CommandResultDto): string {
  const cost = result.cost ?? null;
  if (result.mode !== 'agent' || cost?.basis === 'local_zero') return '$0';
  // A cost the provider did not price is "unknown", never $0.
  return cost?.basis === 'priced' && cost.usd_micros !== null ? `$${(cost.usd_micros / 1_000_000).toFixed(6)}` : 'cost unknown';
}

function engineLabel(engine: EngineInfo, result?: CommandResultDto | null): string {
  const local = result ? result.mode !== 'agent' : !engine.hasModel;
  return local ? 'Local' : (engine.model?.model_id ?? 'Model');
}

const CHANNEL_LABEL: Record<CommandResultDto['mode'], string> = { agent: 'AI Coach', offline_grammar: 'Local grammar', manual_form: 'Manual form' };

/** One quiet status pill: `Local` (no model, no cost) or the connected model's id. */
export function EngineBadge({ engine, result }: { engine: EngineInfo; result?: CommandResultDto | null }) {
  const local = result ? result.mode !== 'agent' : !engine.hasModel;
  if (engine.loading && !result) return null;
  const tip = local
    ? 'Processes on your Tidemark instance at no model cost'
    : engine.model
      ? `${engine.model.provider_label} · ${engine.model.data_egress === 'local_network' ? 'stays on your network' : 'remote provider'}`
      : 'Your connected model';
  return (
    <span className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-line/80 px-2 text-[12px] font-medium text-ink-3" data-tip={tip} data-tip-align="left">
      {local ? <IconSpark size={12} tone="accent" className="shrink-0" /> : <Cpu size={11} className="shrink-0 text-accent-ink" aria-hidden />}
      <span className={cx('truncate', !local && 'num text-ink-2')}>{engineLabel(engine, result)}</span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────── shared bits

export function UndoButton({ undo, onDone, label = 'Undo' }: { undo: NonNullable<UndoAction>; onDone?: () => void; label?: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
  if (state === 'done') return <span className="shrink-0 text-[12px] font-medium text-ink-3">Reverted</span>;
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      {state !== 'idle' && state !== 'busy' ? <span className="text-[12px] text-err">{state}</span> : null}
      <button
        type="button"
        className="btn btn-quiet btn-sm !min-h-8 !px-2.5 text-ink-2"
        disabled={state === 'busy'}
        onClick={() => {
          setState('busy');
          runUndo(undo)
            .then(() => {
              setState('done');
              onDone?.();
              notifyDataChanged();
            })
            .catch((error: unknown) => setState(humanizeError(error)));
        }}
      >
        {state === 'busy' ? <Loader2 size={13} className="animate-spin" /> : <Undo2 size={13} />} {label}
      </button>
    </span>
  );
}

const STATUS_TONE: Record<string, string> = {
  executed: 'chip-ok',
  committed: 'chip-ok',
  proposal_created: 'chip-accent',
  previewed: '',
  awaiting_confirmation: 'chip-attn',
  rejected: 'chip-err',
  failed: 'chip-err',
  expired: 'chip-attn',
  undone: '',
};

/** A tonal strip with a left accent rule: confirmations and clarifications. Never a boxed card. */
function AccentStrip({ children, tone = 'attn' }: { children: React.ReactNode; tone?: 'attn' | 'err' | 'line' }) {
  return (
    <div
      className={cx(
        'animate-enter rounded-r-xl border-l-2 bg-surface/55 px-4 py-3',
        tone === 'attn' ? 'border-attn' : tone === 'err' ? 'border-err' : 'border-line-strong',
      )}
    >
      {children}
    </div>
  );
}

/** The whisper-quiet `Details` disclosure under a turn: engine, cost, tokens and every tool invocation. */
function TurnDetails({ result, engine }: { result: CommandResultDto; engine: EngineInfo }) {
  const cost = result.cost ?? null;
  const tokens = cost && (cost.input_tokens !== null || cost.output_tokens !== null) ? (cost.input_tokens ?? 0) + (cost.output_tokens ?? 0) : null;
  return (
    <details className="group mt-1.5 text-[12px] text-ink-3">
      <summary className="inline-flex min-h-7 cursor-pointer list-none items-center gap-1 rounded-md transition-colors hover:text-ink-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight size={11} className="transition-transform duration-150 group-open:rotate-90" aria-hidden />
        Details
      </summary>
      <dl className="mt-1 space-y-1 border-l border-line pl-3 text-ink-3">
        <div className="flex gap-2">
          <dt className="shrink-0">Engine</dt>
          <dd className="num text-ink-2">{engineLabel(engine, result)}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="shrink-0">Channel</dt>
          <dd className="text-ink-2">{CHANNEL_LABEL[result.mode] ?? titleCase(String(result.mode))}</dd>
        </div>
        <div className="flex gap-2">
          <dt className="shrink-0">Cost</dt>
          <dd className="num text-ink-2">{costLabel(result)}</dd>
        </div>
        {tokens !== null ? (
          <div className="flex gap-2">
            <dt className="shrink-0">Tokens</dt>
            <dd className="num text-ink-2">
              {fmt(tokens)} ({cost?.input_tokens ?? '—'} in · {cost?.output_tokens ?? '—'} out)
            </dd>
          </div>
        ) : null}
        {result.tool_calls.map((call, i) => (
          <div key={call.tool_invocation_id ?? i} className="num flex flex-wrap gap-x-2 break-all">
            <dt className="text-ink-2">{call.tool_name}</dt>
            <dd>
              T{call.risk_tier} {RISK_TIER[call.risk_tier] ?? ''} · {call.status.replace(/_/g, ' ')}
              {call.error_code ? ` · ${call.error_code}` : ''}
            </dd>
          </div>
        ))}
        {result.warnings.map((w, i) => (
          <div key={`w${i}`} className="num">
            {w.code}
          </div>
        ))}
      </dl>
    </details>
  );
}

// ─────────────────────────────────────────────────────────────── Assistant reply (Action Receipt)

const RISK_TIER = ['read-only', 'low-risk', 'confirmed', 'owner approval'];

const isOk = (status: string) => status === 'executed' || status === 'committed';

/**
 * An assistant turn puts the response on the canvas and adds a slim action strip with 1-tap Undo for writes.
 */
export function ReceiptCard({ result, engine, onMealCommitted }: { result: CommandResponse; engine: EngineInfo; onMealCommitted?: OnMealCommitted }) {
  const failed = result.status === 'failed' || result.status === 'timed_out' || result.status === 'cancelled';
  // Reads are part of the answer; the strip lists what changed (or what did not go through).
  const actions = result.tool_calls.filter((c) => (c.risk_tier > 0 || !isOk(c.status)) && !(c.status === 'proposal_created' && result.proposals.length));
  const saved = actions.filter((c) => isOk(c.status));
  const trouble = actions.some((c) => !isOk(c.status) && c.status !== 'proposal_created' && c.status !== 'undone');
  const expandable = actions.length > 1 || trouble || failed;
  const [open, setOpen] = useState(failed || trouble);
  const message = failed && result.message.trim() ? humanizeError(new Error(result.message)) : result.message.trim();
  const undoRef = result.undo ?? (result.undo_all?.length === 1 ? result.undo_all[0]! : null);
  const showStrip = actions.length > 0 || undoRef !== null;

  const stripTitle = failed
    ? saved.length > 0
      ? `${saved.length} of ${actions.length} steps saved`
      : 'Nothing changed'
    : actions.length === 1
      ? (actions[0]?.summary ? (actions[0].status === 'failed' ? humanizeError(new Error(actions[0].summary)) : actions[0].summary) : 'Saved')
      : saved.length === actions.length
        ? `${saved.length} changes saved`
        : `${saved.length} of ${actions.length} saved`;

  return (
    <div className="animate-enter min-w-0">
      {message ? (
        <Markdown text={message} className={cx(failed && 'text-ink-2')} />
      ) : !showStrip && !result.proposals.length ? (
        <p className="text-[14.5px] text-ink">{failed ? 'That did not go through.' : 'Done.'}</p>
      ) : null}

      {showStrip ? (
        <div className={cx('mt-3 rounded-xl border bg-surface/40', failed ? 'border-err/35' : 'border-line/80')}>
          <div className="flex items-center justify-between gap-2 py-1.5 pl-3 pr-1.5">
            <button
              type="button"
              className={cx('flex min-h-8 min-w-0 flex-1 items-center gap-2 text-left', !expandable && 'pointer-events-none')}
              onClick={() => setOpen((v) => !v)}
              aria-expanded={expandable ? open : undefined}
              tabIndex={expandable ? 0 : -1}
            >
              <span className={cx('grid h-4 w-4 shrink-0 place-items-center rounded-[5px]', failed ? 'bg-err text-bg' : trouble ? 'bg-attn text-bg' : 'bg-ok text-bg')} aria-hidden>
                {failed ? <X size={10} strokeWidth={3} /> : trouble ? <CircleAlert size={10} strokeWidth={3} /> : <Check size={10} strokeWidth={3} />}
              </span>
              <span className="min-w-0 break-words py-1 text-[13px] font-medium leading-snug text-ink">{stripTitle}</span>
              {expandable ? <ChevronDown size={13} className={cx('shrink-0 text-ink-3 transition-transform duration-150', open && 'rotate-180')} aria-hidden /> : null}
            </button>
            {undoRef ? <UndoButton undo={undoRef} /> : null}
          </div>
          {expandable && open && actions.length > 0 ? (
            <ul className="divide-y divide-line/70 border-t border-line/70 px-3">
              {actions.map((call, i) => (
                <li key={call.tool_invocation_id ?? i} className="flex items-start justify-between gap-2.5 py-1.5">
                  <p className="min-w-0 text-[12.5px] leading-snug text-ink-2">{call.status === 'failed' ? humanizeError(new Error(call.summary)) : call.summary}</p>
                  {isOk(call.status) ? null : <span className={cx('chip shrink-0', STATUS_TONE[call.status])}>{call.status.replace(/_/g, ' ')}</span>}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}

      {result.warnings.length > 0 ? (
        <ul className="mt-2.5 space-y-1">
          {result.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5 text-[12px] leading-snug text-attn">
              <CircleAlert size={13} className="mt-px shrink-0" aria-hidden />
              <span>{humanizeWarning(w)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {result.proposals.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} runId={result.run_id} />)}

      {result.contains_untrusted_content ? (
        <p className="mt-2.5">
          <span className="chip chip-attn" data-tip="External quotations are displayed as plain text." data-tip-align="left">
            <ShieldAlert size={11} aria-hidden /> External text
          </span>
        </p>
      ) : null}

      {result.staged_items?.length ? <MealChoices items={result.staged_items} date={localDate()} onCommitted={onMealCommitted} /> : null}
      <ExerciseChoices data={result} />
      <ExerciseChoices data={result.parsed_intent} />
      {result.coach_cards?.map((card, i) => <ExerciseChoices key={i} data={card.data} />)}
      <TurnDetails result={result} engine={engine} />
    </div>
  );
}

const QUALITY: Record<FoodMatchQuality, string> = {
  exact: 'Exact match', strong: 'Strong match', generic_fallback: 'Generic substitute',
  ambiguous: 'Ambiguous match', unresolved: 'No catalogue match',
};

function MatchNote({ quality, missing, reason }: { quality?: FoodMatchQuality; missing?: boolean; reason?: string }) {
  if (!quality && !missing && !reason) return null;
  return <span className={cx('text-xs', missing || quality === 'generic_fallback' || quality === 'ambiguous' || quality === 'unresolved' ? 'text-attn' : 'text-ink-3')}>
    {[quality && QUALITY[quality], missing && 'Requested brand or product missing', reason].filter(Boolean).join(' · ')}
  </span>;
}

export type OnMealCommitted = NonNullable<React.ComponentProps<typeof StagingList>['onCommitted']>;

/** Match once for the initial editable preview. Only exact or strong hits may start selected. */
export function CoachMealPreview({ initialRows, date, onCommitted, onUndo }: {
  initialRows: StagedRow[];
} & Pick<React.ComponentProps<typeof StagingList>, 'date' | 'onCommitted' | 'onUndo'>) {
  const [source] = useState(initialRows);
  const [review, setReview] = useState<{ row: StagedRow; quality?: FoodMatchQuality; missing?: boolean; reason?: string }[] | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const match = async (row: StagedRow) => {
      try {
        const search = await api.foods.searchDetailed({ query: row.name, limit: 8, ...(row.prep ? { preparation_state: row.prep } : {}) }, controller.signal);
        const first = search.results[0];
        const meta = search.matches?.find((m) => m.food_id === first?.food_id);
        const quality = meta?.match_quality ?? search.match_quality;
        const missing = meta?.missing_brand_or_product;
        const strong = !missing && (quality === 'exact' || quality === 'strong');
        const foodId = row.food_id ?? (strong ? first?.food_id : null);
        const selected = search.results.find((hit) => hit.food_id === foodId);
        const missingSelection = Boolean(row.food_id && !selected);
        return {
          row: { ...row, candidates: search.results, food_id: selected?.food_id ?? null, checked: row.checked && !missingSelection,
            match_error: missingSelection ? 'Your chosen food is no longer available. Search again to include this item.' : null },
          quality, missing, reason: meta?.substitute_reason,
        };
      } catch (cause) {
        return { row: { ...row, candidates: [], food_id: null, checked: false, match_error: humanizeError(cause) } };
      }
    };
    void Promise.all(source.map(match)).then((matched) => {
      if (!controller.signal.aborted) setReview(matched);
    });
    return () => controller.abort();
  }, [source]);
  if (!review) return <Skeleton className="h-16 w-full" />;
  return <>
    {!done && <ul className="mb-2 space-y-1">{review.map(({ row, quality, missing, reason }) =>
      quality || missing || reason ? <li key={row.id} className="text-xs text-ink-2">{row.name}{' · '}<MatchNote quality={quality} missing={missing} reason={reason} /></li> : null)}</ul>}
    <StagingList initialRows={review.map((m) => m.row)} date={date} autoMatch={false} compact onUndo={onUndo} onCommitted={(summary) => {
      setDone(true);
      onCommitted?.(summary);
    }} />
  </>;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function records(value: unknown) {
  return Array.isArray(value) ? value.map(record) : [];
}

/** Accept the program preview diff, committed summary and validation-error payloads. */
export function ExerciseChoices({ data }: { data: unknown }) {
  const { compose } = useCoach();
  const payload = record(data);
  const after = record(record(payload.diff).after);
  const unresolved = records(payload.unresolved_exercises);
  for (const day of records(after.days)) {
    for (const exercise of records(day.planned_exercises)) {
      if (exercise.resolution_status === 'unresolved') unresolved.push({ ...exercise, day_name: day.name, ...record(exercise.resolution_issue) });
    }
  }
  const errorName = payload.exercise_name ?? payload.exercise;
  if (typeof errorName === 'string' && Array.isArray(payload.candidates)) unresolved.push({ ...payload, exercise_name: errorName });
  if (unresolved.length === 0) return null;
  return <ul className="my-2 divide-y divide-line border-y border-line">
    {unresolved.map((item, index) => {
      const name = typeof item.exercise_name === 'string' ? item.exercise_name : 'Exercise';
      const day = typeof item.day_name === 'string' ? item.day_name : '';
      const variant = typeof item.variant_name === 'string' ? item.variant_name : '';
      const requested = [name, variant].filter(Boolean).join(' · ');
      const choices = records(item.candidates).filter((c) => typeof c.exercise_name === 'string');
      return <li key={index} className="py-2 text-[13px]">
        <p className="font-medium text-ink">{[day, requested].filter(Boolean).join(' · ')}</p>
        <p className="text-xs text-attn">{typeof item.reason === 'string' ? titleCase(item.reason) : 'Unresolved exercise'}</p>
        {choices.length > 0 ? <div className="mt-1.5 flex flex-wrap gap-1.5">
          {choices.map((c, i) => {
            const label = [c.exercise_name, c.variant_name].filter((v) => typeof v === 'string').join(' · ');
            return <button type="button" className="pill" key={i} title="Draft a correction" onClick={() => compose(`Revise ${day ? day + ': ' : ''}${requested} to ${label}`, 'strength')}>{label}</button>;
          })}
        </div> : <Link href="/training" className="link-target text-accent-ink underline">Review in Training</Link>}
      </li>;
    })}
  </ul>;
}

// ─────────────────────────────────────────────────────────────── Confirmation Card (Tier 2/3)

interface ChangeRow { label: string; before: string; after: string }

const FIELD_LABELS: Record<string, string> = {
  energy_kcal: 'Energy', kcal_target: 'Energy target', protein_g: 'Protein', carbohydrate_g: 'Carbohydrate',
  fat_g: 'Fat', fiber_g: 'Fiber', grams: 'Amount', target_weight_kg: 'Goal weight',
  target_rate_kg_per_week: 'Weekly weight change', target_ml: 'Daily water target', rest_timer_default_s: 'Default rest timer', rest_timer_s: 'Rest timer',
  duration_s: 'Duration', avg_heart_rate: 'Average heart rate', is_active: 'Active', value_canonical: 'Reading',
  'mascot.gender': 'Companion', 'mascot.kit': 'Kit theme', 'mascot.accessory': 'Accessory',
  'mascot.aura': 'Aura', 'mascot.title': 'Custom title', water_ml: 'Water', electrolytes: 'Electrolytes',
};

function fieldLabel(key: string) {
  const words = key.replace(/[._]/g, ' ').replace(/\b(id|hr)\b/g, (v) => v.toUpperCase());
  return FIELD_LABELS[key] ?? (words.charAt(0).toUpperCase() + words.slice(1));
}

function changeValue(key: string, value: unknown, units: Units) {
  if (value == null || value === '') return '—';
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (key === 'mascot.title') return String(value);
  if (key.startsWith('mascot.') && typeof value === 'string') return titleCase(value);
  if (typeof value !== 'number') return String(value).replace(/_/g, ' ');
  if (/kcal/.test(key)) return formatEnergy(value, units);
  if (/kg.*(week|rate)|weekly.*kg/.test(key)) return `${fmt(weightDeltaValue(value, units)!, 2)} ${weightDeltaUnit(units)}/wk`;
  if (/(?:^|_)kg$/.test(key)) return formatWeight(value, units);
  if (/(?:^|_)ml$/.test(key)) return formatFluid(value, units);
  if (/(?:^|_)cm$/.test(key)) return formatLength(value, units);
  if (key === 'km' || key === 'mi' || key === 'm' || key === 'yd') return formatDistance(distanceMeters(value, key), units);
  if (key === 'distance_m') return formatDistance(value, units);
  const suffix = /(?:^|_)g$|^grams$/.test(key) ? ' g' : /(?:^|_)s$/.test(key) ? ' s' : /pct$/.test(key) ? '%' : /heart_rate|bpm$/.test(key) ? ' bpm' : '';
  return `${fmt(value, Number.isInteger(value) ? 0 : 2)}${suffix}`;
}

const HIDDEN_FIELD = /^(id|confirm_token|expires_at|idempotency_key|approve_url|expected_revision|coverage|unknown|confirm_args|created_at|updated_at)$|_id$/;

/** Pair the same field across snapshots. Keep contextual labels for nested program days and meal items. */
function changeRows(data: Record<string, unknown>, units: Units): ChangeRow[] {
  const rows: ChangeRow[] = [];
  function compare(key: string, before: unknown, after: unknown, label = fieldLabel(key)) {
    if (HIDDEN_FIELD.test(key) || Object.is(before, after)) return;
    if (Array.isArray(before) || Array.isArray(after)) {
      const prev = Array.isArray(before) ? before : [];
      const next = Array.isArray(after) ? after : [];
      for (let i = 0; i < Math.max(prev.length, next.length); i++) {
        const item = record(next[i] ?? prev[i]);
        compare(key, prev[i], next[i], String(item.name ?? item.exercise_name ?? `${label} ${i + 1}`));
      }
    } else if ((before && typeof before === 'object') || (after && typeof after === 'object')) {
      const prev = record(before);
      const next = record(after);
      for (const field of new Set([...Object.keys(prev), ...Object.keys(next)])) {
        // A measurement preview encodes its quantity as separate value and unit fields.
        if (field === 'value' && typeof (next.unit ?? prev.unit) === 'string') {
          const measure = next.metric ?? prev.metric;
          const from = changeValue(String(prev.unit), prev.value, units);
          const to = changeValue(String(next.unit), next.value, units);
          if (from !== to) rows.push({ label: typeof measure === 'string' ? fieldLabel(measure) : label || 'Amount', before: from, after: to });
          continue;
        }
        if (field === 'unit' && ('value' in prev || 'value' in next)) continue;
        const childLabel = label ? `${label} · ${fieldLabel(field)}` : fieldLabel(field);
        compare(field, prev[field], next[field], childLabel);
      }
    } else {
      rows.push({ label, before: changeValue(key, before, units), after: changeValue(key, after, units) });
    }
  }

  const preview = record(data.preview ?? data.payload ?? data);
  const diff = record(preview.diff);
  if ('before' in diff || 'after' in diff) {
    compare('', diff.before, diff.after);
  } else if (Array.isArray(preview.diff)) {
    for (const item of records(preview.diff)) {
      const path = typeof item.path === 'string' ? item.path : '';
      const key = FIELD_LABELS[path] ? path : path.split('.').pop() || 'change';
      const label = FIELD_LABELS[path] ?? (typeof item.label === 'string' ? item.label.split(/:| → /)[0] : fieldLabel(key));
      compare(key, item.before, item.after, label);
    }
  } else if ('before' in preview || 'after' in preview) {
    const before = record(preview.before);
    // Cardio previews contain a patch, so an omitted date or activity type stays in place.
    const patch = preview.changes ?? ('activity_type' in before ? preview.after : undefined);
    if (patch && typeof patch === 'object') {
      const changes = record(patch);
      for (const [key, value] of Object.entries(changes)) {
        if (key === 'distance' && typeof before.distance_m === 'number') {
          compare(key, { value: before.distance_m, unit: 'm' }, value);
        } else compare(key, before[key], value);
      }
      if (preview.op === 'delete') compare('', before, null);
    } else {
      const path = typeof preview.key === 'string' ? preview.key : '';
      const key = FIELD_LABELS[path] ? path : path.split('.').pop() ?? '';
      const label = FIELD_LABELS[path] ?? (typeof preview.label === 'string' ? preview.label : fieldLabel(key));
      compare(key, preview.before, preview.after, label);
    }
  } else {
    for (const [key, value] of Object.entries(preview)) {
      if (['status', 'before_totals', 'after_totals', 'action', 'op', 'delete', 'canonical_unit'].includes(key)) continue;
      const pair = record(value);
      if ('proposed' in pair || 'current' in pair) compare(key, pair.current, pair.proposed);
      else if ('before' in pair || 'after' in pair) compare(key, pair.before, pair.after);
      else if (pair.kind === 'estimate') rows.push({ label: fieldLabel(key), before: '—', after: `~${changeValue(key, pair.value, units)}` });
      else if (key === 'value_canonical') compare(String(preview.canonical_unit ?? key), value, null, fieldLabel(String(preview.metric ?? key)));
      else compare(key, undefined, value);
    }
  }
  if ('before_totals' in preview || 'after_totals' in preview) compare('', preview.before_totals, preview.after_totals);
  return rows;
}

/** Before → After rows for a pending change (Coach confirmations, proposals and Inbox approvals). */
export function ChangeTable({ data }: { data: Record<string, unknown> }) {
  const units = useUnits();
  const rows = useMemo(() => changeRows(data, units), [data, units]);
  const [expanded, setExpanded] = useState(false);
  if (!rows.length) return null;
  if (!units.ready) return <Skeleton className="mt-3 h-12 w-full" />;
  return <>
    <table aria-label="Proposed changes" className="mt-3 w-full table-fixed border-y border-line text-left text-[12.5px]">
      <thead className="text-xs text-ink-3">
        <tr><th className="w-2/5 py-2 font-medium">Change</th><th className="px-1 font-medium">Before</th><th className="px-1 font-medium">After</th></tr>
      </thead>
      <tbody className="divide-y divide-line">
        {(expanded ? rows : rows.slice(0, 6)).map((row, i) => <tr key={i} className="align-top">
          <th scope="row" className="break-words py-1.5 pr-2 font-medium text-ink-2">{row.label}</th>
          <td className="num break-words px-1 py-1.5 text-ink-3">{row.before}</td>
          <td className="num break-words px-1 py-1.5 font-semibold text-ink">{row.after}</td>
        </tr>)}
      </tbody>
    </table>
    {rows.length > 6 && <button type="button" className="link-target text-xs text-ink-2" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show fewer changes' : `Show all ${rows.length} changes`}
    </button>}
  </>;
}

type Proposal = CommandResultDto['proposals'][number] & {
  title?: string; summary?: string; comparison?: Record<string, unknown>; safety_notes?: string[]; tool_invocation_id?: string;
};

// A turn is shared by the drawer and the Coach page. Keep its receipt when either view remounts.
const proposalDecisions = new WeakMap<Proposal, { label: 'Applied' | 'Declined' | 'Reverted'; undo: UndoAction }>();
function subscribeToDecisions(listener: () => void) {
  window.addEventListener(DATA_EVENT, listener);
  return () => window.removeEventListener(DATA_EVENT, listener);
}

export function ProposalCard({ proposal, runId }: { proposal: Proposal; runId: CommandResultDto['run_id'] }) {
  const decision = useSyncExternalStore(subscribeToDecisions, () => proposalDecisions.get(proposal), () => undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const units = useUnits();
  const summary = proposal.summary?.replace(/(-?\d[\d,]*(?:\.\d+)?)\s+(kg\/wk|kcal|kg|cm|ml)\b/g, (_, number: string, unit: string) =>
    changeValue(unit === 'kg/wk' ? 'target_rate_kg_per_week' : unit, Number(number.replaceAll(',', '')), units));
  const isGoal = proposal.kind === 'goals_propose_update' || proposal.approve_url.includes('/goals');

  async function decide(approve: boolean) {
    if (busy || decision) return;
    setBusy(true);
    setError(null);
    try {
      let undo: UndoAction = null;
      if (isGoal) {
        await api.goals.decide(proposal.id, approve ? 'accept' : 'reject');
      } else {
        const next = await api.command.confirm(proposal.tool_invocation_id ?? proposal.id, approve ? 'approve' : 'reject', runId);
        if (next.status === 'failed' || next.status === 'timed_out' || (approve && !next.tool_calls.some((call) => isOk(call.status)))) {
          throw new Error(next.message || 'The change could not be applied.');
        }
        undo = next.undo ?? (next.undo_all?.length === 1 ? next.undo_all[0]! : null);
      }
      proposalDecisions.set(proposal, { label: approve ? 'Applied' : 'Declined', undo });
      playSound(approve ? (isGoal ? 'goal' : 'log') : 'tap');
      notifyDataChanged();
    } catch (cause) {
      playSound('error');
      setError(humanizeError(cause));
    } finally {
      setBusy(false);
    }
  }

  return <div className="mt-3">
    <AccentStrip tone={decision ? 'line' : 'attn'}>
      <h3 className="text-sm font-semibold text-ink">{proposal.title ?? (isGoal ? 'Update goal' : fieldLabel(proposal.kind))}</h3>
      {summary && units.ready && <p className="mt-1 text-[13px] text-ink-2">{summary}</p>}
      {proposal.comparison && <ChangeTable data={proposal.comparison} />}
      {!!proposal.safety_notes?.length && <ul className="mt-3 space-y-1 rounded-lg bg-attn/5 px-3 py-2 text-xs text-attn">
        {proposal.safety_notes.map((note, i) => <li key={i} className="flex items-start gap-2"><ShieldAlert size={14} className="shrink-0" aria-hidden /> {note}</li>)}
      </ul>}
      {error && <p role="alert" className="mt-2 text-xs text-err">{error}</p>}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {decision ? <><span role="status" className="text-sm font-medium">{decision.label}</span>{decision.undo && <UndoButton undo={decision.undo} onDone={() => {
          proposalDecisions.set(proposal, { label: 'Reverted', undo: null });
        }} />}</> : <>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void decide(true)}>Approve &amp; apply</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void decide(false)}>Decline</button>
        </>}
        <a href={proposal.approve_url} className="link-target ml-auto text-xs text-ink-2 underline underline-offset-4">View details</a>
      </div>
    </AccentStrip>
  </div>;
}

type Pending = NonNullable<CommandResultDto['pending_confirmation']>;
type ConfirmationResult = CommandResultDto & { pending_confirmations?: Pending[] };

export function ConfirmationCard({ result, onResolved }: { result: ConfirmationResult; onResolved: (next: CommandResultDto) => void }) {
  const pending = result.pending_confirmation;
  if (!pending) return null;
  const finish = (next: CommandResultDto) => {
    const remaining = result.pending_confirmations?.filter((p) => p.tool_invocation_id !== pending.tool_invocation_id) ?? [];
    const proposals = [...result.proposals, ...next.proposals.filter((p) => !result.proposals.some((existing) => p.id === existing.id))];
    const updated: ConfirmationResult = {
      ...next, proposals,
      ...(remaining.length ? { status: 'awaiting_confirmation', pending_confirmation: remaining[0]!, pending_confirmations: remaining } : {}),
    };
    onResolved(updated);
  };
  return <>
    <PendingChange key={pending.tool_invocation_id} pending={pending} message={result.message} runId={result.run_id} onResolved={finish} />
    {result.proposals.map((proposal) => <ProposalCard key={proposal.id} proposal={proposal} runId={result.run_id} />)}
  </>;
}

function PendingChange({ pending, message, runId, onResolved }: {
  pending: Pending; message: string; runId: CommandResultDto['run_id']; onResolved: (next: CommandResultDto) => void;
}) {
  const now = useNow(1000, true);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorDetails, setErrorDetails] = useState<Record<string, unknown>>();
  const remaining = Math.max(0, Math.round((new Date(pending.expires_at).getTime() - now) / 1000));
  const expired = remaining === 0;

  const decide = (decision: 'approve' | 'reject') => {
    setBusy(decision);
    setError(null);
    setErrorDetails(undefined);
    api.command
      .confirm(pending.tool_invocation_id, decision, runId)
      .then((next) => {
        const applied = next.status !== 'failed' && next.status !== 'timed_out';
        playSound(decision === 'approve' ? (applied ? (pending.tool_name === 'goals_propose_update' ? 'goal' : 'log') : 'error') : 'tap');
        if (decision === 'approve') notifyDataChanged();
        onResolved(next);
      })
      .catch((cause: unknown) => {
        playSound('error');
        setError(humanizeError(cause));
        setErrorDetails(cause instanceof ApiError ? cause.details : undefined);
        setBusy(null);
      });
  };

  return (
    <AccentStrip tone={expired ? 'line' : 'attn'}>
      <div className="flex items-center justify-between gap-3">
        <span className={cx('eyebrow', !expired && '!text-attn')}>Review change</span>
        <span className="num text-[12px] text-ink-3" role="timer">
          {expired ? 'Expired' : `${remaining}s`}
        </span>
      </div>
      {message.trim() ? <Markdown text={message} className="mt-1.5" /> : null}
      <ChangeTable data={pending.preview} />
      <ExerciseChoices data={pending.preview} />
      {errorDetails && <ExerciseChoices data={errorDetails} />}
      {expired ? <p className="mt-2 text-[12px] text-ink-3">Send the request again.</p> : null}
      {error ? <p className="mt-1.5 text-[12px] text-err">{error}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || expired} onClick={() => decide('approve')}>
          {busy === 'approve' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Approve
        </button>
        <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => decide('reject')}>
          {busy === 'reject' ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />} Cancel
        </button>
      </div>
    </AccentStrip>
  );
}

// ─────────────────────────────────────────────────────────────── Clarification

/** Candidate selection only changes this draft. The editable portion review owns the explicit save. */
function MealChoices({ items, date, onCommitted }: { items: StagedItemDto[]; date: string; onCommitted?: OnMealCommitted }) {
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [review, setReview] = useState<StagedRow[] | null>(null);
  if (review) return <CoachMealPreview initialRows={review} date={date} onCommitted={onCommitted} onUndo={(ref) => runUndo(ref).then(() => notifyDataChanged())} />;
  const selected = (item: StagedItemDto) => item.resolution === 'resolved' ? item.food_id : choices[item.index];
  return <>
    <ul className="divide-y divide-line">
      {items.map((item) => <li className="space-y-1 py-2" key={item.index}>
        <p className="text-sm font-medium">{item.quantity} {item.unit} {item.name}</p>
        <MatchNote quality={item.match_quality ?? (item.resolution === 'resolved' ? undefined : item.resolution)} missing={item.missing_brand_or_product} reason={item.substitute_reason} />
        {item.resolution === 'resolved' ? <p className="text-xs text-ink-2">{item.food_name}</p> :
          item.candidates.length > 0 && <select className="input input-sm" aria-label={`Food for ${item.name}`} value={choices[item.index] ?? ''} onChange={(event) => setChoices({ ...choices, [item.index]: event.target.value })}>
            <option value="">Choose a match</option>
            {item.candidates.map((c) => <option value={c.food_id} key={c.food_id}>{[c.name, titleCase(c.preparation_state), c.match_quality && QUALITY[c.match_quality], c.substitute_reason].filter(Boolean).join(' · ')}</option>)}
          </select>}
      </li>)}
    </ul>
    <button className="btn btn-sm" type="button" disabled={items.some((item) => !selected(item))} onClick={() => setReview(items.map((item) => {
      const id = selected(item)!;
      const candidate = item.candidates.find((c) => c.food_id === id);
      return {
        id: String(item.index), name: candidate?.name ?? item.food_name ?? item.name, slot: item.slot,
        prep: candidate?.preparation_state ?? item.prep, quantity: item.quantity, unit: item.unit,
        food_id: id, candidates: null, checked: true, matching: false, match_error: null,
      };
    }))}>Review portions</button>
    <Link href="/nutrition?add=1" className="link-target ml-2 text-xs font-medium text-accent-ink underline">Search or create a food</Link>
  </>;
}

export function ClarificationCard({ result, onChoose, disabled, date = localDate(), onMealCommitted }: { date?: string; onMealCommitted?: OnMealCommitted; result: CommandResponse; onChoose: (choice: string) => void; disabled: boolean }) {
  const q = result.clarification;
  if (!q) return null;
  return (
    <AccentStrip>
      <span className="eyebrow !text-attn">Clarify</span>
      <p className="mt-1 text-[14.5px] font-medium leading-snug text-ink">{q.question}</p>
      {result.staged_items?.length ? <div className="mt-2.5">
        <MealChoices items={result.staged_items} date={date} onCommitted={onMealCommitted} />
      </div> : <div className="mt-2.5 flex flex-wrap gap-1.5">
        {q.options.map((option) => (
          <button key={option} type="button" className="pill !min-h-9 bg-bg" disabled={disabled} onClick={() => onChoose(option)}>
            {option}
          </button>
        ))}
      </div>}
    </AccentStrip>
  );
}

// ─────────────────────────────────────────────────────────────── Revision #2 Diff Card

interface DiffSpec {
  name: string;
  prevQty: number | null;
  nextQty: number;
  unit: string;
  prep: PrepState | null;
}

export function diffSpecFrom(preview: OfflineCommand | null): DiffSpec | null {
  if (!preview) return null;
  if (preview.kind === 'compound_meal_with_revision') {
    const rev = preview.parsed.revision;
    const prev = preview.parsed.items.find((i) => ` ${i.name} `.includes(` ${rev.name} `));
    const prepText = prev?.preparationState ?? rev.preparationState;
    return {
      name: prev?.name ?? rev.name,
      prevQty: prev && prev.unit === rev.unit ? prev.quantity : null,
      nextQty: rev.quantity,
      unit: rev.unit,
      prep: prepText === 'cooked' || prepText === 'raw' || prepText === 'dry' ? prepText : null,
    };
  }
  if (preview.kind === 'quantity_revision') {
    const p = preview.parsed.preparationState;
    return { name: preview.parsed.name, prevQty: null, nextQty: preview.parsed.quantity, unit: preview.parsed.unit, prep: p === 'cooked' || p === 'raw' || p === 'dry' ? p : null };
  }
  return null;
}

/** Side-by-side previous vs revised macros with a live cooked/raw basis chip and 1-tap undo. */
export function RevisionDiffCard({ spec, result }: { spec: DiffSpec; result: CommandResultDto }) {
  const [prep, setPrep] = useState<PrepState | null>(spec.prep);
  const [food, setFood] = useState<FoodSearchResult | null>(null);
  const [search, setSearch] = useState<FoodSearchResponseDto | null>(null);
  const units = useUnits();
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading');
  const committed = result.tool_calls.some((c) => c.tool_name === 'meals_revise' && (c.status === 'committed' || c.status === 'executed'));

  useEffect(() => {
    const controller = new AbortController();
    setState('loading');
    setFood(null);
    setSearch(null);
    api.foods
      .searchDetailed({ query: spec.name, limit: 6, ...(prep ? { preparation_state: prep } : {}) }, controller.signal)
      .then((results) => {
        if (controller.signal.aborted) return;
        setSearch(results);
        const first = results.results[0];
        const meta = results.matches?.find((m) => m.food_id === first?.food_id);
        if (meta && !meta.missing_brand_or_product && (meta.match_quality === 'exact' || meta.match_quality === 'strong')) setFood(first ?? null);
        setState(first ? 'ready' : 'none');
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFood(null);
          setState('none');
        }
      });
    return () => controller.abort();
  }, [spec.name, prep]);

  const match = search?.matches?.find((m) => m.food_id === (food ?? search.results[0])?.food_id);
  const per100 = (food?.per_100g ?? null) as MacroLine | null;
  const before = macrosFor(per100, gramsFor(spec.prevQty, spec.unit, food).grams);
  const after = macrosFor(per100, gramsFor(spec.nextQty, spec.unit, food).grams);
  const delta = (k: keyof MacroLine) => (before[k] !== null && after[k] !== null ? (after[k] as number) - (before[k] as number) : null);

  return (
    <section className="animate-enter border-t border-line pt-3">
      <div className="flex items-center justify-between gap-2">
        <span className="eyebrow">Revision</span>
        <span className={cx('chip', committed ? 'chip-ok' : 'chip-dashed')}>{committed ? 'Saved' : 'Preview'}</span>
      </div>
      <p className="mt-1.5 text-[14px] font-semibold text-ink">
        {formatFoodDisplayName(spec.name).title}{' '}
        <span className="num font-normal text-ink-3">
          {spec.prevQty !== null ? (
            <>
              <s>{spec.prevQty}</s> <ArrowRight size={11} className="inline" aria-label="to" />{' '}
            </>
          ) : null}
          {spec.nextQty} {spec.unit}
        </span>
      </p>

      {search && <div className="mt-2 space-y-1">
        <MatchNote quality={match?.match_quality ?? search.match_quality} missing={match?.missing_brand_or_product} reason={match?.substitute_reason} />
        {search.results.length > 0 && <select className="input input-sm" aria-label="Food for macro comparison" value={food?.food_id ?? ''} onChange={(e) => setFood(search.results.find((f) => f.food_id === e.target.value) ?? null)}>
          <option value="">Choose a food for the comparison</option>
          {search.results.map((f) => {
            const { title, subtitle } = formatFoodDisplayName(f.name, f.brand);
            return <option key={f.food_id} value={f.food_id}>{[title, subtitle, f.preparation_state].filter(Boolean).join(' · ')}</option>;
          })}
        </select>}
      </div>}
      <div className="mt-3 grid grid-cols-1 items-stretch gap-2 sm:grid-cols-[1fr_auto_1fr]">
        <DiffColumn title="Before" qty={spec.prevQty} unit={spec.unit} macros={before} />
        <div className="flex items-center justify-center text-ink-3">
          <ArrowRight size={15} className="rotate-90 sm:rotate-0" aria-hidden />
        </div>
        <DiffColumn title="After" qty={spec.nextQty} unit={spec.unit} macros={after} />
      </div>

      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 border-y border-line/70 py-2 text-[13px]">
        <span className="eyebrow">Delta</span>
        <span className="font-semibold text-accent-ink">
          <Delta value={energyValue(delta('energy_kcal'), units)} unit={units.energy_unit} />
        </span>
        <span className="text-ink-2">
          P <Delta value={delta('protein_g')} decimals={1} />
        </span>
        <span className="text-ink-2">
          C <Delta value={delta('carbohydrate_g')} decimals={1} />
        </span>
        <span className="text-ink-2">
          F <Delta value={delta('fat_g')} decimals={1} />
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <PrepToggle value={prep} onChange={setPrep} />
        <span className="min-w-0 truncate text-[12px] text-ink-3">
          {state === 'loading' ? 'Matching…' : state === 'none' ? 'No match: macros unknown' : food ? `${formatFoodDisplayName(food.name).title} · ${food.preparation_state}` : ''}
        </span>
        {result.undo ? (
          <span className="ml-auto">
            <UndoButton undo={result.undo} />
          </span>
        ) : null}
      </div>
    </section>
  );
}

function DiffColumn({ title, qty, unit, macros }: { title: string; qty: number | null; unit: string; macros: MacroLine }) {
  const units = useUnits();
  return (
    <div className="rounded-xl bg-surface/50 px-3 py-2.5">
      <p className="eyebrow">{title}</p>
      <p className="mt-1 text-[12.5px] text-ink-3">
        <Num value={qty} unit={unit} unknownTip="Earlier quantity not given" />
      </p>
      <p className="mt-1 text-[22px] font-semibold leading-none text-ink">
        <Num value={energyValue(macros.energy_kcal, units)} />
        <span className="ml-1 text-[12px] font-medium text-ink-3">{units.energy_unit}</span>
      </p>
      <p className="mt-1.5 flex gap-2.5 text-[12px] text-ink-2">
        <span>
          P <Num value={macros.protein_g} decimals={1} />
        </span>
        <span>
          C <Num value={macros.carbohydrate_g} decimals={1} />
        </span>
        <span>
          F <Num value={macros.fat_g} decimals={1} />
        </span>
      </p>
    </div>
  );
}

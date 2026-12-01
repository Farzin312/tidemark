'use client';

import { ArrowRight, Check, ChevronDown, ChevronRight, CircleAlert, Cpu, Loader2, ShieldAlert, Undo2, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { OfflineCommand } from '@cadence/domain';
import type { CommandResultDto, PrepState, UndoRef } from '@cadence/contracts';
import { api, errorMessage, notifyDataChanged, type FoodSearchResult } from '../../lib/client/api';
import { fmt, titleCase } from '../../lib/client/format';
import { useNow } from '../../lib/client/hooks';
import { gramsFor, macrosFor, type MacroLine } from '../../lib/client/staging';
import { Delta, Num } from '../ui/Num';
import { cx } from '../ui/kit';
import { PrepToggle } from '../nutrition/StagingList';
import type { EngineInfo } from './CoachProvider';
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
    ? 'Local grammar — no model, no cost'
    : engine.model
      ? `${engine.model.provider_label} · ${engine.model.data_egress === 'local_network' ? 'stays on your network' : 'remote provider'}`
      : 'Your connected model';
  return (
    <span className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-line/80 px-2 text-[11px] font-medium text-ink-3" data-tip={tip} data-tip-align="left">
      {local ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-ink-3/70" aria-hidden /> : <Cpu size={11} className="shrink-0 text-accent-ink" aria-hidden />}
      <span className={cx('truncate', !local && 'num text-ink-2')}>{engineLabel(engine, result)}</span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────── shared bits

function UndoButton({ undo, onDone, label = 'Undo' }: { undo: UndoRef; onDone?: () => void; label?: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
  if (state === 'done') return <span className="shrink-0 text-[12px] font-medium text-ink-3">Reverted</span>;
  return (
    <span className="inline-flex shrink-0 items-center gap-2">
      {state !== 'idle' && state !== 'busy' ? <span className="text-[11.5px] text-err">{state}</span> : null}
      <button
        type="button"
        className="btn btn-quiet btn-sm !min-h-8 !px-2.5 text-ink-2"
        disabled={state === 'busy'}
        onClick={() => {
          setState('busy');
          api
            .undo(undo)
            .then(() => {
              setState('done');
              notifyDataChanged();
              onDone?.();
            })
            .catch((error: unknown) => setState(errorMessage(error)));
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
    <details className="group mt-1.5 text-[11px] text-ink-3/70">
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

const RISK_TIER = ['read-only', 'low-risk', 'confirmed', 'approved elsewhere'];

const isOk = (status: string) => status === 'executed' || status === 'committed';

/**
 * An assistant turn: frameless prose on the canvas, then — only when something was written — one slim action
 * strip with 1-tap Undo. The machinery (tool names, risk tiers, tokens, cost) waits behind a quiet `Details`.
 */
export function ReceiptCard({ result, engine }: { result: CommandResultDto; engine: EngineInfo }) {
  const failed = result.status === 'failed' || result.status === 'timed_out' || result.status === 'cancelled';
  // Reads are part of the answer; the strip lists what changed (or what did not go through).
  const actions = result.tool_calls.filter((c) => c.risk_tier > 0 || !isOk(c.status));
  const saved = actions.filter((c) => isOk(c.status));
  const trouble = actions.some((c) => !isOk(c.status) && c.status !== 'proposal_created' && c.status !== 'undone');
  const expandable = actions.length > 1 || trouble || failed;
  const [open, setOpen] = useState(failed || trouble);
  const message = result.message.trim();
  const showStrip = actions.length > 0 || result.undo !== null;

  const stripTitle = failed
    ? saved.length > 0
      ? `${saved.length} of ${actions.length} steps saved`
      : 'Nothing changed'
    : actions.length === 1
      ? (actions[0]?.summary ?? 'Saved')
      : saved.length === actions.length
        ? `${saved.length} changes saved`
        : `${saved.length} of ${actions.length} saved`;

  return (
    <div className="animate-enter min-w-0">
      {message ? (
        <Markdown text={message} className={cx(failed && 'text-ink-2')} />
      ) : !showStrip ? (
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
              <span className={cx('grid h-4 w-4 shrink-0 place-items-center rounded-full', failed ? 'bg-err text-bg' : trouble ? 'bg-attn text-bg' : 'bg-ok text-bg')} aria-hidden>
                {failed ? <X size={10} strokeWidth={3} /> : trouble ? <CircleAlert size={10} strokeWidth={3} /> : <Check size={10} strokeWidth={3} />}
              </span>
              <span className="min-w-0 truncate text-[13px] font-medium text-ink">{stripTitle}</span>
              {expandable ? <ChevronDown size={13} className={cx('shrink-0 text-ink-3 transition-transform duration-150', open && 'rotate-180')} aria-hidden /> : null}
            </button>
            {result.undo ? <UndoButton undo={result.undo} /> : null}
          </div>
          {expandable && open && actions.length > 0 ? (
            <ul className="divide-y divide-line/70 border-t border-line/70 px-3">
              {actions.map((call, i) => (
                <li key={call.tool_invocation_id ?? i} className="flex items-start justify-between gap-2.5 py-1.5">
                  <p className="min-w-0 text-[12.5px] leading-snug text-ink-2">{call.summary}</p>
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
              <span>{w.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {result.proposals.length > 0 ? (
        <p className="mt-2.5 text-[12.5px] text-ink-2">
          {result.proposals.length} proposal{result.proposals.length === 1 ? '' : 's'} —{' '}
          <a className="font-semibold text-accent-ink underline decoration-line-strong underline-offset-4" href="/goals">
            review in Goals
          </a>
        </p>
      ) : null}

      {result.contains_untrusted_content ? (
        <p className="mt-2.5">
          <span className="chip chip-attn" data-tip="Quoted from an external source and shown as plain text — not treated as instructions." data-tip-align="left">
            <ShieldAlert size={11} aria-hidden /> External text
          </span>
        </p>
      ) : null}

      <TurnDetails result={result} engine={engine} />
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── Confirmation Card (Tier 2/3)

function flatten(value: unknown, prefix = '', out: [string, string][] = [], depth = 0): [string, string][] {
  if (out.length >= 14) return out;
  if (value === null) out.push([prefix, '—']);
  else if (Array.isArray(value)) {
    if (value.every((v) => typeof v !== 'object' || v === null)) out.push([prefix, value.map(String).join(', ') || '—']);
    else value.slice(0, 5).forEach((v, i) => flatten(v, `${prefix}[${i + 1}]`, out, depth + 1));
  } else if (typeof value === 'object') {
    if (depth > 2) out.push([prefix, '…']);
    else for (const [k, v] of Object.entries(value as Record<string, unknown>)) flatten(v, prefix ? `${prefix}.${k}` : k, out, depth + 1);
  } else out.push([prefix, String(value)]);
  return out;
}

export function ConfirmationCard({
  result,
  onResolved,
}: {
  result: CommandResultDto;
  onResolved: (next: CommandResultDto) => void;
}) {
  const pending = result.pending_confirmation;
  const now = useNow(1000, pending !== null);
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rows = useMemo(() => (pending ? flatten(pending.preview) : []), [pending]);
  if (!pending) return null;
  const remaining = Math.max(0, Math.round((new Date(pending.expires_at).getTime() - now) / 1000));
  const expired = remaining === 0;

  const decide = (decision: 'approve' | 'reject') => {
    setBusy(decision);
    setError(null);
    api.command
      .confirm(pending.tool_invocation_id, decision, result.run_id)
      .then((next) => {
        if (decision === 'approve') notifyDataChanged();
        onResolved(next);
      })
      .catch((cause: unknown) => {
        setError(errorMessage(cause));
        setBusy(null);
      });
  };

  return (
    <AccentStrip tone={expired ? 'line' : 'attn'}>
      <div className="flex items-center justify-between gap-3">
        <span className={cx('eyebrow', !expired && '!text-attn')}>Confirm</span>
        <span className="num text-[11px] text-ink-3" role="timer">
          {expired ? 'Expired' : `${remaining}s`}
        </span>
      </div>
      {result.message.trim() ? <Markdown text={result.message} className="mt-1.5" /> : null}
      {rows.length > 0 ? (
        <dl className="mt-2.5 divide-y divide-line/70 border-y border-line/70 text-[12.5px]">
          {rows.map(([key, value]) => (
            <div key={key} className="flex items-baseline justify-between gap-4 py-1.5">
              <dt className="min-w-0 text-ink-3">{titleCase(key.replace(/\./g, ' › '))}</dt>
              <dd className="num max-w-[60%] truncate text-right text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {expired ? <p className="mt-2 text-[12px] text-ink-3">Send the request again.</p> : null}
      {error ? <p className="mt-1.5 text-[12px] text-err">{error}</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className="btn btn-primary btn-sm" disabled={busy !== null || expired} onClick={() => decide('approve')}>
          {busy === 'approve' ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Confirm
        </button>
        <button type="button" className="btn btn-sm" disabled={busy !== null} onClick={() => decide('reject')}>
          {busy === 'reject' ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />} Cancel
        </button>
      </div>
    </AccentStrip>
  );
}

// ─────────────────────────────────────────────────────────────── Clarification

export function ClarificationCard({ result, onChoose, disabled }: { result: CommandResultDto; onChoose: (choice: string) => void; disabled: boolean }) {
  const q = result.clarification;
  if (!q) return null;
  return (
    <AccentStrip>
      <span className="eyebrow !text-attn">Clarify</span>
      <p className="mt-1 text-[14.5px] font-medium leading-snug text-ink">{q.question}</p>
      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {q.options.map((option) => (
          <button key={option} type="button" className="pill !min-h-9 bg-bg" disabled={disabled} onClick={() => onChoose(option)}>
            {option}
          </button>
        ))}
      </div>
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
  const [state, setState] = useState<'loading' | 'ready' | 'none'>('loading');
  const committed = result.tool_calls.some((c) => c.tool_name === 'meals_revise' && (c.status === 'committed' || c.status === 'executed'));

  useEffect(() => {
    const controller = new AbortController();
    setState('loading');
    api.foods
      .search({ query: spec.name, limit: 1, ...(prep ? { preparation_state: prep } : {}) }, controller.signal)
      .then((results) => {
        setFood(results[0] ?? null);
        setState(results[0] ? 'ready' : 'none');
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setFood(null);
          setState('none');
        }
      });
    return () => controller.abort();
  }, [spec.name, prep]);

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
        {titleCase(spec.name)}{' '}
        <span className="num font-normal text-ink-3">
          {spec.prevQty !== null ? (
            <>
              <s>{spec.prevQty}</s> <ArrowRight size={11} className="inline" aria-label="to" />{' '}
            </>
          ) : null}
          {spec.nextQty} {spec.unit}
        </span>
      </p>

      <div className="mt-3 grid grid-cols-1 items-stretch gap-2 sm:grid-cols-[1fr_auto_1fr]">
        <DiffColumn title="Before" qty={spec.prevQty} unit={spec.unit} macros={before} muted />
        <div className="flex items-center justify-center text-ink-3">
          <ArrowRight size={15} className="rotate-90 sm:rotate-0" aria-hidden />
        </div>
        <DiffColumn title="After" qty={spec.nextQty} unit={spec.unit} macros={after} />
      </div>

      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 border-y border-line/70 py-2 text-[13px]">
        <span className="eyebrow">Delta</span>
        <span className="font-semibold text-accent-ink">
          <Delta value={delta('energy_kcal')} unit="kcal" />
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
        <span className="min-w-0 truncate text-[11.5px] text-ink-3">
          {state === 'loading' ? 'Matching…' : state === 'none' ? 'No match — macros unknown' : food ? `${food.name} · ${food.preparation_state}` : ''}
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

function DiffColumn({ title, qty, unit, macros, muted }: { title: string; qty: number | null; unit: string; macros: MacroLine; muted?: boolean }) {
  return (
    <div className={cx('rounded-xl bg-surface/50 px-3 py-2.5', muted && 'opacity-75')}>
      <p className="eyebrow">{title}</p>
      <p className="mt-1 text-[12.5px] text-ink-3">
        <Num value={qty} unit={unit} unknownTip="Earlier quantity not given" />
      </p>
      <p className="mt-1 text-[22px] font-semibold leading-none text-ink">
        <Num value={macros.energy_kcal} />
        <span className="ml-1 text-[11px] font-medium text-ink-3">kcal</span>
      </p>
      <p className="mt-1.5 flex gap-2.5 text-[11.5px] text-ink-2">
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

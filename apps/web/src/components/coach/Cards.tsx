'use client';

import { ArrowRight, Check, ChevronRight, CircleAlert, Cpu, Loader2, ShieldAlert, Undo2, X } from 'lucide-react';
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

/** One compact chip: `Local` (no model, no cost) or the connected model's id. */
export function EngineBadge({ engine, result }: { engine: EngineInfo; result?: CommandResultDto | null }) {
  const local = result ? result.mode !== 'agent' : !engine.hasModel;
  if (engine.loading && !result) return null;
  return local ? (
    <span className="chip" data-tip="Local grammar — no model, no cost" data-tip-align="left">
      Local
    </span>
  ) : (
    <span
      className="chip chip-accent max-w-full"
      data-tip={engine.model ? `${engine.model.provider_label} · ${engine.model.data_egress === 'local_network' ? 'stays on your network' : 'remote provider'}` : 'Your connected model'}
      data-tip-align="left"
    >
      <Cpu size={11} className="shrink-0" aria-hidden /> <span className="num truncate">{engineLabel(engine, result)}</span>
    </span>
  );
}

// ─────────────────────────────────────────────────────────────── shared bits

function UndoButton({ undo, onDone, label = 'Undo' }: { undo: UndoRef; onDone?: () => void; label?: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
  if (state === 'done') return <span className="chip chip-ok">Reverted</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        className="btn btn-sm"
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
      {state !== 'idle' && state !== 'busy' ? <span className="text-[11.5px] text-err">{state}</span> : null}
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

/** Minimal, safe rendering of the grounded summary: plain text with **bold** only. No HTML, links or images. */
function Grounded({ text }: { text: string }) {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return (
    <p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-ink">
      {parts.map((part, i) =>
        part.startsWith('**') && part.endsWith('**') ? (
          <strong key={i} className="font-semibold">
            {part.slice(2, -2)}
          </strong>
        ) : (
          <span key={i}>{part}</span>
        ),
      )}
    </p>
  );
}

function CardShell({ children, tone }: { children: React.ReactNode; tone?: 'attn' | 'err' | 'ok' }) {
  return (
    <div
      className={cx(
        'animate-enter rounded-2xl border bg-bg px-4 py-3.5',
        tone === 'attn' ? 'border-attn/50' : tone === 'err' ? 'border-err/50' : tone === 'ok' ? 'border-ok/50' : 'border-line',
      )}
    >
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── Action Receipt Card

const RISK_TIER = ['read-only', 'low-risk', 'confirmed', 'approved elsewhere'];

/**
 * What happened, in plain words, with Undo. The machinery (tool names, risk tiers, tokens, cost) sits behind
 * a one-line `Details · Local · $0` disclosure.
 */
export function ReceiptCard({ result, engine }: { result: CommandResultDto; engine: EngineInfo }) {
  const failed = result.status === 'failed' || result.status === 'timed_out' || result.status === 'cancelled';
  const ok = (status: string) => status === 'executed' || status === 'committed';
  const wrote = result.tool_calls.filter((c) => ok(c.status));
  const cost = result.cost ?? null;
  const tokens = cost && (cost.input_tokens !== null || cost.output_tokens !== null) ? (cost.input_tokens ?? 0) + (cost.output_tokens ?? 0) : null;
  const listSteps = result.tool_calls.length > 1 || !result.message || result.tool_calls.some((c) => !ok(c.status));
  return (
    <CardShell tone={failed ? 'err' : undefined}>
      <div className="flex items-start gap-2.5">
        <span className={cx('mt-0.5 grid h-5 w-5 shrink-0 place-items-center rounded-full', failed ? 'bg-err text-bg' : 'bg-ink text-bg')} aria-hidden>
          {failed ? <X size={12} strokeWidth={3} /> : <Check size={12} strokeWidth={3} />}
        </span>
        <div className="min-w-0 flex-1">
          {result.message ? <Grounded text={result.message} /> : <p className="text-[14px] font-medium text-ink">{failed ? 'Not completed' : 'Done'}</p>}
          {failed ? (
            <p className={cx('mt-1 text-[12.5px] font-medium', wrote.length > 0 ? 'text-attn' : 'text-ink-3')}>
              {wrote.length > 0 ? `${wrote.length} of ${result.tool_calls.length} steps saved.` : 'Nothing changed.'}
            </p>
          ) : null}
        </div>
      </div>

      {listSteps && result.tool_calls.length > 0 ? (
        <ul className="mt-3 divide-y divide-line border-y border-line">
          {result.tool_calls.map((call, i) => (
            <li key={call.tool_invocation_id ?? i} className="flex items-start justify-between gap-2.5 py-2">
              <p className="min-w-0 text-[13px] text-ink">{call.summary}</p>
              {ok(call.status) ? null : <span className={cx('chip shrink-0', STATUS_TONE[call.status])}>{call.status.replace(/_/g, ' ')}</span>}
            </li>
          ))}
        </ul>
      ) : null}

      {result.warnings.length > 0 ? (
        <ul className="mt-2.5 space-y-1">
          {result.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5 text-[12px] text-attn">
              <CircleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
              <span>{w.message}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {result.proposals.length > 0 ? (
        <p className="mt-2.5 text-[12.5px] text-ink-2">
          {result.proposals.length} proposal{result.proposals.length === 1 ? '' : 's'} —{' '}
          <a className="font-semibold text-accent-ink underline underline-offset-2" href="/goals">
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

      <div className="mt-3 flex items-start justify-between gap-3">
        <details className="group min-w-0 flex-1 text-[11.5px] text-ink-3">
          <summary className="inline-flex min-h-8 cursor-pointer list-none items-center gap-1 rounded-md transition-colors hover:text-ink-2 [&::-webkit-details-marker]:hidden">
            <ChevronRight size={12} className="transition-transform duration-150 group-open:rotate-90" aria-hidden />
            Details · {engineLabel(engine, result)} · <span className="num">{costLabel(result)}</span>
          </summary>
          <dl className="mt-1.5 space-y-1 border-l border-line pl-3">
            <div className="flex gap-2">
              <dt className="shrink-0">Channel</dt>
              <dd className="text-ink-2">{CHANNEL_LABEL[result.mode] ?? titleCase(String(result.mode))}</dd>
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
        {result.undo ? <UndoButton undo={result.undo} /> : null}
      </div>
    </CardShell>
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
    <CardShell tone="attn">
      <div className="flex items-center justify-between gap-3">
        <span className="eyebrow !text-attn">Confirm</span>
        <span className="num text-[11.5px] text-ink-3" role="timer">
          {expired ? 'Expired' : `Expires in ${remaining}s`}
        </span>
      </div>
      {result.message ? (
        <div className="mt-2">
          <Grounded text={result.message} />
        </div>
      ) : null}
      {rows.length > 0 ? (
        <dl className="mt-2 divide-y divide-line border-y border-line text-[12.5px]">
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
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn btn-primary flex-1" disabled={busy !== null || expired} onClick={() => decide('approve')}>
          {busy === 'approve' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Confirm
        </button>
        <button type="button" className="btn flex-1" disabled={busy !== null} onClick={() => decide('reject')}>
          {busy === 'reject' ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />} Cancel
        </button>
      </div>
    </CardShell>
  );
}

// ─────────────────────────────────────────────────────────────── Clarification

export function ClarificationCard({ result, onChoose, disabled }: { result: CommandResultDto; onChoose: (choice: string) => void; disabled: boolean }) {
  const q = result.clarification;
  if (!q) return null;
  return (
    <CardShell tone="attn">
      <span className="eyebrow !text-attn">Clarify</span>
      <p className="mt-1.5 text-[14.5px] font-medium text-ink">{q.question}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {q.options.map((option) => (
          <button key={option} type="button" className="pill" disabled={disabled} onClick={() => onChoose(option)}>
            {option}
          </button>
        ))}
      </div>
    </CardShell>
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
    <CardShell>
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

      <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-xl bg-surface px-3 py-2 text-[13px]">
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
    </CardShell>
  );
}

function DiffColumn({ title, qty, unit, macros, muted }: { title: string; qty: number | null; unit: string; macros: MacroLine; muted?: boolean }) {
  return (
    <div className={cx('rounded-xl border border-line px-3 py-2.5', muted && 'opacity-75')}>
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

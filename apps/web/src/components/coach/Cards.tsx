'use client';

import { ArrowRight, Check, CircleAlert, Cpu, GitCompareArrows, Hourglass, Loader2, ShieldAlert, ShieldCheck, Undo2, WifiOff, X } from 'lucide-react';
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

// ─────────────────────────────────────────────────────────────── Live Engine Badge

/**
 * `Offline Deterministic Engine` or `BYOM · <model>` + tokens + the exact USD cost.
 * A cost that the provider did not price is shown as "Cost: Unknown", never as $0.
 */
export function EngineBadge({ engine, result }: { engine: EngineInfo; result?: CommandResultDto | null }) {
  const offline = result ? result.mode !== 'agent' : !engine.hasModel;
  const cost = result?.cost ?? null;
  const tokens = cost && (cost.input_tokens !== null || cost.output_tokens !== null) ? (cost.input_tokens ?? 0) + (cost.output_tokens ?? 0) : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {offline ? (
        <span className="chip" data-tip="Parsed by the deterministic offline grammar on the server. No model was called, so there is no token cost.">
          <WifiOff size={11} aria-hidden /> Offline Deterministic Engine
        </span>
      ) : (
        <span className="chip chip-accent" data-tip={engine.model ? `Bring-your-own-model · ${engine.model.provider_label} · ${engine.model.data_egress === 'local_network' ? 'stays on your network' : 'sent to a remote provider'}` : 'Bring-your-own-model'}>
          <Cpu size={11} aria-hidden /> BYOM · <span className="num">{engine.model?.model_id ?? 'model'}</span>
        </span>
      )}
      {result && !offline ? (
        <>
          <span className="chip num" data-tip={cost ? `Input ${cost.input_tokens ?? '—'} · output ${cost.output_tokens ?? '—'} tokens` : 'The provider reported no token usage'}>
            {tokens !== null ? `${fmt(tokens)} tok` : 'tok —'}
          </span>
          <span className="chip num">
            {cost?.basis === 'priced' && cost.usd_micros !== null
              ? `$${(cost.usd_micros / 1_000_000).toFixed(6)}`
              : cost?.basis === 'local_zero'
                ? 'Local · $0'
                : 'Cost: Unknown'}
          </span>
        </>
      ) : null}
    </span>
  );
}

// ─────────────────────────────────────────────────────────────── shared bits

function ChannelBadge({ mode }: { mode: CommandResultDto['mode'] }) {
  const label = mode === 'agent' ? 'AI Coach' : mode === 'offline_grammar' ? 'Offline grammar' : 'Manual form';
  return (
    <span className="chip chip-ok" data-tip="Channel this action was authorised through. Every write passes the same policy, idempotency and audit path.">
      <ShieldCheck size={11} aria-hidden /> Verified · {label}
    </span>
  );
}

function UndoButton({ undo, onDone, label = 'Undo' }: { undo: UndoRef; onDone?: () => void; label?: string }) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | string>('idle');
  if (state === 'done') return <span className="chip chip-ok">Undone</span>;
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
    <p className="whitespace-pre-wrap text-[14px] leading-relaxed text-ink">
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
        'rise rounded-[18px] border bg-bg px-4 py-3.5',
        tone === 'attn' ? 'border-attn/60' : tone === 'err' ? 'border-err/60' : tone === 'ok' ? 'border-ok/50' : 'border-line',
      )}
    >
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── Action Receipt Card

export function ReceiptCard({ result, engine }: { result: CommandResultDto; engine: EngineInfo }) {
  const failed = result.status === 'failed' || result.status === 'timed_out' || result.status === 'cancelled';
  const wrote = result.tool_calls.filter((c) => c.status === 'executed' || c.status === 'committed');
  return (
    <CardShell tone={failed ? 'err' : undefined}>
      <div className="flex items-center gap-2">
        <span className={cx('grid h-6 w-6 shrink-0 place-items-center rounded-full', failed ? 'bg-err text-bg' : 'bg-ink text-bg')}>
          {failed ? <X size={13} strokeWidth={3} /> : <Check size={13} strokeWidth={3} />}
        </span>
        <span className="eyebrow !text-ink-2">{failed ? 'Not completed' : wrote.length > 0 ? 'Receipt' : 'Answer'}</span>
        <span className="ml-auto">
          <ChannelBadge mode={result.mode} />
        </span>
      </div>

      {result.message ? (
        <div className="mt-2.5">
          <Grounded text={result.message} />
        </div>
      ) : null}
      {failed && wrote.length === 0 ? <p className="mt-1.5 text-[12.5px] font-semibold text-ink-2">Nothing was changed.</p> : null}
      {failed && wrote.length > 0 ? (
        <p className="mt-1.5 text-[12.5px] font-semibold text-attn">
          {wrote.length} of {result.tool_calls.length} steps saved.
        </p>
      ) : null}

      {result.tool_calls.length > 0 ? (
        <ul className="mt-3 divide-y divide-line border-y border-line">
          {result.tool_calls.map((call, i) => (
            <li key={call.tool_invocation_id ?? i} className="flex items-start gap-2.5 py-2">
              <span className="num mt-0.5 w-5 shrink-0 text-[11px] text-ink-3">{String(i + 1).padStart(2, '0')}</span>
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-ink">{call.summary}</p>
                <p className="num mt-0.5 text-[11px] text-ink-3">
                  {call.tool_name}
                  {call.error_code ? ` · ${call.error_code}` : ''}
                </p>
              </div>
              <span className="chip num" data-tip={`Risk tier ${call.risk_tier}: ${['read-only', 'low-risk addition', 'needs confirmation', 'needs approval outside the chat'][call.risk_tier]}`}>
                T{call.risk_tier}
              </span>
              <span className={cx('chip', STATUS_TONE[call.status])}>{call.status.replace(/_/g, ' ')}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {result.warnings.length > 0 ? (
        <ul className="mt-2.5 space-y-1">
          {result.warnings.map((w, i) => (
            <li key={i} className="flex items-start gap-1.5 text-[12px] text-attn">
              <CircleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
              <span>
                {w.message} <span className="num opacity-70">[{w.code}]</span>
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      {result.proposals.length > 0 ? (
        <p className="mt-2.5 text-[12.5px] text-ink-2">
          {result.proposals.length} proposal{result.proposals.length === 1 ? '' : 's'} created — review and approve on the{' '}
          <a className="font-semibold text-accent-ink underline underline-offset-2" href="/goals">
            Goals
          </a>{' '}
          screen. The assistant cannot approve its own proposals.
        </p>
      ) : null}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <EngineBadge engine={engine} result={result} />
        {result.contains_untrusted_content ? (
          <span className="chip chip-attn" data-tip="Part of this answer quotes text from an external source (e.g. a product database). It is shown as plain text and was not treated as instructions.">
            <ShieldAlert size={11} aria-hidden /> Untrusted text shown inert
          </span>
        ) : null}
        {result.undo ? (
          <span className="ml-auto">
            <UndoButton undo={result.undo} />
          </span>
        ) : null}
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
      <div className="flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-full bg-attn text-bg">
          <Hourglass size={12} strokeWidth={2.6} />
        </span>
        <span className="eyebrow !text-ink-2">Needs your confirmation</span>
        <span className="chip chip-attn num ml-auto">Tier {pending.risk_tier}</span>
      </div>
      {result.message ? (
        <div className="mt-2.5">
          <Grounded text={result.message} />
        </div>
      ) : null}
      <p className="num mt-2 text-[11.5px] text-ink-3">{pending.tool_name}</p>
      {rows.length > 0 ? (
        <dl className="mt-2 divide-y divide-line border-y border-line text-[12.5px]">
          {rows.map(([key, value]) => (
            <div key={key} className="flex items-baseline justify-between gap-4 py-1.5">
              <dt className="text-ink-3">{titleCase(key.replace(/\./g, ' › '))}</dt>
              <dd className="num max-w-[60%] truncate text-right text-ink">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <p className="mt-2 text-[12px] text-ink-3">
        Nothing has been written yet. {expired ? 'This confirmation has expired — send the request again.' : <>Expires in <span className="num">{remaining}s</span>.</>}
      </p>
      {error ? <p className="mt-1.5 text-[12px] text-err">{error}</p> : null}
      <div className="mt-3 flex gap-2">
        <button type="button" className="btn btn-primary flex-1" disabled={busy !== null || expired} onClick={() => decide('approve')}>
          {busy === 'approve' ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Confirm
        </button>
        <button type="button" className="btn flex-1" disabled={busy !== null} onClick={() => decide('reject')}>
          {busy === 'reject' ? <Loader2 size={14} className="animate-spin" /> : <X size={14} />} Don&apos;t do this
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
      <span className="eyebrow !text-ink-2">One question before anything is written</span>
      <p className="mt-2 text-[14.5px] font-medium text-ink">{q.question}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {q.options.map((option) => (
          <button key={option} type="button" className="pill" disabled={disabled} onClick={() => onChoose(option)}>
            {option}
          </button>
        ))}
      </div>
      <p className="mt-2 text-[11.5px] text-ink-3">Nothing is logged until you pick one.</p>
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
      <div className="flex items-center gap-2">
        <span className="grid h-6 w-6 place-items-center rounded-full bg-accent text-on-accent">
          <GitCompareArrows size={13} />
        </span>
        <span className="eyebrow !text-ink-2">Revision #2 of the same meal</span>
        <span className={cx('chip ml-auto', committed ? 'chip-ok' : 'chip-dashed')}>{committed ? 'recorded' : 'preview'}</span>
      </div>
      <p className="mt-2.5 text-[14px] font-semibold text-ink">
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

      <div className="mt-3 grid grid-cols-[1fr_auto_1fr] items-stretch gap-2">
        <DiffColumn title="Rev 1 · previous" qty={spec.prevQty} unit={spec.unit} macros={before} muted />
        <div className="flex items-center text-ink-3">
          <ArrowRight size={15} aria-hidden />
        </div>
        <DiffColumn title="Rev 2 · revised" qty={spec.nextQty} unit={spec.unit} macros={after} />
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
        <span className="text-[12px] text-ink-3">Live basis</span>
        <PrepToggle value={prep} onChange={setPrep} />
        <span className="text-[11.5px] text-ink-3">
          {state === 'loading' ? 'matching…' : state === 'none' ? 'No database match for this phrase — macros unknown.' : food ? `${food.name} · ${food.preparation_state}` : ''}
        </span>
        {result.undo ? (
          <span className="ml-auto">
            <UndoButton undo={result.undo} label="Undo revision" />
          </span>
        ) : null}
      </div>
      <p className="mt-2 text-[11.5px] text-ink-3">
        One meal entry, two revisions — the earlier value is kept in history. The basis chip previews the swing on this device; changing what is stored is a new revision.
      </p>
    </CardShell>
  );
}

function DiffColumn({ title, qty, unit, macros, muted }: { title: string; qty: number | null; unit: string; macros: MacroLine; muted?: boolean }) {
  return (
    <div className={cx('rounded-xl border border-line px-3 py-2.5', muted && 'opacity-75')}>
      <p className="eyebrow">{title}</p>
      <p className="mt-1 text-[12.5px] text-ink-3">
        <Num value={qty} unit={unit} unknownTip="The earlier quantity was not part of this command" />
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

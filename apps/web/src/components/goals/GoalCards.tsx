'use client';

import type { GoalDto, GoalOverviewDto } from '@cadence/contracts';
import { Check, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, notifyDataChanged } from '../../lib/client/api';
import { fmt, fmtDate, fmtRelative, fmtTrim, signed, titleCase } from '../../lib/client/format';
import { ChannelBadge } from '../activity/Receipts';
import { useCoach } from '../coach/CoachProvider';
import { IconSpark } from '../ui/CadenceIcons';
import { celebrateFrom } from '../ui/Celebrate';
import { useToast } from '../ui/Toast';
import { cx, InlineError, Meter } from '../ui/kit';

type Proposal = GoalOverviewDto['proposals'][number];

const KIND_LABEL: Record<GoalDto['kind'], string> = {
  body_weight: 'Body weight',
  nutrition_targets: 'Daily targets',
  training_frequency: 'Training frequency',
  body_measurement: 'Body measurement',
};

const FIELD: Record<string, { label: string; unit: string; decimals: number }> = {
  energy_kcal: { label: 'Energy', unit: 'kcal', decimals: 0 },
  protein_g: { label: 'Protein', unit: 'g', decimals: 0 },
  carbohydrate_g: { label: 'Carbohydrate', unit: 'g', decimals: 0 },
  fat_g: { label: 'Fat', unit: 'g', decimals: 0 },
  fiber_g: { label: 'Fibre', unit: 'g', decimals: 0 },
  target_weight_kg: { label: 'Target weight', unit: 'kg', decimals: 1 },
  target_rate_kg_per_week: { label: 'Rate', unit: 'kg/week', decimals: 2 },
  sessions_per_week: { label: 'Sessions', unit: '/ week', decimals: 0 },
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A goal's stated values as short readable parts. */
export function goalParts(g: GoalDto): string[] {
  const parts: string[] = [];
  if (g.target_weight_kg !== null) parts.push(`${fmtTrim(g.target_weight_kg, 1)} kg`);
  if (g.target_rate_kg_per_week !== null) parts.push(`${signed(g.target_rate_kg_per_week, 2)} kg/week`);
  if (g.energy_kcal !== null) parts.push(`${fmt(g.energy_kcal)} kcal`);
  if (g.protein_g !== null) parts.push(`P ${fmt(g.protein_g)} g`);
  if (g.carbohydrate_g !== null) parts.push(`C ${fmt(g.carbohydrate_g)} g`);
  if (g.fat_g !== null) parts.push(`F ${fmt(g.fat_g)} g`);
  if (g.fiber_g !== null) parts.push(`fibre ${fmt(g.fiber_g)} g`);
  if (g.sessions_per_week !== null) parts.push(`${g.sessions_per_week} sessions / week`);
  const metric = typeof g.target.metric === 'string' ? g.target.metric : null;
  if (metric) {
    const value = num(g.target.target_value) ?? num(g.target.target_cm) ?? num(g.target.target_pct);
    const unit = typeof g.target.unit === 'string' ? (g.target.unit === 'pct' ? '%' : g.target.unit) : '';
    parts.push(`${titleCase(metric.replace(/_/g, ' '))}${value !== null ? ` ${fmtTrim(value, 1)} ${unit}` : ''}`.trim());
  }
  return parts;
}

const channelOf = (by: GoalDto['proposed_by']) => (by === 'agent' ? 'agent' : by === 'mcp_client' ? 'mcp' : by === 'system' ? 'system' : 'manual');

// ─────────────────────────────────────────────────────────────── proposals

/** Pending proposals: what would change, why, any safety notes — and nothing applies until you accept. */
export function Proposals({ proposals, highlight }: { proposals: Proposal[]; highlight: string | null }) {
  return (
    <ul className="space-y-4">
      {proposals.map((p) => (
        <ProposalCard key={p.id} proposal={p} highlighted={highlight === p.id} />
      ))}
    </ul>
  );
}

function ProposalCard({ proposal: p, highlighted }: { proposal: Proposal; highlighted: boolean }) {
  const toast = useToast();
  const coach = useCoach();
  const ref = useRef<HTMLLIElement>(null);
  const acceptRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState<'accept' | 'reject' | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlighted]);

  const rows = Object.entries(p.comparison ?? {}).flatMap(([key, raw]) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const c = raw as Record<string, unknown>;
    const proposed = num(c.proposed);
    if (proposed === null) return [];
    return [{ key, current: num(c.current), proposed, delta: num(c.delta), meta: FIELD[key] ?? { label: titleCase(key.replace(/_/g, ' ')), unit: '', decimals: 1 } }];
  });
  const changed = rows.filter((r) => r.delta !== null && r.delta !== 0);

  const decide = async (decision: 'accept' | 'reject') => {
    setBusy(decision);
    setError(null);
    try {
      await api.goals.decide(p.id, decision);
      if (decision === 'accept') celebrateFrom(acceptRef.current, { tone: 'gold', label: 'Goal accepted' });
      notifyDataChanged();
      toast.push({
        title: decision === 'accept' ? `${KIND_LABEL[p.kind]} updated` : 'Proposal declined',
        detail: decision === 'accept' ? `In effect from ${fmtDate(p.effective_from)}` : 'Your current goal is unchanged',
        tone: 'ok',
      });
    } catch (cause) {
      setError(cause);
      setBusy(null);
    }
  };

  return (
    <li ref={ref} className={cx('panel scroll-mt-28 px-5 py-5 transition-shadow', highlighted && 'ring-2 ring-accent')}>
      <div className="flex flex-wrap items-center gap-2">
        <ChannelBadge channel={channelOf(p.proposed_by)} />
        <span className="chip chip-attn">Needs your decision</span>
        <span className="ml-auto text-[11.5px] text-ink-3">
          proposed {fmtRelative(p.created_at)} · would start {fmtDate(p.effective_from)}
        </span>
      </div>
      <h3 className="mt-3 text-[19px] font-semibold tracking-[-0.02em] text-ink">
        {KIND_LABEL[p.kind]}
        {changed.length > 0 ? <span className="font-normal text-ink-3"> · {changed.length} change{changed.length === 1 ? '' : 's'}</span> : null}
      </h3>
      {p.rationale ? (
        <p className="mt-2 max-w-[68ch] border-l-2 border-accent pl-3 text-[14px] leading-relaxed text-ink-2">{p.rationale}</p>
      ) : (
        <p className="mt-2 text-[13px] text-ink-3">No rationale was given with this proposal.</p>
      )}

      {rows.length > 0 ? (
        <div className="scroll-quiet mt-4 overflow-x-auto">
          <table className="w-full min-w-[420px] text-left text-[13px]">
            <thead>
              <tr className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">
                <th scope="col" className="pb-1.5 font-bold">
                  Target
                </th>
                <th scope="col" className="pb-1.5 text-right font-bold">
                  Now
                </th>
                <th scope="col" className="pb-1.5 text-right font-bold">
                  Proposed
                </th>
                <th scope="col" className="pb-1.5 text-right font-bold">
                  Change
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const same = r.delta === 0;
                return (
                  <tr key={r.key} className={cx('border-t border-line', same && 'text-ink-3')}>
                    <th scope="row" className="py-2 font-medium">
                      {r.meta.label} <span className="text-[11px] font-normal text-ink-3">{r.meta.unit}</span>
                    </th>
                    <td className="num py-2 text-right">{r.current !== null ? fmt(r.current, r.meta.decimals) : '—'}</td>
                    <td className={cx('num py-2 text-right', !same && 'font-semibold text-ink')}>{fmt(r.proposed, r.meta.decimals)}</td>
                    <td className="num py-2 text-right">{r.delta === null ? '—' : same ? 'no change' : <span className="rounded-md bg-accent-soft px-1.5 py-0.5 font-semibold text-accent-ink">{signed(r.delta, r.meta.decimals)}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="num mt-3 text-[13px] text-ink-2">{goalParts(p).join(' · ') || 'No values attached'}</p>
      )}

      {p.safety_notes.length > 0 ? (
        <ul className="mt-4 space-y-1.5 rounded-xl border border-attn/50 px-3.5 py-3">
          {p.safety_notes.map((note) => (
            <li key={note} className="text-[12.5px] leading-snug text-attn">
              {note}
            </li>
          ))}
        </ul>
      ) : null}

      {error ? <InlineError error={error} /> : null}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <button ref={acceptRef} type="button" className="btn btn-primary tactile" disabled={busy !== null} onClick={() => void decide('accept')}>
          {busy === 'accept' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Accept
        </button>
        <button type="button" className="btn tactile" disabled={busy !== null} onClick={() => void decide('reject')}>
          {busy === 'reject' ? <Loader2 size={15} className="animate-spin" /> : <X size={15} />} Decline
        </button>
        <button type="button" className="btn btn-quiet btn-sm ml-auto" onClick={() => coach.ask(`Explain the reasoning behind the proposed ${KIND_LABEL[p.kind].toLowerCase()} change and what data it is based on.`, 'tdee')}>
          <IconSpark size={14} /> Ask Coach why
        </button>
      </div>
      <p className="mt-2 text-[11px] text-ink-3">Nothing changes until you accept. Declining keeps your current goal exactly as it is.</p>
    </li>
  );
}

// ─────────────────────────────────────────────────────────────── active + history

export function ActiveGoals({ overview }: { overview: GoalOverviewDto }) {
  const toast = useToast();
  const training = overview.active.find((g) => g.kind === 'training_frequency') ?? null;
  const [busy, setBusy] = useState<number | null>(null);

  const setSessions = async (n: number) => {
    setBusy(n);
    try {
      await api.goals.activate({ kind: 'training_frequency', sessions_per_week: n });
      notifyDataChanged();
      toast.push({ title: `Training goal · ${n} session${n === 1 ? '' : 's'} a week`, tone: 'ok' });
    } catch (cause) {
      toast.fail('Nothing was changed', cause);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      {overview.active.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line-strong px-4 py-5 text-[13.5px] leading-snug text-ink-2">No active goals yet. Set a weight target or daily targets above — or say it in the bar at the top of the page.</p>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2">
          {overview.active.map((g) => (
            <li key={g.id} className="panel px-5 py-4">
              <div className="flex items-center justify-between gap-2">
                <p className="eyebrow">{KIND_LABEL[g.kind]}</p>
                <ChannelBadge channel={channelOf(g.proposed_by)} />
              </div>
              <p className="num mt-2 text-[17px] font-semibold leading-snug text-ink">{goalParts(g).join(' · ') || '—'}</p>
              {g.progress_fraction !== null ? (
                <div className="mt-3">
                  <div className="mb-1 flex justify-between text-[11px] text-ink-3">
                    <span>Progress · estimated</span>
                    <span className="num">~{Math.round(g.progress_fraction * 100)} %</span>
                  </div>
                  <Meter value={g.progress_fraction} max={1} tone="ok" height={5} label={`${KIND_LABEL[g.kind]} progress`} />
                </div>
              ) : null}
              {g.rationale ? <p className="mt-3 text-[12.5px] leading-snug text-ink-3">{g.rationale}</p> : null}
              <p className="mt-3 text-[11px] text-ink-3">Since {fmtDate(g.effective_from, { year: true })}</p>
            </li>
          ))}
        </ul>
      )}

      <div className="panel flex flex-wrap items-center justify-between gap-4 px-5 py-4">
        <div>
          <p className="eyebrow">Sessions per week</p>
          <p className="mt-1 text-[12.5px] text-ink-3">A target, not a streak — missing one never resets anything.</p>
        </div>
        <div role="radiogroup" aria-label="Sessions per week" className="flex flex-wrap gap-1.5">
          {[1, 2, 3, 4, 5, 6, 7].map((n) => (
            <button key={n} type="button" role="radio" aria-checked={training?.sessions_per_week === n} data-on={training?.sessions_per_week === n} data-tone="accent" className="pill num tactile !min-w-[38px] justify-center" disabled={busy !== null} onClick={() => void setSessions(n)}>
              {busy === n ? <Loader2 size={13} className="animate-spin" /> : n}
            </button>
          ))}
        </div>
      </div>

      {overview.history.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-[12.5px] font-semibold text-ink-2">Earlier goals · {overview.history.length}</summary>
          <ul className="mt-3 divide-y divide-line border-y border-line">
            {overview.history.map((g) => (
              <li key={g.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-[12.5px]">
                <span className="font-semibold text-ink-2">
                  {KIND_LABEL[g.kind]} <span className="chip ml-1">{g.status}</span>
                </span>
                <span className="num text-ink-3">{goalParts(g).join(' · ')}</span>
                <span className="num text-ink-3">
                  {fmtDate(g.effective_from, { weekday: false })}
                  {g.effective_to ? ` – ${fmtDate(g.effective_to, { weekday: false })}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

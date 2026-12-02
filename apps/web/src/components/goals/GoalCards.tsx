'use client';

import type { GoalDto, GoalOverviewDto } from '@cadence/contracts';
import { ArrowRight, Check, Loader2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api, notifyDataChanged } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { celebrate } from '../ui/Celebrate';
import { useUnits, formatEnergy, formatWeight, weightDeltaUnit, kgToDisplay, kcalToDisplay, DEFAULT_UNITS, type Units, formatLength, displayToCm } from '../../lib/client/units';
import { fmt, fmtDate, fmtRelative, fmtTrim, signed, titleCase } from '../../lib/client/format';
import { ChannelBadge } from '../activity/Receipts';
import { useCoach } from '../coach/CoachProvider';
import { TideMascot } from '../mascot/TideMascot';
import { IconScaleWave, IconFuelFlame, IconBarbell, IconGoals, IconShield, IconSpark } from '../ui/CadenceIcons';
import { useToast } from '../ui/Toast';
import { cx, EmptyState, InlineError, Meter } from '../ui/kit';

type Proposal = GoalOverviewDto['proposals'][number];

const KIND_LABEL: Record<GoalDto['kind'], string> = {
  body_weight: 'Body weight',
  nutrition_targets: 'Daily targets',
  training_frequency: 'Training frequency',
  body_measurement: 'Body measurement',
};

const GOAL_ICON = {
  body_weight: IconScaleWave,
  nutrition_targets: IconFuelFlame,
  training_frequency: IconBarbell,
  body_measurement: IconGoals,
} as const;

const GOAL_ICON_TONE = {
  body_weight: 'cobalt',
  nutrition_targets: 'coral',
  training_frequency: 'gold',
  body_measurement: 'accent',
} as const;

const FIELD: Record<string, { label: string; unit: string; decimals: number }> = {
  energy_kcal: { label: 'Energy', unit: 'kcal', decimals: 0 },
  protein_g: { label: 'Protein', unit: 'g', decimals: 0 },
  carbohydrate_g: { label: 'Carbs', unit: 'g', decimals: 0 },
  fat_g: { label: 'Fat', unit: 'g', decimals: 0 },
  fiber_g: { label: 'Fiber', unit: 'g', decimals: 0 },
  target_weight_kg: { label: 'Target weight', unit: 'kg', decimals: 1 },
  target_rate_kg_per_week: { label: 'Rate', unit: 'kg/wk', decimals: 2 },
  sessions_per_week: { label: 'Sessions', unit: '/wk', decimals: 0 },
};

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A goal's stated values as short readable parts. */
export function goalParts(g: GoalDto, units: Units = DEFAULT_UNITS): string[] {
  const parts: string[] = [];
  if (g.target_weight_kg !== null) parts.push(formatWeight(g.target_weight_kg, units));
  if (g.target_rate_kg_per_week !== null) parts.push(`${signed(kgToDisplay(g.target_rate_kg_per_week, weightDeltaUnit(units)), 2)} ${weightDeltaUnit(units)}/wk`);
  if (g.energy_kcal !== null) parts.push(formatEnergy(g.energy_kcal, units));
  if (g.protein_g !== null) parts.push(`P ${fmt(g.protein_g)} g`);
  if (g.carbohydrate_g !== null) parts.push(`C ${fmt(g.carbohydrate_g)} g`);
  if (g.fat_g !== null) parts.push(`F ${fmt(g.fat_g)} g`);
  if (g.fiber_g !== null) parts.push(`fiber ${fmt(g.fiber_g)} g`);
  if (g.sessions_per_week !== null) parts.push(`${g.sessions_per_week} sessions / wk`);
  const metric = typeof g.target.metric === 'string' ? g.target.metric : null;
  if (metric) {
    const value = num(g.target.target_value) ?? num(g.target.target_cm) ?? num(g.target.target_pct);
    const unit = typeof g.target.unit === 'string' ? (g.target.unit === 'pct' ? '%' : g.target.unit) : num(g.target.target_cm) !== null ? 'cm' : '';
    const quantity = value !== null && (unit === 'cm' || unit === 'in') ? formatLength(displayToCm(value, unit), units) : value !== null ? `${fmtTrim(value, 1)} ${unit}` : '';
    parts.push(`${titleCase(metric.replace(/_/g, ' '))}${quantity ? ` ${quantity}` : ''}`.trim());
  }
  return parts;
}

const channelOf = (by: GoalDto['proposed_by']) => (by === 'agent' ? 'agent' : by === 'mcp_client' ? 'mcp' : by === 'system' ? 'system' : 'manual');

// ─────────────────────────────────────────────────────────────── proposals

export function Proposals({ proposals, highlight }: { proposals: Proposal[]; highlight: string | null }) {
  return (
    <ul className={cx('grid grid-cols-1 items-start gap-4', proposals.length >= 2 && '@4xl/goals:grid-cols-2')}>
      {proposals.map((p) => (
        <ProposalCard key={p.id} proposal={p} highlighted={highlight === p.id} />
      ))}
    </ul>
  );
}

function ProposalCard({ proposal: p, highlighted }: { proposal: Proposal; highlighted: boolean }) {
  const units = useUnits();
  const toast = useToast();
  const coach = useCoach();
  const ref = useRef<HTMLLIElement>(null);
  const [busy, setBusy] = useState<'accept' | 'reject' | null>(null);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [highlighted]);

  const rows = Object.entries(p.comparison ?? {}).flatMap(([key, raw]) => {
    if (typeof raw !== 'object' || raw === null) return [];
    const c = raw as Record<string, unknown>;
    const proposed = num(c.proposed);
    if (!('proposed' in c)) return [];
    const field = FIELD[key] ?? { label: titleCase(key.replace(/_/g, ' ')), unit: '', decimals: 1 };
    const unit = field.unit === 'kcal' ? units.energy_unit : field.unit === 'kg' ? units.body_weight_unit : field.unit === 'kg/wk' ? `${weightDeltaUnit(units)}/wk` : field.unit;
    const convert = (value: number) => {
      if (field.unit === 'kcal') return kcalToDisplay(value, units.energy_unit);
      if (field.unit === 'kg') return kgToDisplay(value, units.body_weight_unit);
      if (field.unit === 'kg/wk') return kgToDisplay(value, weightDeltaUnit(units));
      return value;
    };
    const current = num(c.current);
    const delta = num(c.delta);
    return [{ key, current: current === null ? null : convert(current), proposed: proposed === null ? null : convert(proposed), delta: delta === null ? null : convert(delta), meta: { ...field, unit } }];
  });
  const changed = rows.filter((r) => r.current !== r.proposed);

  const decide = async (decision: 'accept' | 'reject') => {
    setBusy(decision);
    setError(null);
    try {
      await api.goals.decide(p.id, decision);
      if (decision === 'accept') celebrate({ tone: 'goal', label: 'Goal activated!' });
      else playSound('tap');
      notifyDataChanged();
      toast.push({
        title: decision === 'accept' ? `${KIND_LABEL[p.kind]} updated` : 'Proposal declined',
        detail: decision === 'accept' ? `In effect from ${fmtDate(p.effective_from)}` : 'Current goal unchanged',
        tone: 'ok',
      });
    } catch (cause) {
      setError(cause);
      setBusy(null);
    }
  };

  return (
    <li ref={ref} data-tone={highlighted ? 'accent' : undefined} className="card min-w-0 scroll-mt-28 p-4 sm:p-5">
      <div className="flex flex-wrap items-center gap-2">
        <ChannelBadge channel={channelOf(p.proposed_by)} />
        <span className="chip chip-attn">Needs review</span>
        <span className="ml-auto text-[12px] text-ink-3">
          {fmtRelative(p.created_at)} · starts {fmtDate(p.effective_from, { weekday: false })}
        </span>
      </div>
      <h3 className="mt-3 text-[18px] font-semibold tracking-[-0.02em] text-ink sm:text-[19px]">
        {KIND_LABEL[p.kind]}
        {changed.length > 0 ? <span className="font-normal text-ink-3"> · {changed.length} change{changed.length === 1 ? '' : 's'}</span> : null}
      </h3>
      {p.rationale ? <p className="mt-1.5 max-w-[68ch] text-[13.5px] leading-relaxed text-ink-2">{p.rationale}</p> : null}

      {rows.length > 0 ? (
        <div className="mt-4">
          <table className="w-full table-fixed text-left text-[12.5px] sm:text-[13px]">
            <thead>
              <tr className="text-[11px] font-bold uppercase tracking-[0.08em] text-ink-3">
                <th scope="col" className="w-[38%] pb-2 pr-1 font-bold">
                  Target
                </th>
                <th scope="col" className="w-[20%] px-1 pb-2 text-right font-bold">
                  Now
                </th>
                <th scope="col" className="w-[22%] px-1 pb-2 text-right font-bold">
                  Proposed
                </th>
                <th scope="col" className="w-[20%] pb-2 pl-1 text-right font-bold">
                  Δ
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const same = r.current === r.proposed;
                return (
                  <tr key={r.key} className={cx('border-t border-line', same && 'text-ink-3')}>
                    <th scope="row" className="py-2 pr-1 font-medium">
                      {r.meta.label} <span className="text-[11px] font-normal text-ink-3">{r.meta.unit}</span>
                    </th>
                    <td className="num px-1 py-2 text-right">{r.current !== null ? fmt(r.current, r.meta.decimals) : '—'}</td>
                    <td className={cx('num px-1 py-2 text-right', !same && 'font-semibold text-accent-ink')}>{r.proposed === null ? '—' : fmt(r.proposed, r.meta.decimals)}</td>
                    <td className="num py-2 pl-1 text-right">
                      {r.delta === null ? '—' : same ? '0' : <span className="rounded-md bg-accent-soft px-1.5 py-0.5 font-semibold text-accent-ink">{signed(r.delta, r.meta.decimals)}</span>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="num mt-3 text-[13.5px] text-ink-2">{goalParts(p, units).join(' · ') || 'No values attached'}</p>
      )}

      {p.safety_notes.length > 0 ? (
        <div className="mt-4 border-l-2 border-attn pl-3.5">
          <p className="flex items-center gap-1.5 text-[12px] font-semibold text-attn">
            <IconShield tone="gold" size={14} /> Safety notes
          </p>
          <ul className="mt-1 space-y-1">
            {p.safety_notes.map((note) => (
              <li key={note} className="text-[12.5px] leading-snug text-ink-2">
                {note}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {error ? (
        <div className="mt-3">
          <InlineError error={error} />
        </div>
      ) : null}
      <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3.5">
        <button type="button" className="btn btn-primary tactile" disabled={busy !== null} onClick={() => void decide('accept')}>
          {busy === 'accept' ? <Loader2 size={15} className="animate-spin" /> : <Check size={15} />} Approve
        </button>
        <button type="button" className="btn tactile" disabled={busy !== null} onClick={() => void decide('reject')}>
          {busy === 'reject' ? <Loader2 size={15} className="animate-spin" /> : <X size={15} />} Decline
        </button>
        <button
          type="button"
          className="btn btn-quiet btn-sm tactile w-full sm:w-auto"
          disabled={busy !== null}
          onClick={() =>
            coach.compose(`Review the pending ${KIND_LABEL[p.kind].toLowerCase()} proposal (ID ${p.id}). Explain its changes and safety notes, then ask me to confirm approval.`, 'tdee')
          }
        >
          <IconSpark size={14} /> Ask Coach to review &amp; approve
        </button>
      </div>
    </li>
  );
}

// ─────────────────────────────────────────────────────────────── active + history

export function ActiveGoals({ overview, onNavigate }: { overview: GoalOverviewDto; onNavigate?: (tab: 'pace' | 'targets') => void }) {
  const units = useUnits();
  const toast = useToast();
  const training = overview.active.find((g) => g.kind === 'training_frequency') ?? null;
  const [busy, setBusy] = useState<number | null>(null);

  const setSessions = async (n: number) => {
    setBusy(n);
    try {
      await api.goals.activate({ kind: 'training_frequency', sessions_per_week: n });
      playSound('goal');
      notifyDataChanged();
      toast.push({ title: `Training goal · ${n} session${n === 1 ? '' : 's'}/wk`, tone: 'ok' });
    } catch (cause) {
      toast.fail('Nothing was changed', cause);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      {overview.active.length === 0 ? (
        <EmptyState
          title="No active goals yet"
          art={<TideMascot stage="steady" mood="idle" size={88} />}
          action={
            onNavigate ? (
              <>
                <button type="button" className="btn btn-primary btn-sm tactile" onClick={() => onNavigate('targets')}>
                  Set daily targets <ArrowRight size={14} aria-hidden />
                </button>
                <button type="button" className="btn btn-sm tactile" onClick={() => onNavigate('pace')}>
                  Model weight pace <ArrowRight size={14} aria-hidden />
                </button>
              </>
            ) : undefined
          }
        >
          Start by modeling a weight pace or dialing in daily energy and macro targets.
        </EmptyState>
      ) : (
        <>
          <ul className="grid gap-4 @2xl/goals:grid-cols-2">
            {overview.active.map((g) => {
              const Icon = GOAL_ICON[g.kind];
              const tone = GOAL_ICON_TONE[g.kind];
              return (
                <li key={g.id} className="card flex min-w-0 flex-col justify-between p-4 sm:p-5">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="flex items-center gap-2 text-[15.5px] font-semibold text-ink">
                        <Icon size={22} tone={tone} />
                        {KIND_LABEL[g.kind]}
                      </h3>
                      <div className="flex items-center gap-2">
                        <ChannelBadge channel={channelOf(g.proposed_by)} />
                        <span className="num text-[11.5px] text-ink-3">Since {fmtDate(g.effective_from, { year: true })}</span>
                      </div>
                    </div>
                    <p className="num num-display mt-3 text-[19px] font-semibold leading-snug text-ink sm:text-[20px]">
                      {goalParts(g, units).join(' · ') || '—'}
                    </p>
                    {g.progress_fraction !== null ? (
                      <div className="mt-4">
                        <div className="mb-1.5 flex justify-between text-[12px] text-ink-3">
                          <span>Progress · est.</span>
                          <span className="num font-medium text-ink-2">~{Math.round(g.progress_fraction * 100)}%</span>
                        </div>
                        <Meter value={g.progress_fraction} max={1} tone="accent" height={6} label={`${KIND_LABEL[g.kind]} progress`} />
                      </div>
                    ) : null}
                    {g.rationale ? <p className="mt-3 max-w-[64ch] text-[12.5px] leading-snug text-ink-3">{g.rationale}</p> : null}
                  </div>
                  {onNavigate && (g.kind === 'body_weight' || g.kind === 'nutrition_targets') ? (
                    <div className="mt-4 border-t border-line pt-2.5">
                      <button
                        type="button"
                        className="link-target text-[12.5px] font-semibold text-accent-ink hover:underline"
                        onClick={() => onNavigate(g.kind === 'body_weight' ? 'pace' : 'targets')}
                      >
                        {g.kind === 'body_weight' ? 'Adjust pace model' : 'Edit daily targets'} <ArrowRight size={13} aria-hidden />
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {onNavigate ? (
            <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
              <button type="button" className="btn btn-sm tactile" onClick={() => onNavigate('pace')}>
                Model weight pace <ArrowRight size={14} aria-hidden />
              </button>
              <button type="button" className="btn btn-sm tactile" onClick={() => onNavigate('targets')}>
                Edit macro targets <ArrowRight size={14} aria-hidden />
              </button>
            </div>
          ) : null}
        </>
      )}

      {/* Open frameless band for weekly training frequency (zero nested card) */}
      <section className="band mt-6 flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="eyebrow">Training frequency</p>
          <p className="mt-1 text-[13px] text-ink-3">Weekly strength sessions target used for Tide rings and adherence.</p>
        </div>
        <div role="radiogroup" aria-label="Sessions per week" className="flex flex-wrap gap-1.5">
          {[1, 2, 3, 4, 5, 6, 7].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={training?.sessions_per_week === n}
              data-on={training?.sessions_per_week === n}
              data-tone="accent"
              className="pill num tactile !min-h-11 !min-w-11 justify-center sm:!min-h-10 sm:!min-w-10"
              disabled={busy !== null}
              onClick={() => void setSessions(n)}
            >
              {busy === n ? <Loader2 size={13} className="animate-spin" /> : n}
            </button>
          ))}
        </div>
      </section>

      {overview.history.length > 0 ? (
        <details className="band">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between text-[13px] font-semibold text-ink-2">
            <span>Earlier goals · {overview.history.length}</span>
            <span className="text-[12px] font-medium text-ink-3">Show</span>
          </summary>
          <ul className="mt-3 divide-y divide-line border-t border-line">
            {overview.history.map((g) => (
              <li key={g.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-[13px]">
                <span className="font-semibold text-ink-2">
                  {KIND_LABEL[g.kind]} <span className="chip ml-1.5">{g.status}</span>
                </span>
                <span className="num text-ink-2">{goalParts(g, units).join(' · ')}</span>
                <span className="num text-[12px] text-ink-3">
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

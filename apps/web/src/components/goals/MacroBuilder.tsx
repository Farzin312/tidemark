'use client';

import { ENERGY_FLOOR_KCAL, type GoalDto } from '@cadence/contracts';
import { Loader2 } from 'lucide-react';
import { useState, type CSSProperties, type ReactNode } from 'react';
import { api, notifyDataChanged } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { useUnits, kcalToDisplay, displayToKcal, formatEnergy, kgToDisplay, weightDeltaUnit } from '../../lib/client/units';
import { fmt, fmtTrim, signed, toNumber } from '../../lib/client/format';
import { arcPath } from '../../lib/client/geometry';
import { macroSplit } from '../../lib/client/goal-math';
import type { QuickAction } from '../../lib/client/quicklog';
import { IconSpark } from '../ui/CadenceIcons';
import { useCoach } from '../coach/CoachProvider';
import { AiPrefill } from '../coach/QuickLogBar';
import { useToast } from '../ui/Toast';
import { cx, InlineError } from '../ui/kit';

export interface MacroDraft {
  kcal: number;
  proteinG: number;
  fatPct: number;
  fiberG: number | null;
}

const PARTS = [
  { key: 'protein', label: 'Protein', color: 'var(--accent)', ink: 'text-accent-ink' },
  { key: 'carb', label: 'Carbs', color: 'var(--coral)', ink: 'text-coral-ink' },
  { key: 'fat', label: 'Fat', color: 'var(--gold)', ink: 'text-gold-ink' },
] as const;
type PartKey = (typeof PARTS)[number]['key'];

export function draftFromGoal(goal: GoalDto | null, weightKg: number | null): MacroDraft {
  const kcal = goal?.energy_kcal ?? 2300;
  const proteinG = goal?.protein_g ?? Math.round((weightKg ?? 75) * 1.8);
  const fatPct = goal?.fat_g != null && kcal > 0 ? (goal.fat_g * 9 * 100) / kcal : 28;
  return { kcal, proteinG, fatPct, fiberG: goal?.fiber_g ?? null };
}

function splitForDraft(draft: MacroDraft, current: GoalDto | null, weightKg: number | null) {
  const split = macroSplit(draft.kcal, draft.proteinG, draft.fatPct);
  if (!current) return split;

  const original = draftFromGoal(current, weightKg);
  if (draft.kcal !== original.kcal || draft.proteinG !== original.proteinG || draft.fatPct !== original.fatPct) return split;

  // Stored gram targets can differ from the calculated energy remainder.
  return {
    ...split,
    proteinG: current.protein_g ?? split.proteinG,
    fatG: current.fat_g ?? split.fatG,
    carbG: current.carbohydrate_g ?? split.carbG,
    carbKcal: current.carbohydrate_g == null ? split.carbKcal : current.carbohydrate_g * 4,
  };
}

/**
 * Macro donut with instant 60fps linked sliders. Uses opacity emphasis rather than SVG `d` or
 * `stroke-width` layout transitions.
 */
export function MacroBuilder({ draft, onDraft, weightKg, current }: { draft: MacroDraft; onDraft: (next: MacroDraft) => void; weightKg: number | null; current: GoalDto | null }) {
  const units = useUnits();
  const energy = (kcal: number) => kcalToDisplay(kcal, units.energy_unit);
  const proteinUnit = weightDeltaUnit(units);
  const massFactor = kgToDisplay(1, proteinUnit);
  const coach = useCoach();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [hover, setHover] = useState<PartKey | null>(null);
  const [kcalText, setKcalText] = useState<string | null>(null);

  const split = splitForDraft(draft, current, weightKg);
  const belowFloor = Math.round(draft.kcal) <= ENERGY_FLOOR_KCAL;
  const veryLow = !belowFloor && draft.kcal <= 1200;
  const perKg = weightKg ? draft.proteinG / weightKg : null;
  const grams: Record<PartKey, number> = { protein: split.proteinG, carb: split.carbG, fat: split.fatG };
  const kcals: Record<PartKey, number> = { protein: split.proteinKcal, carb: split.carbKcal, fat: split.fatKcal };
  const total = Math.max(1, kcals.protein + kcals.carb + kcals.fat);

  const set = (patch: Partial<MacroDraft>) => onDraft({ ...draft, ...patch });

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.goals.activate({
        kind: 'nutrition_targets',
        energy_kcal: Math.round(draft.kcal),
        protein_g: split.proteinG,
        carbohydrate_g: split.carbG,
        fat_g: split.fatG,
        ...(draft.fiberG !== null ? { fiber_g: draft.fiberG } : {}),
      });
      playSound('goal');
      notifyDataChanged();
      toast.push({
        title: `Daily targets set · ${formatEnergy(draft.kcal, units)}`,
        detail: [`P ${split.proteinG} · C ${split.carbG} · F ${split.fatG} g`, ...res.safety_notes].join(' · '),
        tone: res.safety_notes.length > 0 ? 'attn' : 'ok',
      });
    } catch (cause) {
      setError(cause);
    } finally {
      setBusy(false);
    }
  };

  const prefill = (actions: QuickAction[]): boolean => {
    const goal = actions.find((a): a is QuickAction & { kind: 'goal' } => a.kind === 'goal' && (a.values.energy_kcal != null || a.values.protein_g != null || a.values.fat_g != null));
    if (!goal) return false;
    const kcal = goal.values.energy_kcal ?? draft.kcal;
    onDraft({
      kcal,
      proteinG: goal.values.protein_g ?? draft.proteinG,
      fatPct: goal.values.fat_g != null && kcal > 0 ? Math.min(45, Math.max(15, (goal.values.fat_g * 9 * 100) / kcal)) : draft.fatPct,
      fiberG: goal.values.fiber_g ?? draft.fiberG,
    });
    setKcalText(null);
    return true;
  };

  const R = 78;
  const C = 110;
  let cursor = 0;
  const arcs = PARTS.map((p) => {
    const sweep = (kcals[p.key] / total) * 360;
    const from = cursor;
    cursor += sweep;
    return { ...p, from, to: cursor, sweep };
  });

  return (
    <div className="grid items-start gap-4 @3xl/goals:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)]">
      <div className="card flex min-w-0 flex-col items-center p-4 sm:p-5">
        <h3 className="self-start text-lg font-semibold tracking-tight">Macro split</h3>
        <div className="relative w-full max-w-[236px]">
          <svg
            viewBox="0 0 220 220"
            className="block h-auto w-full"
            role="img"
            aria-label={`Macro split: protein ${split.proteinG} g, carbs ${split.carbG} g, fat ${split.fatG} g of ${formatEnergy(draft.kcal, units)}`}
          >
            <circle cx={C} cy={C} r={R} fill="none" stroke="var(--line)" strokeWidth={22} />
            {arcs.map((a) => {
              if (a.sweep <= 0.5) return null;
              const padDeg = a.sweep > 6 ? 1.4 : 0;
              const d = arcPath(C, C, R, a.from + padDeg, a.to - padDeg);
              const active = hover === a.key;
              return (
                <g key={a.key} onPointerEnter={() => setHover(a.key)} onPointerLeave={() => setHover(null)} className="cursor-pointer">
                  {active ? <path d={d} fill="none" stroke={a.color} strokeWidth={30} opacity={0.18} /> : null}
                  <path
                    d={d}
                    fill="none"
                    stroke={a.color}
                    strokeWidth={22}
                    opacity={hover === null || active ? 1 : 0.36}
                    style={{ transition: 'opacity 160ms ease-out' }}
                  />
                </g>
              );
            })}
            <text x={C} y={C - 6} textAnchor="middle" fontSize={hover ? 30 : 34} fontWeight={600} fontFamily="var(--font-mono)" fill="var(--ink)" style={{ letterSpacing: '-0.03em' }}>
              {hover ? `${grams[hover]} g` : fmt(energy(draft.kcal))}
            </text>
            <text x={C} y={C + 16} textAnchor="middle" fontSize={11} fontWeight={700} letterSpacing="0.12em" fill="var(--ink-3)">
              {hover ? `${PARTS.find((p) => p.key === hover)?.label.toUpperCase()} · ${Math.round((kcals[hover] / total) * 100)}%` : `${units.energy_unit.toUpperCase()} / DAY`}
            </text>
          </svg>
        </div>

        <ul className="mt-5 grid w-full grid-cols-3 divide-x divide-line border-t border-line pt-4">
          {PARTS.map((p) => (
            <li
              key={p.key}
              className={cx('min-w-0 px-2 py-1 text-center transition-colors', hover === p.key && 'rounded-lg bg-surface/60')}
              onPointerEnter={() => setHover(p.key)}
              onPointerLeave={() => setHover(null)}
            >
              <span className={cx('flex items-center justify-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em]', p.ink)}>
                <span aria-hidden className="h-2.5 w-1.5 shrink-0 rounded-[2px]" style={{ background: p.color }} /> {p.label}
              </span>
              <span className="num mt-1 block text-[18px] font-semibold text-ink sm:text-[19px]">
                {grams[p.key]}
                <span className="text-[11px] font-medium text-ink-3"> g</span>
              </span>
              <span className="num block text-[10.5px] text-ink-3">{Math.round((kcals[p.key] / total) * 100)}%</span>
            </li>
          ))}
        </ul>
        {current ? (
          <p className="mt-4 w-full border-t border-line pt-3 text-[11.5px] leading-snug text-ink-3">
            vs current:{' '}
            <span className="num text-ink-2">
              {signed(energy(draft.kcal - (current.energy_kcal ?? draft.kcal)))} {units.energy_unit} · P {signed(split.proteinG - (current.protein_g ?? split.proteinG))} · C {signed(split.carbG - (current.carbohydrate_g ?? split.carbG))} · F{' '}
              {signed(split.fatG - (current.fat_g ?? split.fatG))} g
            </span>
          </p>
        ) : null}
      </div>

      <div className="card min-w-0 p-4 sm:p-5">
        <div className="mb-4">
          <AiPrefill example={`Target ${Math.round(energy(2350))} ${units.energy_unit} & 180g protein`} onPlan={prefill} />
        </div>

        <Slider
          label="Total energy"
          readout={
            <span className="flex items-center gap-1.5">
              <input
                className="input input-sm input-num !w-[88px]"
                inputMode="numeric"
                aria-label={`Total energy in ${units.energy_unit}`}
                aria-invalid={belowFloor}
                value={kcalText ?? String(Math.round(energy(draft.kcal)))}
                onChange={(e) => {
                  setKcalText(e.target.value);
                  const n = toNumber(e.target.value);
                  if (n !== null && n >= 0 && n <= energy(10000)) set({ kcal: displayToKcal(n, units.energy_unit) });
                }}
                onBlur={() => setKcalText(null)}
              />
              <span className="text-[11.5px] text-ink-3">{units.energy_unit}</span>
            </span>
          }
          min={energy(ENERGY_FLOOR_KCAL)}
          max={energy(5000)}
          step={energy(25)}
          value={energy(Math.min(5000, Math.max(ENERGY_FLOOR_KCAL, draft.kcal)))}
          onChange={(v) => {
            setKcalText(null);
            set({ kcal: displayToKcal(v, units.energy_unit) });
          }}
          foot={[fmt(energy(ENERGY_FLOOR_KCAL)), `above ${formatEnergy(ENERGY_FLOOR_KCAL, units)}`, fmt(energy(5000))]}
        />
        {belowFloor ? (
          <p className="mt-1.5 rounded-lg border border-err/50 px-3 py-2 text-[12.5px] leading-snug text-err" role="alert">
            Energy target must be above {formatEnergy(ENERGY_FLOOR_KCAL, units)}.
          </p>
        ) : veryLow ? (
          <p className="mt-1.5 text-[12px] text-attn">Very low daily energy target.</p>
        ) : null}

        <Slider
          className="mt-5"
          label="Protein"
          readout={
            <span className="num text-[13px] text-ink">
              {perKg !== null ? `${fmtTrim(perKg / massFactor, 2)} g/${proteinUnit} · ` : ''}
              {split.proteinG} g
            </span>
          }
          min={weightKg ? 0.8 / massFactor : 40}
          max={weightKg ? 3 / massFactor : 300}
          step={weightKg ? 0.05 / massFactor : 5}
          value={weightKg ? Math.min(3, Math.max(0.8, perKg ?? 1.8)) / massFactor : Math.min(300, Math.max(40, draft.proteinG))}
          onChange={(v) => set({ proteinG: weightKg ? Math.round(v * weightKg * massFactor) : v })}
          foot={weightKg ? [fmtTrim(0.8 / massFactor, 2), `g/${proteinUnit} (${fmtTrim(weightKg * massFactor, 1)} ${proteinUnit})`, fmtTrim(3 / massFactor, 2)] : ['40 g', 'grams/day', '300 g']}
        />

        <Slider
          className="mt-5"
          label="Fat"
          readout={
            <span className="num text-[13px] text-ink">
              {fmtTrim(draft.fatPct, 1)}% · {split.fatG} g
            </span>
          }
          min={15}
          max={45}
          step={1}
          value={Math.min(45, Math.max(15, draft.fatPct))}
          onChange={(v) => set({ fatPct: v })}
          foot={['15%', 'of energy', '45%']}
        />

        <div className="mt-5 flex flex-wrap items-end justify-between gap-3 rounded-xl bg-surface/60 px-4 py-3">
          <div>
            <p className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Carbs · remainder</p>
            <p className="num mt-0.5 text-[22px] font-semibold leading-none text-ink">
              {split.carbG} <span className="text-[12px] font-medium text-ink-3">g</span>
            </p>
          </div>
          <label className="block">
            <span className="label">Fiber · optional</span>
            <span className="flex items-center gap-1.5">
              <input className="input input-sm input-num !w-[72px]" inputMode="numeric" placeholder="—" value={draft.fiberG ?? ''} onChange={(e) => set({ fiberG: e.target.value.trim() === '' ? null : Math.min(300, Math.max(0, toNumber(e.target.value) ?? 0)) })} />
              <span className="text-[11.5px] text-ink-3">g</span>
            </span>
          </label>
        </div>
        {split.over ? (
          <p className="mt-2 text-[12.5px] leading-snug text-err" role="alert">
            Protein + fat ({formatEnergy(split.proteinKcal + split.fatKcal, units)}) exceeds total energy.
          </p>
        ) : null}

        {error ? <InlineError error={error} /> : null}
        <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
          <button type="button" className="btn btn-quiet btn-sm tactile w-full sm:w-auto" disabled={busy || belowFloor || split.over}
            onClick={() => coach.compose(`Review my daily targets of ${formatEnergy(draft.kcal, units)}, ${split.proteinG} g protein, ${split.carbG} g carbs, and ${split.fatG} g fat${draft.fiberG === null ? '' : `, with ${draft.fiberG} g fiber`}. Show me the proposal for approval.`, 'nutritionist')}>
            <IconSpark size={15} /> Ask Coach to review &amp; approve
          </button>
          <button type="button" className="btn btn-primary tactile w-full sm:w-auto" disabled={busy || belowFloor || split.over} onClick={() => void save()}>
            {busy ? <Loader2 size={15} className="animate-spin" /> : null} Save daily targets
          </button>
        </div>
      </div>
    </div>
  );
}

function Slider({
  label,
  readout,
  min,
  max,
  step,
  value,
  onChange,
  foot,
  className,
}: {
  label: string;
  readout: ReactNode;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
  foot: [string, string, string];
  className?: string;
}) {
  return (
    <div className={className}>
      <div className="flex items-center justify-between gap-3">
        <span className="label !mb-0">{label}</span>
        {readout}
      </div>
      <input className="range min-h-11" type="range" aria-label={label} min={min} max={max} step={step} value={value} style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      <div className="flex justify-between text-[10.5px] text-ink-3">
        <span className="num">{foot[0]}</span>
        <span>{foot[1]}</span>
        <span className="num">{foot[2]}</span>
      </div>
    </div>
  );
}

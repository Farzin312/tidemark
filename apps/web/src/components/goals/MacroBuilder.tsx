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
  { key: 'protein', label: 'Protein', color: 'var(--accent)', bgClass: 'bg-accent', ink: 'text-accent-ink' },
  { key: 'carb', label: 'Carbs', color: 'var(--coral)', bgClass: 'bg-coral', ink: 'text-coral-ink' },
  { key: 'fat', label: 'Fat', color: 'var(--gold)', bgClass: 'bg-gold', ink: 'text-gold-ink' },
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
 * Un-nested macro builder with Cobalt / Tangerine / Gold split bar + flat ring, crisp left-aligned inline-unit
 * inputs (`kcal`/`g`), linked sliders, clear `var(--attn)`/`var(--err)` safety notes, and Electric Cobalt save CTA.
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
  const [proteinText, setProteinText] = useState<string | null>(null);

  const split = splitForDraft(draft, current, weightKg);
  const belowFloor = Math.round(draft.kcal) <= ENERGY_FLOOR_KCAL;
  const veryLow = !belowFloor && draft.kcal <= 1200;
  const perKg = weightKg ? draft.proteinG / weightKg : null;
  const lowProtein = perKg !== null && perKg < 0.8;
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
    setProteinText(null);
    return true;
  };

  const R = 78;
  const C = 110;
  let cursor = 0;
  const arcs = PARTS.map((p) => {
    const pct = (kcals[p.key] / total) * 100;
    const sweep = (pct / 100) * 360;
    const from = cursor;
    cursor += sweep;
    return { ...p, from, to: cursor, sweep, pct };
  });

  return (
    <div className="grid items-start gap-8 @3xl/goals:grid-cols-[minmax(0,0.88fr)_minmax(0,1.12fr)]">
      {/* Left column: Macro visual (flat SVG ring + Cobalt/Tangerine/Gold split bar) */}
      <div className="flex min-w-0 flex-col items-center">
        <div className="relative w-full max-w-[228px]">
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
            <text
              x={C}
              y={C - 5}
              textAnchor="middle"
              fontSize={hover ? 30 : 34}
              fontWeight={600}
              fontFamily="var(--font-sans)"
              className="tabular-nums"
              fill="var(--ink)"
              style={{ letterSpacing: '-0.03em' }}
            >
              {hover ? `${grams[hover]} g` : fmt(energy(draft.kcal))}
            </text>
            <text x={C} y={C + 17} textAnchor="middle" fontSize={11} fontWeight={700} letterSpacing="0.11em" fill="var(--ink-3)">
              {hover ? `${PARTS.find((p) => p.key === hover)?.label.toUpperCase()} · ${Math.round((kcals[hover] / total) * 100)}%` : `${units.energy_unit.toUpperCase()} / DAY`}
            </text>
          </svg>
        </div>

        {/* Proportional Cobalt / Tangerine / Gold macro split bar */}
        <div className="mt-4 w-full" aria-label="Macro energy proportions">
          <div className="flex h-2.5 w-full gap-[2px] overflow-hidden rounded-[4px] bg-sunken">
            {arcs.map((a) =>
              a.pct > 0.5 ? (
                <div
                  key={a.key}
                  className={cx('h-full transition-opacity duration-150', a.bgClass)}
                  style={{ width: `${a.pct}%`, opacity: hover === null || hover === a.key ? 1 : 0.38 }}
                  onPointerEnter={() => setHover(a.key)}
                  onPointerLeave={() => setHover(null)}
                  title={`${a.label}: ${Math.round(a.pct)}%`}
                />
              ) : null,
            )}
          </div>
        </div>

        <ul className="mt-4 grid w-full grid-cols-3 divide-x divide-line border-t border-line pt-4">
          {PARTS.map((p) => (
            <li
              key={p.key}
              className={cx('min-w-0 px-2 py-1 text-center transition-colors', hover === p.key && 'bg-surface/65')}
              onPointerEnter={() => setHover(p.key)}
              onPointerLeave={() => setHover(null)}
            >
              <span className={cx('flex items-center justify-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.08em]', p.ink)}>
                <span aria-hidden className={cx('h-[3px] w-3 shrink-0 rounded-[1px]', p.bgClass)} />
                {p.label}
              </span>
              <span className="num num-display mt-1.5 block text-[20px] font-semibold leading-none text-ink">
                {grams[p.key]}
                <span className="ml-0.5 text-[12px] font-medium text-ink-3">g</span>
              </span>
              <span className="num mt-1 block text-[12px] text-ink-3">{Math.round((kcals[p.key] / total) * 100)}%</span>
            </li>
          ))}
        </ul>

        {current ? (
          <p className="mt-4 w-full border-t border-line pt-3 text-[12px] leading-snug text-ink-3">
            vs current:{' '}
            <span className="num text-ink-2">
              {signed(energy(draft.kcal - (current.energy_kcal ?? draft.kcal)))} {units.energy_unit} · P {signed(split.proteinG - (current.protein_g ?? split.proteinG))} · C {signed(split.carbG - (current.carbohydrate_g ?? split.carbG))} · F{' '}
              {signed(split.fatG - (current.fat_g ?? split.fatG))} g
            </span>
          </p>
        ) : null}
      </div>

      {/* Right column: Sliders & left-aligned inline-unit controls */}
      <div className="min-w-0 border-t border-line pt-6 @3xl/goals:border-l @3xl/goals:border-t-0 @3xl/goals:pl-8 @3xl/goals:pt-0">
        <div className="mb-5">
          <AiPrefill example={`Target ${Math.round(energy(2350))} ${units.energy_unit} & 180g protein`} onPlan={prefill} />
        </div>

        <Slider
          label="Total energy"
          readout={
            <InlineUnitInput
              ariaLabel={`Total energy in ${units.energy_unit}`}
              unit={units.energy_unit}
              invalid={belowFloor}
              widthClass="w-[108px]"
              value={kcalText ?? String(Math.round(energy(draft.kcal)))}
              onChange={(raw) => {
                setKcalText(raw);
                const n = toNumber(raw);
                if (n !== null && n >= 0 && n <= energy(10000)) set({ kcal: displayToKcal(n, units.energy_unit) });
              }}
              onBlur={() => setKcalText(null)}
            />
          }
          min={energy(ENERGY_FLOOR_KCAL)}
          max={energy(5000)}
          step={energy(25)}
          value={energy(Math.min(5000, Math.max(ENERGY_FLOOR_KCAL, draft.kcal)))}
          onChange={(v) => {
            setKcalText(null);
            set({ kcal: displayToKcal(v, units.energy_unit) });
          }}
          foot={[fmt(energy(ENERGY_FLOOR_KCAL)), `floor ${formatEnergy(ENERGY_FLOOR_KCAL, units)}`, fmt(energy(5000))]}
        />
        {belowFloor ? (
          <p className="mt-2 border-l-2 border-err pl-3 text-[12.5px] font-medium leading-snug text-err" role="alert">
            Energy target must be above {formatEnergy(ENERGY_FLOOR_KCAL, units)}.
          </p>
        ) : veryLow ? (
          <p className="mt-2 border-l-2 border-attn pl-3 text-[12.5px] font-medium leading-snug text-attn">
            Very low daily energy target — verify sustainability before saving.
          </p>
        ) : null}

        <Slider
          className="mt-5"
          label="Protein"
          readout={
            <span className="flex items-center gap-2.5">
              {perKg !== null ? <span className="num text-[12px] text-ink-3">{fmtTrim(perKg / massFactor, 2)} g/{proteinUnit}</span> : null}
              <InlineUnitInput
                ariaLabel="Protein in grams"
                unit="g"
                widthClass="w-[88px]"
                value={proteinText ?? String(split.proteinG)}
                onChange={(raw) => {
                  setProteinText(raw);
                  const n = toNumber(raw);
                  if (n !== null && n >= 0 && n <= 500) set({ proteinG: Math.round(n) });
                }}
                onBlur={() => setProteinText(null)}
              />
            </span>
          }
          min={weightKg ? 0.8 / massFactor : 40}
          max={weightKg ? 3 / massFactor : 300}
          step={weightKg ? 0.05 / massFactor : 5}
          value={weightKg ? Math.min(3, Math.max(0.8, perKg ?? 1.8)) / massFactor : Math.min(300, Math.max(40, draft.proteinG))}
          onChange={(v) => {
            setProteinText(null);
            set({ proteinG: weightKg ? Math.round(v * weightKg * massFactor) : v });
          }}
          foot={weightKg ? [fmtTrim(0.8 / massFactor, 2), `g/${proteinUnit} (${fmtTrim(weightKg * massFactor, 1)} ${proteinUnit})`, fmtTrim(3 / massFactor, 2)] : ['40 g', 'grams/day', '300 g']}
        />
        {lowProtein ? (
          <p className="mt-2 border-l-2 border-attn pl-3 text-[12.5px] font-medium leading-snug text-attn">
            Below 0.8 g/kg body weight — consider raising protein for recovery.
          </p>
        ) : null}

        <Slider
          className="mt-5"
          label="Fat"
          readout={
            <span className="num text-[13.5px] font-semibold text-ink">
              {fmtTrim(draft.fatPct, 1)}% <span className="font-normal text-ink-3">·</span> {split.fatG}{' '}
              <span className="text-[12px] font-medium text-ink-3">g</span>
            </span>
          }
          min={15}
          max={45}
          step={1}
          value={Math.min(45, Math.max(15, draft.fatPct))}
          onChange={(v) => set({ fatPct: v })}
          foot={['15%', 'of total energy', '45%']}
        />

        {/* Carbs remainder + optional fiber inline-unit input (open hairline row, zero nested box) */}
        <div className="mt-5 flex flex-wrap items-end justify-between gap-4 border-t border-line pt-4">
          <div>
            <p className="eyebrow">Carbs · remainder</p>
            <p className="num num-display mt-1.5 text-[24px] font-semibold leading-none text-ink">
              {split.carbG} <span className="text-[13px] font-medium text-ink-3">g</span>
            </p>
          </div>
          <label className="block">
            <span className="label">Fiber · optional</span>
            <InlineUnitInput
              ariaLabel="Fiber target in grams"
              unit="g"
              placeholder="—"
              widthClass="w-[92px]"
              value={draft.fiberG ?? ''}
              onChange={(raw) => set({ fiberG: raw.trim() === '' ? null : Math.min(300, Math.max(0, toNumber(raw) ?? 0)) })}
            />
          </label>
        </div>

        {split.over ? (
          <p className="mt-3 border-l-2 border-err pl-3 text-[12.5px] font-medium leading-snug text-err" role="alert">
            Protein + fat ({formatEnergy(split.proteinKcal + split.fatKcal, units)}) exceeds total energy.
          </p>
        ) : null}

        {error ? (
          <div className="mt-4">
            <InlineError error={error} />
          </div>
        ) : null}

        <div className="mt-5 flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
          <button
            type="button"
            className="btn btn-quiet btn-sm tactile w-full sm:w-auto"
            disabled={busy || belowFloor || split.over}
            onClick={() =>
              coach.compose(
                `Review my daily targets of ${formatEnergy(draft.kcal, units)}, ${split.proteinG} g protein, ${split.carbG} g carbs, and ${split.fatG} g fat${draft.fiberG === null ? '' : `, with ${draft.fiberG} g fiber`}. Show me the proposal for approval.`,
                'nutritionist',
              )
            }
          >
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

function InlineUnitInput({
  value,
  onChange,
  onBlur,
  unit,
  ariaLabel,
  placeholder,
  invalid = false,
  widthClass = 'w-[96px]',
}: {
  value: string | number;
  onChange: (value: string) => void;
  onBlur?: () => void;
  unit: string;
  ariaLabel: string;
  placeholder?: string;
  invalid?: boolean;
  widthClass?: string;
}) {
  return (
    <span
      className={cx(
        'inline-flex h-[36px] items-center rounded-[10px] border bg-elevated px-2.5 transition-colors focus-within:border-accent focus-within:shadow-[0_0_0_3px_color-mix(in_oklab,var(--accent)_18%,transparent)] sm:h-[34px]',
        invalid ? 'border-err' : 'border-line-strong',
        widthClass,
      )}
    >
      <input
        className="num min-w-0 flex-1 bg-transparent text-left text-[14px] font-semibold text-ink outline-none placeholder:text-ink-3"
        inputMode="numeric"
        aria-label={ariaLabel}
        aria-invalid={invalid}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
      />
      <span className="ml-1 shrink-0 select-none text-[12px] font-medium text-ink-3">{unit}</span>
    </span>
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
      <input
        className="range min-h-11"
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <div className="flex justify-between text-[11.5px] text-ink-3">
        <span className="num">{foot[0]}</span>
        <span>{foot[1]}</span>
        <span className="num">{foot[2]}</span>
      </div>
    </div>
  );
}

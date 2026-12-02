'use client';

import { useState, type KeyboardEvent } from 'react';
import { fmtTrim } from '../../lib/client/format';
import { BARS, e1rm, fromKg, loadPlates, plateLabel, platesFor, type BarKind, type Plate, type PlateUnit } from '../../lib/client/training-math';
import { IconBarbell } from '../ui/CadenceIcons';
import { Num } from '../ui/Num';
import { cx } from '../ui/kit';

const MAX_PER_SIDE = 10;
const SLEEVE_X = 214;
const CY = 62;
const FULL_H = 96;

// Large plates share a finish across the two racks. Smaller change plates use a neutral face.
const PLATE_TONES: Record<PlateUnit, Partial<Record<number, string>>> = {
  kg: { 25: 'coral', 20: 'accent', 15: 'gold', 10: 'violet', 5: 'cobalt' },
  lb: { 45: 'coral', 35: 'accent', 25: 'gold', 10: 'cobalt' },
};

function plateFinish(plate: Plate) {
  const tone = PLATE_TONES[plate.unit][plate.value];
  return tone
    ? { face: `var(--${tone}-ink)`, label: `var(--${tone}-soft)` }
    : { face: 'var(--ink-2)', label: 'var(--bg)' };
}

function totalOf(plates: readonly Plate[], bar: BarKind): number {
  return BARS[bar].kg + 2 * plates.reduce((s, p) => s + p.kg, 0);
}

/** Kilograms in the lifter's unit, rounded the way a loaded bar reads (`135`, `102.5`). */
function shown(kg: number, unit: PlateUnit): string {
  return fmtTrim(fromKg(kg, unit), unit === 'kg' ? 2 : 1);
}

/** `Plates · 135 lb`: the label of the button that opens the calculator for a barbell lift. */
export function plateButtonLabel(loadKg: number | null, unit: PlateUnit): string {
  return loadKg === null || !Number.isFinite(loadKg) || loadKg <= 0 ? 'Plates' : `Plates · ${shown(loadKg, unit)} ${unit}`;
}

/**
 * Barbell plate calculator, opened on demand for barbell-type lifts (or from the session Tools menu). The
 * rack follows the lifter's load unit: 25/20/15/10/5/2.5/1.25 kg or 45/35/25/10/5/2.5 lb, in theme-aware matte finishes. Tap a plate on the rack to slide a pair on; tap one on a sleeve to pull
 * that pair off.
 */
export function PlateLoader({
  loadKg,
  onLoadKg,
  bar,
  onBar,
  unit,
  reps,
}: {
  /** Target total on the bar, in kg. */
  loadKg: number | null;
  onLoadKg: (kg: number) => void;
  bar: BarKind;
  onBar: (bar: BarKind) => void;
  /** The lifter's load unit: picks the plate set and every label. */
  unit: PlateUnit;
  reps: number | null;
}) {
  const [manual, setManual] = useState<{ plates: Plate[]; bar: BarKind; unit: PlateUnit } | null>(null);
  const rack = platesFor(unit);
  const derived = loadPlates(loadKg ?? BARS[bar].kg, bar, unit);
  const manualValid = manual !== null && manual.bar === bar && manual.unit === unit && loadKg !== null && Math.abs(totalOf(manual.plates, bar) - loadKg) < 0.001;
  const plates = manualValid && manual ? manual.plates : derived.perSide;
  const total = totalOf(plates, bar);
  const counts = new Map<number, number>();
  for (const plate of plates) counts.set(plate.value, (counts.get(plate.value) ?? 0) + 1);
  const remainder = loadKg === null ? 0 : loadKg - total;
  const est = reps !== null && reps >= 1 ? e1rm(total, reps) : null;
  const other: PlateUnit = unit === 'kg' ? 'lb' : 'kg';

  const place = (next: Plate[]) => {
    const sorted = [...next].sort((a, b) => b.kg - a.kg);
    setManual({ plates: sorted, bar, unit });
    onLoadKg(Number(totalOf(sorted, bar).toFixed(6)));
  };
  const add = (plate: Plate) => {
    if (plates.length >= MAX_PER_SIDE) return;
    place([...plates, plate]);
  };
  const removeAt = (index: number) => place(plates.filter((_, i) => i !== index));

  let cursor = 0;
  const placed = plates.map((p, i) => {
    const x = cursor;
    cursor += p.w + 2;
    return { p, i, x };
  });

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <p className="eyebrow flex items-center gap-2"><IconBarbell size={20} tone="accent" /> On the bar</p>
          <p className="mt-1 flex items-baseline gap-1.5 text-ink">
            <span className="num kin text-[48px] leading-[0.9]">{shown(total, unit)}</span>
            <span className="text-[15px] font-medium text-ink-3">{unit}</span>
          </p>
          <p className="mt-1.5 text-[12.5px] text-ink-2">
            <span className="num">{shown(total, other)}</span> {other} · e1RM{' '}
            <Num value={est === null ? null : fromKg(est, unit)} decimals={1} unit={unit} estimated why={`Epley estimate at ${reps ?? '—'} reps (up to 12 reps).`} unknownTip="Enter 1–12 reps for e1RM" />
          </p>
        </div>
        <div role="radiogroup" aria-label="Bar" className="flex flex-wrap gap-1.5">
          {(Object.keys(BARS) as BarKind[]).map((b) => (
            <button
              key={b}
              type="button"
              role="radio"
              aria-checked={bar === b}
              data-on={bar === b}
              data-tone="quiet"
              className="pill num"
              onClick={() => {
                setManual(null);
                onBar(b);
              }}
            >
              {BARS[b].label}
            </button>
          ))}
        </div>
      </div>

      {/* the bar */}
      <svg viewBox="0 0 520 124" className="mt-4 block w-full rounded-xl bg-surface" role="group" aria-label={`Barbell loaded to ${shown(total, unit)} ${unit}. ${plates.length} plate${plates.length === 1 ? '' : 's'} per side.`}>
        <rect x={150} y={CY - 3.5} width={220} height={7} rx={2} fill="var(--ink-3)" />
        <rect x={10} y={CY - 6} width={140} height={12} rx={3} fill="var(--line-strong)" opacity={0.85} />
        <rect x={370} y={CY - 6} width={140} height={12} rx={3} fill="var(--line-strong)" opacity={0.85} />
        <rect x={142} y={CY - 13} width={9} height={26} rx={2} fill="var(--ink-2)" />
        <rect x={369} y={CY - 13} width={9} height={26} rx={2} fill="var(--ink-2)" />
        {[196, 214, 306, 324].map((x) => (
          <line key={x} x1={x} x2={x} y1={CY - 3.5} y2={CY + 3.5} stroke="var(--bg)" strokeWidth={1} opacity={0.5} />
        ))}
        {placed.map(({ p, i, x }) => {
          const h = FULL_H * p.h;
          const face = `${plateLabel(p)} ${p.unit}`;
          const finish = plateFinish(p);
          const onKey = (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Backspace' || e.key === 'Delete') {
              e.preventDefault();
              removeAt(i);
            }
          };
          return (
            <g key={`${i}-${p.value}`} className="plate-in" style={{ animationDelay: `${i * 22}ms`, animationDuration: '220ms' }}>
              <g role="button" tabIndex={0} aria-label={`Remove the ${face} pair`} onClick={() => removeAt(i)} onKeyDown={onKey} className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-[var(--ink)] [&:hover>rect]:brightness-110">
                <title>{`${face} · tap to remove`}</title>
                <rect x={SLEEVE_X + 166 + x} y={CY - h / 2} width={p.w} height={h} rx={3} fill={finish.face} stroke="var(--line-strong)" strokeWidth={1} />
                {p.w >= 14 ? (
                  <text
                    x={SLEEVE_X + 166 + x + p.w / 2}
                    y={CY}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize={9.5}
                    fontWeight={700}
                    fontFamily="var(--font-mono)"
                    fill={finish.label}
                    transform={`rotate(-90 ${SLEEVE_X + 166 + x + p.w / 2} ${CY})`}
                  >
                    {plateLabel(p)}
                  </text>
                ) : null}
              </g>
              <g aria-hidden onClick={() => removeAt(i)} className="cursor-pointer [&:hover>rect]:brightness-110">
                <rect x={140 - x - p.w} y={CY - h / 2} width={p.w} height={h} rx={3} fill={finish.face} stroke="var(--line-strong)" strokeWidth={1} />
              </g>
            </g>
          );
        })}
        {plates.length === 0 ? (
          <text x={260} y={CY + 32} textAnchor="middle" fontSize={12} fill="var(--ink-3)" fontFamily="var(--font-sans)">
            Empty bar. Tap a plate below.
          </text>
        ) : null}
      </svg>

      {/* the rack: every button keeps a 44×44px hit box */}
      <div className="mt-2 flex flex-wrap items-end justify-center gap-x-1.5 gap-y-2" role="group" aria-label={`Plate rack, ${unit}`}>
        {rack.map((p) => {
          const d = 30 + p.h * 22;
          const full = plates.length >= MAX_PER_SIDE;
          const face = `${plateLabel(p)} ${p.unit}`;
          const finish = plateFinish(p);
          return (
            <button
              key={`${p.unit}-${p.value}`}
              type="button"
              className="plate-btn flex min-h-[44px] min-w-[44px] flex-col items-center justify-end rounded-lg p-0.5 disabled:opacity-40"
              onClick={() => add(p)}
              disabled={full}
              aria-label={`Add a ${face} pair`}
              title={`+${face} per side`}
            >
              <span className="grid place-items-center rounded-full border border-line-strong" style={{ width: d, height: d, background: finish.face, color: finish.label }}>
                <span className="num text-[11px] font-bold">{plateLabel(p)}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3 text-[12.5px] text-ink-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5" role="group" aria-label="Remove a plate pair">
          <span>Per side</span>
          {counts.size === 0 && <span className="text-ink-3">empty</span>}
          {Array.from(counts, ([value, count]) => (
            <button key={value} type="button" className="pill num" aria-label={`Remove one ${value} ${unit} pair`}
              onClick={() => removeAt(plates.findIndex((p) => p.value === value))}>
              {count > 1 ? `${count} × ` : ''}{value} {unit} <span aria-hidden>−</span>
            </button>
          ))}
        </div>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          disabled={plates.length === 0}
          onClick={() => {
            setManual({ plates: [], bar, unit });
            onLoadKg(BARS[bar].kg);
          }}
        >
          Strip bar
        </button>
      </div>
      {Math.abs(remainder) > 0.001 ? (
        <p className={cx('mt-1.5 text-[12px] leading-snug', derived.belowBar ? 'text-ink-3' : 'text-attn')}>
          {derived.belowBar ? (
            <>Below the empty {BARS[bar].label} bar.</>
          ) : (
            <>
              Nearest loadable total is{' '}
              <span className="num">
                {shown(Math.abs(remainder), unit)} {unit}
              </span>{' '}
              under the target.
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}

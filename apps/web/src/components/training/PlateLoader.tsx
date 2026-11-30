'use client';

import { useState } from 'react';
import { fmtTrim } from '../../lib/client/format';
import { BARS, e1rm, fromKg, loadPlates, PLATES, type BarKind, type Plate } from '../../lib/client/training-math';
import { Num } from '../ui/Num';
import { cx } from '../ui/kit';

const MAX_PER_SIDE = 10;
const SLEEVE_X = 214;
const CY = 62;
const FULL_H = 96;

function totalOf(plates: readonly Plate[], bar: BarKind): number {
  return BARS[bar].kg + 2 * plates.reduce((s, p) => s + p.kg, 0);
}

/**
 * Interactive Barbell Plate Loader. Tap a plate on the rack to slide a pair onto the bar; tap a plate on a
 * sleeve to pull that pair off. The bar total, its lb equivalent and the e1RM at the current reps update live.
 */
export function PlateLoader({
  loadKg,
  onLoadKg,
  bar,
  onBar,
  reps,
}: {
  /** Target total on the bar, in kg. */
  loadKg: number | null;
  onLoadKg: (kg: number) => void;
  bar: BarKind;
  onBar: (bar: BarKind) => void;
  reps: number | null;
}) {
  // Plates the user placed by hand. Kept only while they still add up to the target; typing a new load re-derives.
  const [manual, setManual] = useState<{ plates: Plate[]; bar: BarKind } | null>(null);
  const derived = loadPlates(loadKg ?? BARS[bar].kg, bar);
  const manualValid = manual !== null && manual.bar === bar && loadKg !== null && Math.abs(totalOf(manual.plates, bar) - loadKg) < 0.001;
  const plates = manualValid && manual ? manual.plates : derived.perSide;
  const total = totalOf(plates, bar);
  const remainder = loadKg === null ? 0 : loadKg - total;
  const est = reps !== null && reps >= 1 ? e1rm(total, reps) : null;

  const place = (next: Plate[]) => {
    const sorted = [...next].sort((a, b) => b.kg - a.kg);
    setManual({ plates: sorted, bar });
    onLoadKg(Number(totalOf(sorted, bar).toFixed(3)));
  };
  const add = (plate: Plate) => {
    if (plates.length >= MAX_PER_SIDE) return;
    place([...plates, plate]);
  };
  const removeAt = (index: number) => place(plates.filter((_, i) => i !== index));

  // Geometry for one sleeve; the other is mirrored.
  let cursor = 0;
  const placed = plates.map((p, i) => {
    const x = cursor;
    cursor += p.w + 2;
    return { p, i, x };
  });

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="eyebrow">On the bar</p>
          <p className="kin mt-0.5 text-[58px] leading-[0.9] text-ink">
            <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmtTrim(total, 2)}</span>
            <span className="ml-1.5 text-[22px] text-ink-3">kg</span>
          </p>
          <p className="mt-1 text-[12.5px] text-ink-2">
            <span className="num">{fmtTrim(fromKg(total, 'lb'), 1)}</span> lb · e1RM{' '}
            <Num value={est} decimals={1} unit="kg" estimated why={`Epley estimate at ${reps ?? '—'} reps. Not computed above 12 reps.`} unknownTip="Enter reps (1–12) to estimate a one-rep max" />
          </p>
        </div>
        <div role="radiogroup" aria-label="Bar" className="flex gap-1.5">
          {(Object.keys(BARS) as BarKind[]).map((b) => (
            <button
              key={b}
              type="button"
              role="radio"
              aria-checked={bar === b}
              data-on={bar === b}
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
      <svg viewBox="0 0 520 124" className="mt-3 block w-full" role="group" aria-label={`Barbell loaded to ${fmtTrim(total, 2)} kilograms. ${plates.length} plates per side.`}>
        {/* shaft + sleeves */}
        <rect x={150} y={CY - 3.5} width={220} height={7} rx={2} fill="var(--ink-3)" />
        <rect x={10} y={CY - 6} width={140} height={12} rx={3} fill="var(--line-strong)" opacity={0.85} />
        <rect x={370} y={CY - 6} width={140} height={12} rx={3} fill="var(--line-strong)" opacity={0.85} />
        <rect x={142} y={CY - 13} width={9} height={26} rx={2} fill="var(--ink-2)" />
        <rect x={369} y={CY - 13} width={9} height={26} rx={2} fill="var(--ink-2)" />
        {/* knurl marks */}
        {[196, 214, 306, 324].map((x) => (
          <line key={x} x1={x} x2={x} y1={CY - 3.5} y2={CY + 3.5} stroke="var(--bg)" strokeWidth={1} opacity={0.5} />
        ))}
        {placed.map(({ p, i, x }) => {
          const h = FULL_H * p.h;
          const label = `Remove the ${p.kg} kg pair`;
          const onKey = (e: React.KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ' || e.key === 'Backspace' || e.key === 'Delete') {
              e.preventDefault();
              removeAt(i);
            }
          };
          return (
            <g key={`${i}-${p.kg}`} className="plate-in" style={{ animationDelay: `${i * 22}ms` }}>
              {/* right sleeve */}
              <g role="button" tabIndex={0} aria-label={label} onClick={() => removeAt(i)} onKeyDown={onKey} className="cursor-pointer outline-none [&:focus-visible>rect]:stroke-[var(--ink)] [&:hover>rect]:brightness-110">
                <title>{`${p.kg} kg · ${p.name} — tap to remove`}</title>
                <rect x={SLEEVE_X + 166 + x} y={CY - h / 2} width={p.w} height={h} rx={3} fill={p.color} stroke="rgb(0 0 0 / 0.35)" strokeWidth={1} />
                {p.w >= 12 ? (
                  <text x={SLEEVE_X + 166 + x + p.w / 2} y={CY} textAnchor="middle" dominantBaseline="central" fontSize={8.5} fontWeight={700} fontFamily="var(--font-mono)" fill={p.ink} transform={`rotate(-90 ${SLEEVE_X + 166 + x + p.w / 2} ${CY})`}>
                    {p.kg}
                  </text>
                ) : null}
              </g>
              {/* left sleeve (mirror) */}
              <g aria-hidden onClick={() => removeAt(i)} className="cursor-pointer [&:hover>rect]:brightness-110">
                <rect x={140 - x - p.w} y={CY - h / 2} width={p.w} height={h} rx={3} fill={p.color} stroke="rgb(0 0 0 / 0.35)" strokeWidth={1} />
              </g>
            </g>
          );
        })}
        {plates.length === 0 ? (
          <text x={260} y={CY + 30} textAnchor="middle" fontSize={11} fill="var(--ink-3)" fontFamily="var(--font-sans)">
            Empty bar — tap a plate below to load a pair
          </text>
        ) : null}
      </svg>

      {/* the rack */}
      <div className="mt-1 flex flex-wrap items-end justify-center gap-x-2 gap-y-2" role="group" aria-label="Plate rack">
        {PLATES.map((p) => {
          const d = 30 + p.h * 26;
          const full = plates.length >= MAX_PER_SIDE;
          return (
            <button key={p.kg} type="button" className="plate-btn flex flex-col items-center gap-1 disabled:opacity-40" onClick={() => add(p)} disabled={full} aria-label={`Add a ${p.kg} kg pair (${p.name})`} title={`+ ${p.kg} kg per side`}>
              <span className="grid place-items-center rounded-full border border-black/30 shadow-[inset_0_0_0_5px_rgb(0_0_0/0.14)]" style={{ width: d, height: d, background: p.color, color: p.ink }}>
                <span className="num text-[11px] font-bold">{p.kg}</span>
              </span>
              <span className="text-[9.5px] font-bold uppercase tracking-[0.08em] text-ink-3">{p.name}</span>
            </button>
          );
        })}
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-2.5 text-[12px] text-ink-2">
        <p className="min-w-0">
          Per side:{' '}
          {plates.length > 0 ? (
            <span className="num text-ink">{summarise(plates)}</span>
          ) : (
            <span className="text-ink-3">nothing</span>
          )}
        </p>
        <button
          type="button"
          className="btn btn-quiet btn-sm"
          disabled={plates.length === 0}
          onClick={() => {
            setManual({ plates: [], bar });
            onLoadKg(BARS[bar].kg);
          }}
        >
          Strip the bar
        </button>
      </div>
      {Math.abs(remainder) > 0.001 ? (
        <p className={cx('mt-1.5 text-[11.5px] leading-snug', derived.belowBar ? 'text-ink-3' : 'text-attn')}>
          {derived.belowBar ? (
            <>The target is lighter than the empty {BARS[bar].label} bar.</>
          ) : (
            <>
              <span className="num">{fmtTrim(Math.abs(remainder), 2)} kg</span> can&apos;t be made with 1.25 kg plates — the bar shows the nearest load below.
            </>
          )}
        </p>
      ) : null}
    </div>
  );
}

function summarise(plates: readonly Plate[]): string {
  const counts = new Map<number, number>();
  for (const p of plates) counts.set(p.kg, (counts.get(p.kg) ?? 0) + 1);
  return [...counts.entries()].map(([kg, n]) => (n > 1 ? `${n}×${kg}` : `${kg}`)).join(' + ');
}

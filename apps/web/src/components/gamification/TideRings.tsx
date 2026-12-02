'use client';

import { Beef, Check, Crown, Droplets, Dumbbell, Flame } from 'lucide-react';
import type { TideRingsSummaryDto } from '../../lib/client/api';
import { formatEnergy, formatFluid, useUnits, type Units } from '../../lib/client/units';
import { cx, Skeleton } from '../ui/kit';

const PILLARS = [
  { key: 'fuel', label: 'Fuel', color: 'var(--coral)', icon: Flame, radius: 91 },
  { key: 'protein', label: 'Protein', color: 'var(--accent)', icon: Beef, radius: 78 },
  { key: 'move', label: 'Move', color: 'var(--gold)', icon: Dumbbell, radius: 65 },
  { key: 'hydrate', label: 'Hydrate', color: 'var(--cobalt)', icon: Droplets, radius: 52 },
] as const;

type Pillar = typeof PILLARS[number]['key'];

function amount(key: Pillar, value: number, units: Units, withUnit: boolean) {
  if (key === 'fuel') return formatEnergy(value, units, { unit: withUnit });
  if (key === 'hydrate') return formatFluid(value, units, { unit: withUnit });
  const quantity = String(Math.round(value));
  if (!withUnit) return quantity;
  if (key === 'protein') return quantity + ' g';
  return quantity + (value === 1 ? ' session' : ' sessions');
}

function RingReadout({ pillar, ring, units }: { pillar: Pillar; ring: TideRingsSummaryDto[Pillar]; units: Units }) {
  if (ring.target === null) return <>Set target</>;
  if ((pillar === 'fuel' || pillar === 'hydrate') && !units.ready) return <Skeleton className="h-3 w-20" />;
  const value = ring.progress === null || ring.value === null ? '—' : amount(pillar, ring.value, units, false);
  return <>{value} / {amount(pillar, ring.target, units, true)}</>;
}

export function TideRings({ rings, compact = false }: { rings: TideRingsSummaryDto; compact?: boolean }) {
  const units = useUnits();
  return (
    <figure className="@container/rings min-w-0">
      <figcaption className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold text-ink">Daily Tide Rings</span>
        {rings.perfect_day && <span className="inline-flex items-center gap-1 rounded-md bg-[var(--gold-soft)] px-2 py-1 text-xs font-semibold text-ink"><Crown size={13} aria-hidden />Perfect Tide!</span>}
      </figcaption>
      <div className="mt-3 grid items-center justify-items-center gap-3 @min-[19rem]/rings:grid-cols-[minmax(0,.95fr)_minmax(0,1.05fr)]">
        <svg viewBox="0 0 200 200" role="img" aria-label={`${rings.rings_closed} of 4 rings closed`} className={cx('aspect-square w-full', compact ? 'max-w-[154px]' : 'max-w-[220px]')}>
          {PILLARS.map(({ key, color, radius }) => {
            const ring = rings[key];
            const fraction = ring.closed ? 1 : ring.progress ?? 0;
            return (
              <g key={key} transform="rotate(-90 100 100)" fill="none" strokeWidth="9">
                <circle cx="100" cy="100" r={radius} stroke="var(--line)" strokeDasharray={ring.progress === null ? '4 4' : undefined} />
                <circle cx="100" cy="100" r={radius} pathLength="100" stroke={color} strokeLinecap="round"
                  strokeDasharray="100 100" strokeDashoffset={100 * (1 - fraction)} visibility={fraction > 0 ? 'visible' : 'hidden'}
                  className="motion-safe:transition-[stroke-dashoffset] motion-safe:duration-700 motion-safe:ease-out" />
              </g>
            );
          })}
          <Crown x={89} y={66} width={22} height={22} color={rings.perfect_day ? 'var(--gold)' : 'var(--ink-2)'} aria-hidden />
          <text x="100" y="116" textAnchor="middle" className="num kin" fontSize="36" fill="var(--ink)">{rings.rings_closed}/4</text>
          <text x="100" y="131" textAnchor="middle" fontSize="9" fontWeight="650" letterSpacing="1.4" fill="var(--ink-2)">CLOSED</text>
        </svg>
        <ul className="grid w-full grid-cols-2 gap-x-3 gap-y-3 @min-[19rem]/rings:grid-cols-1">
          {PILLARS.map(({ key, label, color, icon: Icon }) => (
            <li key={key} className="flex min-w-0 items-start gap-2">
              <Icon size={17} strokeWidth={2.2} aria-hidden style={{ color }} className="mt-0.5 shrink-0" />
              <div className="min-w-0">
                <span className="flex items-center gap-1 text-xs font-semibold text-ink">
                  {label}{rings[key].closed && <Check size={12} aria-label="Closed" role="img" />}
                </span>
                <span className="num block text-[11px] leading-snug text-ink-2"><RingReadout pillar={key} ring={rings[key]} units={units} /></span>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </figure>
  );
}

import { arcPath, polar } from '../../lib/client/geometry';

export interface WheelDay {
  position: number;
  name: string;
  focus?: string | null;
}

/**
 * Training Cycle Wheel: one arc per session in the rotation (e.g. 6 sessions over a 14-day span).
 * The rotation is sequence-based, so the wheel has no "missed" state — the next arc is simply next.
 */
export function CycleWheel({
  days,
  next,
  size = 220,
  center,
  onPick,
  picked,
}: {
  days: readonly WheelDay[];
  /** 1-based position of the next session; null when there is no plan. */
  next: number | null;
  size?: number;
  center?: React.ReactNode;
  onPick?: (position: number) => void;
  picked?: number | null;
}) {
  const n = days.length;
  const c = 110;
  const r = 88;
  const gap = n > 1 ? 5 : 0;
  const step = 360 / Math.max(1, n);
  return (
    <div className="relative mx-auto" style={{ width: size, maxWidth: '100%' }}>
      <svg viewBox="0 0 220 220" className="block w-full" role="img" aria-label={n === 0 ? 'No rotation set up' : `Rotation of ${n} sessions${next ? `, session ${next} is next` : ''}`}>
        {n === 0 ? <circle cx={c} cy={c} r={r} fill="none" stroke="var(--line-strong)" strokeWidth={14} strokeDasharray="2 8" /> : null}
        {days.map((d, i) => {
          const start = i * step + gap / 2;
          const end = (i + 1) * step - gap / 2;
          const done = next !== null && d.position < next;
          const isNext = next !== null && d.position === next;
          const isPicked = picked === d.position;
          const mid = polar(c, c, r, (start + end) / 2);
          const lab = polar(c, c, r - 23, (start + end) / 2);
          return (
            <g key={d.position} onClick={onPick ? () => onPick(d.position) : undefined} style={onPick ? { cursor: 'pointer' } : undefined}>
              <title>{`${d.position}. ${d.name}${d.focus ? ` — ${d.focus}` : ''}${isNext ? ' (next)' : done ? ' (done this cycle)' : ''}`}</title>
              <path d={arcPath(c, c, r, start, end)} fill="none" stroke="var(--line)" strokeWidth={isPicked ? 20 : 15} strokeLinecap="butt" />
              {done ? <path d={arcPath(c, c, r, start, end)} fill="none" stroke="var(--ink)" strokeWidth={15} opacity={0.82} /> : null}
              {isNext ? <path className="arc" d={arcPath(c, c, r, start, end)} fill="none" stroke="var(--accent)" strokeWidth={isPicked ? 20 : 15} /> : null}
              {isNext ? <circle cx={mid.x} cy={mid.y} r={3.2} fill="var(--on-accent)" /> : null}
              <text x={lab.x} y={lab.y} textAnchor="middle" dominantBaseline="central" fontSize={11} fontFamily="var(--font-mono)" fill={isNext ? 'var(--accent-ink)' : 'var(--ink-3)'} fontWeight={isNext ? 700 : 500}>
                {d.position}
              </text>
            </g>
          );
        })}
      </svg>
      {center ? <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center px-12 text-center">{center}</div> : null}
    </div>
  );
}

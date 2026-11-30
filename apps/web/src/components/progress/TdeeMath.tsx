'use client';

import type { ReactNode } from 'react';
import type { ProgressOverviewDto } from '../../lib/client/api';
import { addDays, fmt, fmtDate, signed } from '../../lib/client/format';
import { Num } from '../ui/Num';
import { cx, EmptyState, Meter } from '../ui/kit';

type Tdee = NonNullable<ProgressOverviewDto['tdee']>;

const METHOD: Record<Tdee['method'], { label: string; note: string }> = {
  cold_start_mifflin: { label: 'Cold start', note: 'Formula only (Mifflin-St Jeor × activity). No energy-balance window has qualified yet.' },
  blended: { label: 'Blended', note: 'The formula prior, nudged toward what your diary and scale imply.' },
  energy_balance: { label: 'Energy balance', note: 'Driven by your own intake and weight trend.' },
};

/** Trims the server's long decimals for reading; the numbers themselves are untouched. */
const tidy = (line: string) => line.replace(/-?\d+\.\d{3,}/g, (m) => String(Number(Number(m).toFixed(2))));

/**
 * "Show your math": mean intake → weight slope × 7700 → candidate → damping → updated estimate.
 * Position on the kcal axis encodes each level (the axis is cropped, so length would mislead); the two thick
 * segments are the adjustments. Every number comes from the server's own estimate — nothing is recomputed here
 * beyond the differences between its published values.
 */
export function TdeeMath({ tdee, weight, warnings }: { tdee: ProgressOverviewDto['tdee']; weight: ProgressOverviewDto['weight']; warnings: ProgressOverviewDto['warnings'] }) {
  if (!tdee) {
    return (
      <EmptyState title="No expenditure estimate yet">
        It needs your height, age and sex in Settings for a starting point, then sharpens with reviewed diary days and regular weigh-ins.
      </EmptyState>
    );
  }

  const windows = tdee.windows ?? [];
  const latest = windows[windows.length - 1] ?? null;
  const before = windows.length > 1 ? (windows[windows.length - 2]?.updated_kcal ?? null) : (tdee.prior_kcal ?? null);
  const intake = tdee.mean_intake_kcal ?? null;
  const candidate = latest?.candidate_kcal ?? null;
  const updated = tdee.estimate_kcal;
  const slope = weight.rate_per_week;
  const hasLadder = intake !== null && candidate !== null && before !== null && latest !== null;
  const damping = hasLadder && candidate !== before ? (updated - before) / (candidate - before) : null;

  const points = [intake, candidate, before, updated, tdee.ci95_low ?? null, tdee.ci95_high ?? null].filter((v): v is number => v !== null);
  const rawLo = Math.min(...points);
  const rawHi = Math.max(...points);
  const padK = Math.max(60, (rawHi - rawLo) * 0.12);
  const lo = Math.floor((rawLo - padK) / 50) * 50;
  const hi = Math.ceil((rawHi + padK) / 50) * 50;
  const pct = (v: number) => ((v - lo) / (hi - lo)) * 100;

  const excluded = tdee.excluded_days ?? [];
  const windowDays = tdee.window_days ?? null;
  const usable = windowDays !== null ? Math.max(0, windowDays - excluded.length) : null;
  const weighIns =
    latest && windowDays !== null
      ? new Set(weight.observations.filter((o) => o.local_date > addDays(latest.end_date, -windowDays) && o.local_date <= latest.end_date && !o.excluded_from_trend).map((o) => o.local_date)).size
      : null;
  const method = METHOD[tdee.method];

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <div className="panel px-4 py-5 sm:px-6 lg:col-span-8">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <p className="eyebrow">Estimated daily expenditure</p>
            <p className="mt-1 text-[44px] font-semibold leading-none text-ink">
              <Num value={updated} unit="kcal / day" estimated why="A model output from your intake and weight trend — not a measurement" />
            </p>
            {tdee.ci95_low !== undefined && tdee.ci95_high !== undefined ? (
              <p className="num mt-2 text-[12px] text-ink-3">
                95 % {fmt(tdee.ci95_low)} – {fmt(tdee.ci95_high)} kcal
              </p>
            ) : null}
          </div>
          <span className="chip chip-accent" data-tip={method.note}>
            {method.label}
          </span>
        </div>

        {hasLadder && intake !== null && candidate !== null && before !== null ? (
          <div className="mt-6">
            <div className="relative">
              {/* axis */}
              <div className="mb-1 grid grid-cols-[minmax(104px,190px)_1fr_64px] gap-3 text-[10.5px] text-ink-3">
                <span />
                <span className="num flex justify-between">
                  <span>{fmt(lo)}</span>
                  <span>{fmt(Math.round((lo + hi) / 2))}</span>
                  <span>{fmt(hi)} kcal</span>
                </span>
                <span />
              </div>
              <ol className="space-y-0.5">
                <Row label="Mean intake" sub={windowDays !== null ? `${usable ?? '—'} usable of ${windowDays} diary days` : 'over the window'} value={intake}>
                  <Dot at={pct(intake)} />
                </Row>
                <Row
                  label="Weight slope × 7700"
                  sub={slope ? `${signed(slope.value, 2)} ${slope.unit || 'kg/week'} ÷ 7 × 7700 kcal/kg` : 'Stored or released body energy per day'}
                  value={candidate - intake}
                  delta
                >
                  <Segment from={pct(intake)} to={pct(candidate)} tone="cobalt" />
                </Row>
                <Row label="Candidate" sub="What this window alone implies" value={candidate}>
                  <Dot at={pct(candidate)} tone="cobalt" />
                </Row>
                <Row label={windows.length > 1 ? 'Previous estimate' : 'Prior'} sub={windows.length > 1 ? 'Where the estimate stood before this window' : 'Mifflin-St Jeor × activity factor'} value={before}>
                  <Dot at={pct(before)} />
                </Row>
                <Row
                  label="Damping"
                  sub={latest?.held ? 'Held — this window did not qualify' : damping !== null ? `Move ${fmt(damping * 100)} % of the way to the candidate` : 'Candidate equals the previous estimate'}
                  value={updated - before}
                  delta
                >
                  <Segment from={pct(before)} to={pct(updated)} tone="accent" />
                </Row>
                <Row label="Updated estimate" sub={latest ? `Window ending ${fmtDate(latest.end_date)}` : undefined} value={updated} strong>
                  {tdee.ci95_low !== undefined && tdee.ci95_high !== undefined ? <Whisker from={pct(tdee.ci95_low)} to={pct(tdee.ci95_high)} /> : null}
                  <Dot at={pct(updated)} tone="accent" big />
                </Row>
              </ol>
            </div>
            <p className="mt-4 text-[12px] leading-snug text-ink-3">
              Dots are levels on a cropped kcal axis; thick bars are the two adjustments. Losing weight while eating {fmt(intake)} kcal means you spent more than you ate — that gap is the first bar. Damping keeps one odd
              fortnight from swinging the estimate.
            </p>
          </div>
        ) : (
          <p className="mt-5 rounded-xl border border-dashed border-line-strong px-4 py-3 text-[13px] leading-snug text-ink-2">
            {method.note} The step-by-step breakdown appears once a window has enough reviewed diary days and weigh-ins to produce a candidate.
          </p>
        )}

        {tdee.math && tdee.math.length > 0 ? (
          <details className="mt-5 border-t border-line pt-3">
            <summary className="cursor-pointer text-[12.5px] font-semibold text-ink-2">The server&apos;s own working · {tdee.math.length} steps</summary>
            <ol className="mt-3 space-y-1.5">
              {tdee.math.map((line, i) => (
                <li key={i} className="flex gap-2.5 text-[12px] leading-snug text-ink-2">
                  <span className="idx shrink-0">{String(i + 1).padStart(2, '0')}</span>
                  <span className="num break-words">{tidy(line)}</span>
                </li>
              ))}
            </ol>
          </details>
        ) : null}
      </div>

      <aside className="space-y-5 lg:col-span-4">
        <div className="panel px-5 py-5">
          <p className="eyebrow">Is there enough data?</p>
          <div className="mt-4 space-y-4">
            <Gauge label="Usable diary days" value={usable} max={windowDays} hint="Reviewed, complete days count in full; partial days count by coverage" />
            <Gauge label="Days with a weigh-in" value={weighIns} max={windowDays} hint="More readings tighten the slope" />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4">
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Window</dt>
              <dd className="mt-0.5 text-[17px] font-semibold text-ink">
                <Num value={windowDays} unit="days" unknownTip="No energy-balance window yet" />
              </dd>
            </div>
            <div>
              <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Updates applied</dt>
              <dd className="mt-0.5 text-[17px] font-semibold text-ink">
                <Num value={tdee.updates_applied ?? null} unknownTip="Not reported by this instance" />
              </dd>
            </div>
          </dl>
          {warnings.length > 0 ? (
            <ul className="mt-4 space-y-1.5 border-t border-line pt-3">
              {warnings.map((w) => (
                <li key={w.code} className="text-[12px] leading-snug text-attn">
                  {w.message}
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {excluded.length > 0 ? (
          <div className="panel px-5 py-4">
            <p className="eyebrow">
              Days left out · <span className="num">{excluded.length}</span>
            </p>
            <ul className="mt-2.5 space-y-1.5">
              {excluded.map((d, i) => {
                const date = typeof d.date === 'string' ? d.date : null;
                const reason = typeof d.reason === 'string' ? d.reason : 'excluded';
                return (
                  <li key={date ?? i} className="flex items-baseline justify-between gap-3 text-[12.5px]">
                    <span className="num text-ink">{date ? fmtDate(date) : '—'}</span>
                    <span className="text-right text-ink-3">{reason}</span>
                  </li>
                );
              })}
            </ul>
            <p className="mt-3 text-[11.5px] leading-snug text-ink-3">Excluded rather than counted as low-calorie days — an unreviewed day is unknown, not zero.</p>
          </div>
        ) : null}

        {windows.length > 1 ? (
          <div className="panel px-5 py-4">
            <p className="eyebrow">Window history</p>
            <ul className="mt-2.5 space-y-1.5">
              {[...windows].reverse().map((w) => (
                <li key={w.end_date} className="flex items-baseline justify-between gap-3 text-[12.5px]">
                  <span className="num text-ink">{fmtDate(w.end_date, { weekday: false })}</span>
                  <span className="text-right text-ink-3">{w.held ? `held${w.reasons[0] ? ` · ${w.reasons[0]}` : ''}` : <span className="num text-ink-2">{fmt(w.updated_kcal)} kcal</span>}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </aside>
    </div>
  );
}

function Row({ label, sub, value, delta = false, strong = false, children }: { label: string; sub?: string; value: number; delta?: boolean; strong?: boolean; children: ReactNode }) {
  return (
    <li className={cx('grid grid-cols-[minmax(104px,190px)_1fr_64px] items-center gap-3 rounded-lg py-1.5', strong && 'bg-accent-soft/40')}>
      <div className="min-w-0 pl-1">
        <p className={cx('text-[13px] leading-tight', strong ? 'font-bold text-ink' : delta ? 'font-medium text-ink-2' : 'font-semibold text-ink')}>{label}</p>
        {sub ? <p className="mt-0.5 text-[11px] leading-tight text-ink-3">{sub}</p> : null}
      </div>
      <div className="relative h-7">
        <span className="absolute inset-x-0 top-1/2 h-px bg-line" aria-hidden />
        {children}
      </div>
      <p className={cx('num pr-1 text-right text-[13.5px]', strong ? 'font-bold text-ink' : delta ? 'text-ink-2' : 'font-semibold text-ink')}>{delta ? signed(value) : fmt(value)}</p>
    </li>
  );
}

function Dot({ at, tone = 'ink', big = false }: { at: number; tone?: 'ink' | 'cobalt' | 'accent'; big?: boolean }) {
  const color = tone === 'accent' ? 'var(--accent)' : tone === 'cobalt' ? 'var(--cobalt)' : 'var(--ink)';
  const size = big ? 16 : 11;
  return <span className="pop absolute top-1/2 rounded-full border-2 border-bg" style={{ left: `${at}%`, width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2, background: color }} aria-hidden />;
}

function Segment({ from, to, tone }: { from: number; to: number; tone: 'cobalt' | 'accent' }) {
  const left = Math.min(from, to);
  const width = Math.max(0.6, Math.abs(to - from));
  const color = tone === 'accent' ? 'var(--accent)' : 'var(--cobalt)';
  return (
    <span className="absolute top-1/2 -mt-[5px] flex h-[10px] items-center rounded-full transition-[left,width] duration-500" style={{ left: `${left}%`, width: `${width}%`, background: color, opacity: 0.85 }} aria-hidden>
      {/* arrowhead on the destination end */}
      <span className="absolute h-0 w-0 border-y-[7px] border-y-transparent" style={to >= from ? { right: -6, borderLeft: `8px solid ${color}` } : { left: -6, borderRight: `8px solid ${color}` }} />
    </span>
  );
}

function Whisker({ from, to }: { from: number; to: number }) {
  return <span className="absolute top-1/2 -mt-[9px] h-[18px] rounded-full bg-accent/20" style={{ left: `${Math.min(from, to)}%`, width: `${Math.abs(to - from)}%` }} title="95 % interval" aria-hidden />;
}

function Gauge({ label, value, max, hint }: { label: string; value: number | null; max: number | null; hint: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[12.5px] font-semibold text-ink">{label}</span>
        <span className="num text-[13px] text-ink-2">
          {value ?? '—'}
          <span className="text-ink-3"> / {max ?? '—'}</span>
        </span>
      </div>
      <Meter value={value} max={max} tone="ink" height={5} label={label} />
      <p className="mt-1 text-[11px] leading-snug text-ink-3">{hint}</p>
    </div>
  );
}

'use client';

import type { ReactNode } from 'react';
import type { ProgressOverviewDto } from '../../lib/client/api';
import { useUnits, kcalToDisplay, formatEnergy, kgToDisplay, displayToKg, weightDeltaUnit } from '../../lib/client/units';
import { addDays, fmt, fmtDate, signed } from '../../lib/client/format';
import { TideMascot } from '../mascot/TideMascot';
import { Num } from '../ui/Num';
import { cx, EmptyState, Meter } from '../ui/kit';

type Tdee = NonNullable<ProgressOverviewDto['tdee']>;

const METHOD: Record<Tdee['method'], { label: string; note: string }> = {
  cold_start_mifflin: { label: 'Cold start', note: 'Mifflin-St Jeor × activity factor.' },
  blended: { label: 'Blended', note: 'Formula prior blended with your diary and scale data.' },
  energy_balance: { label: 'Energy balance', note: 'Driven by your intake and weight trend.' },
};

/** Trims long server decimals for display; underlying numbers are untouched. */
const tidy = (line: string) => line.replace(/-?\d+\.\d{3,}/g, (m) => String(Number(Number(m).toFixed(2))));

/**
 * Adaptive expenditure readout & step-by-step equation ladder.
 * Open hairline layout with calm 3-level typography hierarchy (hero → step values → supporting captions).
 */
export function TdeeMath({ tdee, weight, warnings }: { tdee: ProgressOverviewDto['tdee']; weight: ProgressOverviewDto['weight']; warnings: ProgressOverviewDto['warnings'] }) {
  const units = useUnits();
  const energy = (kcal: number) => kcalToDisplay(kcal, units.energy_unit);
  const rateUnit = weightDeltaUnit(units);

  if (!tdee) {
    return (
      <EmptyState title="No expenditure estimate yet" art={<TideMascot stage="steady" mood="idle" size={88} />}>
        Add height, age, and sex in Settings or complete Setup Studio for a Day-1 Mifflin-St Jeor estimate.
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
  const padK = Math.max(60, (rawHi - rawLo) * 0.14);
  const lo = Math.floor((rawLo - padK) / 50) * 50;
  const hi = Math.ceil((rawHi + padK) / 50) * 50;
  const pct = (v: number) => Math.max(2, Math.min(98, ((v - lo) / (hi - lo)) * 100));

  const excluded = tdee.excluded_days ?? [];
  const windowDays = tdee.window_days ?? null;
  const usable = windowDays !== null ? Math.max(0, windowDays - excluded.length) : null;
  const weighIns =
    latest && windowDays !== null
      ? new Set(weight.observations.filter((o) => o.local_date > addDays(latest.end_date, -windowDays) && o.local_date <= latest.end_date && !o.excluded_from_trend).map((o) => o.local_date)).size
      : null;
  const method = METHOD[tdee.method];

  return (
    <div className="grid items-start gap-8 @3xl/progress:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
      <div className="min-w-0">
        {/* Level 1: Hero expenditure readout */}
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-line pb-5">
          <div className="min-w-0">
            <p className="eyebrow">Estimated daily expenditure</p>
            <p className="mt-2 text-[32px] font-semibold leading-none text-ink sm:text-[38px]">
              <Num
                value={energy(updated)}
                className="num-display"
                unit={`${units.energy_unit}/day`}
                estimated
                why="Adaptive estimate from intake and weight trend"
              />
            </p>
            {tdee.ci95_low !== undefined && tdee.ci95_high !== undefined ? (
              <p className="num mt-2 text-[13px] text-ink-2">
                95% CI · {fmt(energy(tdee.ci95_low))} – {formatEnergy(tdee.ci95_high, units)}
              </p>
            ) : null}
          </div>
          <span className="chip chip-accent" data-tip={method.note} data-tip-align="right">
            {method.label}
          </span>
        </div>

        {/* Level 2: Equation ladder */}
        {hasLadder && intake !== null && candidate !== null && before !== null ? (
          <div className="mt-5">
            <ul className="mb-4 flex flex-wrap gap-x-5 gap-y-1.5 text-[12px] text-ink-3">
              <li className="flex items-center gap-1.5">
                <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-coral" aria-hidden /> Intake
              </li>
              <li className="flex items-center gap-1.5">
                <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-cobalt" aria-hidden /> Window candidate
              </li>
              <li className="flex items-center gap-1.5">
                <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-accent" aria-hidden /> Updated TDEE
              </li>
              <li className="flex items-center gap-1.5">
                <span className="h-[3px] w-3 shrink-0 rounded-[1px] bg-gold/65" aria-hidden /> 95% CI
              </li>
            </ul>

            <div className="mb-2 flex justify-between px-1 text-[12px] text-ink-3 sm:grid sm:grid-cols-[minmax(156px,204px)_1fr_108px] sm:gap-4 sm:px-0">
              <span className="hidden sm:block" />
              <span className="num flex w-full justify-between">
                <span>{fmt(energy(lo))}</span>
                <span>{fmt(energy((lo + hi) / 2))}</span>
                <span>{formatEnergy(hi, units)}</span>
              </span>
              <span className="hidden sm:block" />
            </div>

            <ol className="divide-y divide-line border-t border-line">
              <Row label="Mean intake" sub={windowDays !== null ? `${usable ?? '—'} of ${windowDays} usable days` : undefined} value={energy(intake)}>
                <Tick at={pct(intake)} tone="coral" />
              </Row>
              <Row
                label="Weight trend shift"
                sub={slope ? `${signed(kgToDisplay(displayToKg(slope.value, weight.unit), rateUnit), 2)} ${rateUnit}/wk` : 'Stored or released energy/day'}
                value={energy(candidate - intake)}
                delta
              >
                <Segment from={pct(intake)} to={pct(candidate)} tone="cobalt" />
              </Row>
              <Row label="Window candidate" sub="This window alone" value={energy(candidate)}>
                <Tick at={pct(candidate)} tone="cobalt" />
              </Row>
              <Row label={windows.length > 1 ? 'Previous TDEE' : 'Starting prior'} sub={windows.length > 1 ? 'Before this window' : 'Mifflin-St Jeor baseline'} value={energy(before)}>
                <Tick at={pct(before)} tone="ink" />
              </Row>
              <Row
                label="Damped update"
                sub={latest?.held ? 'Held' : damping !== null ? `${fmt(damping * 100)}% step` : 'Unchanged'}
                value={energy(updated - before)}
                delta
              >
                <Segment from={pct(before)} to={pct(updated)} tone="accent" />
              </Row>
              <Row label="Updated TDEE" sub={latest ? `Ending ${fmtDate(latest.end_date, { weekday: false })}` : undefined} value={energy(updated)} strong>
                {tdee.ci95_low !== undefined && tdee.ci95_high !== undefined ? <Whisker from={pct(tdee.ci95_low)} to={pct(tdee.ci95_high)} /> : null}
                <Tick at={pct(updated)} tone="accent" big />
              </Row>
            </ol>
          </div>
        ) : (
          <p className="mt-5 border-l-2 border-accent pl-4 text-[13.5px] leading-relaxed text-ink-2">
            {method.note} The step-by-step equation ladder appears once enough diary and scale days qualify.
          </p>
        )}

        {/* Level 3: Calculation trace */}
        {tdee.math && tdee.math.length > 0 ? (
          <details className="mt-6 border-t border-line pt-4">
            <summary className="flex min-h-11 cursor-pointer items-center justify-between text-[13px] font-semibold text-ink-2">
              <span>Calculation steps (kg, cm, kcal)</span>
              <span className="num text-[12px] text-ink-3">{tdee.math.length} steps</span>
            </summary>
            <ol className="mt-3 divide-y divide-line border-t border-line">
              {tdee.math.map((line, i) => (
                <li key={i} className="flex gap-3 py-2.5 text-[13px] leading-snug text-ink-2">
                  <span className="num w-6 shrink-0 text-[12px] font-semibold text-accent-ink">{String(i + 1).padStart(2, '0')}</span>
                  <span className="num min-w-0 break-words">{tidy(line)}</span>
                </li>
              ))}
            </ol>
          </details>
        ) : null}
      </div>

      {/* Hairline-separated sufficiency rail (frameless, zero nested cards) */}
      <aside className="min-w-0 space-y-5 border-t border-line pt-6 @3xl/progress:border-l @3xl/progress:border-t-0 @3xl/progress:pl-7 @3xl/progress:pt-0">
        <div>
          <p className="eyebrow">Data sufficiency</p>
          <div className="mt-4 space-y-4">
            <Gauge label="Usable diary days" value={usable} max={windowDays} tone="coral" />
            <Gauge label="Days with weigh-in" value={weighIns} max={windowDays} tone="accent" />
          </div>
          <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-line pt-4">
            <div>
              <dt className="text-[12px] font-medium text-ink-3">Window</dt>
              <dd className="mt-1 text-[20px] font-semibold leading-none text-ink">
                <Num value={windowDays} unit="d" className="num-display" unknownTip="No energy-balance window yet" />
              </dd>
            </div>
            <div>
              <dt className="text-[12px] font-medium text-ink-3">Updates</dt>
              <dd className="mt-1 text-[20px] font-semibold leading-none text-ink">
                <Num value={tdee.updates_applied ?? null} className="num-display" unknownTip="Not reported" />
              </dd>
            </div>
          </dl>
          {warnings.length > 0 ? (
            <ul className="mt-4 space-y-2 border-t border-line pt-4">
              {warnings.map((w) => (
                <li key={w.code} className="border-l-2 border-attn pl-3 text-[12.5px] leading-snug text-attn">
                  {tidy(w.message)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {excluded.length > 0 ? (
          <details className="border-t border-line pt-4">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between text-[13px] font-semibold text-ink-2">
              <span>
                Excluded days · <span className="num">{excluded.length}</span>
              </span>
              <span className="text-[12px] font-medium text-ink-3">Show</span>
            </summary>
            <ul className="mt-2 divide-y divide-line border-t border-line">
              {excluded.map((d, i) => {
                const date = typeof d.date === 'string' ? d.date : null;
                const reason = typeof d.reason === 'string' ? d.reason : 'excluded';
                return (
                  <li key={date ?? i} className="flex items-baseline justify-between gap-3 py-2 text-[12.5px]">
                    <span className="num shrink-0 font-medium text-ink">{date ? fmtDate(date) : '—'}</span>
                    <span className="text-right text-ink-3">{tidy(reason)}</span>
                  </li>
                );
              })}
            </ul>
          </details>
        ) : null}

        {windows.length > 1 ? (
          <details className="border-t border-line pt-4">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between text-[13px] font-semibold text-ink-2">
              <span>
                Window history · <span className="num">{windows.length}</span>
              </span>
              <span className="text-[12px] font-medium text-ink-3">Show</span>
            </summary>
            <ul className="mt-2 divide-y divide-line border-t border-line">
              {[...windows].reverse().map((w) => (
                <li key={w.end_date} className="flex items-baseline justify-between gap-3 py-2 text-[12.5px]">
                  <span className="num shrink-0 font-medium text-ink">{fmtDate(w.end_date, { weekday: false })}</span>
                  <span className="text-right text-ink-3">
                    {w.held ? `held${w.reasons[0] ? ` · ${tidy(w.reasons[0])}` : ''}` : <span className="num font-semibold text-ink-2">{formatEnergy(w.updated_kcal, units)}</span>}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
      </aside>
    </div>
  );
}

function Row({ label, sub, value, delta = false, strong = false, children }: { label: string; sub?: string; value: number; delta?: boolean; strong?: boolean; children: ReactNode }) {
  const { energy_unit } = useUnits();
  const reading = (
    <>
      {delta ? signed(value) : fmt(value)}{' '}
      <span className="text-[12px] font-medium text-ink-3">{energy_unit}</span>
    </>
  );
  return (
    <li
      className={cx(
        'py-3 sm:grid sm:grid-cols-[minmax(156px,204px)_1fr_108px] sm:items-center sm:gap-4',
        strong && 'border-l-2 border-accent bg-accent-soft/45 pl-3 pr-2',
      )}
    >
      <div className="flex items-baseline justify-between gap-3 sm:block sm:min-w-0">
        <div className="min-w-0">
          <p className={cx('truncate text-[14px] leading-snug', strong ? 'font-bold text-ink' : delta ? 'font-medium text-ink-2' : 'font-semibold text-ink')}>{label}</p>
          {sub ? <p className="mt-0.5 truncate text-[12px] leading-snug text-ink-3">{sub}</p> : null}
        </div>
        <p className={cx('num shrink-0 text-right text-[14px] sm:hidden', strong ? 'font-bold text-accent-ink' : delta ? 'text-ink-2' : 'font-semibold text-ink')}>{reading}</p>
      </div>
      <div className="relative mt-2 h-7 w-full sm:mt-0">
        <span className="absolute inset-x-0 top-1/2 h-px bg-line" aria-hidden />
        {children}
      </div>
      <p className={cx('num hidden text-right text-[14px] sm:block', strong ? 'font-bold text-accent-ink' : delta ? 'text-ink-2' : 'font-semibold text-ink')}>{reading}</p>
    </li>
  );
}

function Tick({ at, tone = 'ink', big = false }: { at: number; tone?: 'ink' | 'cobalt' | 'accent' | 'coral'; big?: boolean }) {
  const color =
    tone === 'accent'
      ? 'var(--accent)'
      : tone === 'cobalt'
        ? 'var(--cobalt)'
        : tone === 'coral'
          ? 'var(--coral)'
          : 'var(--ink-2)';
  const height = big ? 20 : 14;
  return (
    <span
      className="fade-in absolute top-1/2 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-[2px]"
      style={{ left: `${at}%`, height, background: color }}
      aria-hidden
    />
  );
}

function Segment({ from, to, tone }: { from: number; to: number; tone: 'cobalt' | 'accent' }) {
  const left = Math.min(from, to);
  const width = Math.max(0.8, Math.abs(to - from));
  const color = tone === 'accent' ? 'var(--accent)' : 'var(--cobalt)';
  return (
    <span
      className="fade-in absolute top-1/2 -mt-[4px] flex h-[8px] items-center rounded-[3px]"
      style={{ left: `${left}%`, width: `${width}%`, background: color, opacity: 0.88 }}
      aria-hidden
    >
      <span
        className="absolute h-0 w-0 border-y-[6px] border-y-transparent"
        style={to >= from ? { right: -5, borderLeft: `7px solid ${color}` } : { left: -5, borderRight: `7px solid ${color}` }}
      />
    </span>
  );
}

function Whisker({ from, to }: { from: number; to: number }) {
  return (
    <span
      className="absolute top-1/2 -mt-[8px] h-[16px] rounded-[4px] bg-gold/25"
      style={{ left: `${Math.min(from, to)}%`, width: `${Math.abs(to - from)}%` }}
      title="95% confidence interval"
      aria-hidden
    />
  );
}

function Gauge({ label, value, max, tone }: { label: string; value: number | null; max: number | null; tone: 'accent' | 'coral' }) {
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-[13px] font-semibold text-ink">{label}</span>
        <span className="num text-[13px] text-ink-2">
          {value ?? '—'}
          <span className="text-ink-3"> / {max ?? '—'}</span>
        </span>
      </div>
      <Meter value={value} max={max} tone={tone} height={5} label={label} />
    </div>
  );
}

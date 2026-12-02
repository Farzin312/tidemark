'use client';

import { CopyPlus, HelpCircle, Layers, Loader2, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { CardioActivityType } from '@cadence/contracts';
import { api, notifyDataChanged, runUndo, type CardioInput, type CardioOverviewDto, type UndoAction } from '../../../lib/client/api';
import { playSound } from '../../../lib/client/sound';
import { useSharedSettings, useUnits, distanceValue, metersToDisplay, formatDistance, formatPace, kmToDisplay, speedUnit, energyValue, type DistanceUnit } from '../../../lib/client/units';
import { ACTIVITY_LABEL, pacePreview, ZONES, zoneSummary, type SegmentDraft } from '../../../lib/client/cardio-math';
import { addDays, fmtClock, fmtDate, fmtDuration, fmtTrim, localDate, toNumber, uuid } from '../../../lib/client/format';
import { linear, linePath, niceTicks } from '../../../lib/client/geometry';
import { useApi, useMounted } from '../../../lib/client/hooks';
import { estimateMaxHr, useMaxHr } from '../../../lib/client/maxhr';
import { describeCardio, type QuickAction } from '../../../lib/client/quicklog';
import { ChannelBadge } from '../../../components/activity/Receipts';
import { pathLength, ScrubChart, useContainerWidth } from '../../../components/charts/Scrub';
import { useCoach } from '../../../components/coach/CoachProvider';
import { AiPrefill } from '../../../components/coach/QuickLogBar';
import { AnimatedNumber } from '../../../components/ui/AnimatedNumber';
import { IconSpark, CardioIcon } from '../../../components/ui/CadenceIcons';
import { Num } from '../../../components/ui/Num';
import { useToast } from '../../../components/ui/Toast';
import { TideMascot } from '../../../components/mascot/TideMascot';
import { cx, EmptyState, InlineError, LoadError, PageHeader, SectionHead, Segmented, Sheet, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

const TYPES: CardioActivityType[] = ['run', 'walk', 'hike', 'cycle', 'indoor_cycle', 'row', 'swim', 'elliptical', 'stair'];
type RangeKey = '4' | '12' | '26';
type CardioTab = 'overview' | 'activities';

const seg = (label: string, minutes: number | null, distance: number | null, unit: SegmentDraft['unit'], targetZone: number | null = null): SegmentDraft => ({ id: uuid(), label, minutes, distance, unit, targetZone });

interface Template {
  name: string;
  blurb: string;
  type: CardioActivityType;
  note?: string;
  build: (unit: DistanceUnit) => SegmentDraft[];
}

/** One-tap presets: open the logger already filled, so a common session is two taps from the page. */
interface QuickPreset {
  id: string;
  label: string;
  type: CardioActivityType;
  segment: string;
  minutes: number;
  zone: number | null;
  note?: string;
}

const QUICK_PRESETS: QuickPreset[] = [
  { id: 'z2-run', label: '30m Zone 2 Run', type: 'run', segment: 'Zone 2 steady', minutes: 30, zone: 2 },
  { id: 'brisk-walk', label: '45m Brisk Walk', type: 'walk', segment: 'Brisk walk', minutes: 45, zone: 2, note: 'Brisk walk' },
  { id: 'cycling', label: '30m Cycling', type: 'cycle', segment: 'Steady ride', minutes: 30, zone: 2 },
  { id: 'rowing', label: '20m Rowing', type: 'row', segment: 'Steady row', minutes: 20, zone: 3 },
];

const TEMPLATES: Template[] = [
  { name: 'Zone 2 · 45 min Base', blurb: 'Steady aerobic block', type: 'run', build: (unit) => [seg('Zone 2 steady', 45, null, unit, 2)] },
  {
    name: '4×4 Norwegian VO₂max',
    blurb: '4 min hard / 3 min easy × 4',
    type: 'run',
    build: (unit) => [seg('Warm-up', 10, null, unit, 2), ...[1, 2, 3, 4].flatMap((n) => [seg(`Interval ${n}`, 4, null, unit, 5), seg(`Recover ${n}`, 3, null, unit, 2)]), seg('Cool-down', 5, null, unit, 1)],
  },
  { name: 'Tempo · 25 min', blurb: 'Warm-up, 25 min tempo, cool-down', type: 'run', build: (unit) => [seg('Warm-up', 10, null, unit, 2), seg('Tempo', 25, null, unit, 3), seg('Cool-down', 5, null, unit, 1)] },
  { name: 'Incline 12% Walk', blurb: '30 min treadmill climb', type: 'walk', note: 'Treadmill at 12% incline', build: (unit) => [seg('12% incline', 30, null, unit, 2)] },
  { name: '2000 m Row', blurb: 'Classic erg test piece', type: 'row', build: () => [seg('2000 m piece', null, 2000, 'm', 5)] },
];

export default function CardioPage() {
  const mounted = useMounted();
  const today = mounted ? localDate() : null;
  const [range, setRange] = useState<RangeKey>('12');
  const [tab, setTab] = useState<CardioTab>('overview');
  const [logOpen, setLogOpen] = useState(false);
  const [preset, setPreset] = useState<QuickPreset | null>(null);
  const coach = useCoach();
  const openLog = (quickPreset: QuickPreset | null = null) => {
    setPreset(quickPreset);
    setLogOpen(true);
  };
  const from = today ? addDays(today, -(Number(range) * 7 - 1)) : null;
  const overview = useApi(today && from ? `cardio:${from}:${today}` : null, (signal) => api.cardio.overview({ from: from ?? '', to: today ?? '', limit: 200 }, signal));
  const settings = useSharedSettings();
  const units = useUnits();
  const data = overview.data;
  const emptyArt = settings?.data?.preferences['ui.mascot_enabled'] !== false
    ? <TideMascot stage="steady" mood="training" size={88} />
    : undefined;

  return (
    <div>
      <PageHeader
        title="Cardio"
        eyebrow="Endurance"
        art={<CardioIcon type="run" size={50} tone="cobalt" />}
        actions={
          <>
            <Segmented
              label="Range"
              size="sm"
              value={range}
              onChange={setRange}
              options={[
                { value: '4', label: '4 W' },
                { value: '12', label: '12 W' },
                { value: '26', label: '26 W' },
              ]}
            />
            <button type="button" className="btn btn-primary tactile" onClick={() => openLog()}>
              <Plus size={15} /> Log activity
            </button>
            <button type="button" className="btn btn-sm rounded-full" onClick={() => coach.compose('Review my recent cardio and heart-rate zones.')}><IconSpark size={14} /> Ask Coach</button>
          </>
        }
      />

      {overview.initial || !today || !units.ready ? (
        <div className="space-y-6">
          <Skeleton className="h-[220px] w-full rounded-3xl" />
          <SkeletonRows rows={5} />
        </div>
      ) : !data ? (
        <LoadError error={overview.error} what="your cardio" onRetry={overview.reload} />
      ) : (
        <div>
          <ViewTabs
            label="Cardio views"
            value={tab}
            onChange={setTab}
            options={[
              { value: 'overview', label: 'Overview' },
              { value: 'activities', label: 'Activities', badge: data.activities.length },
            ]}
          />

          {tab === 'overview' ? (
            <div role="tabpanel" aria-label="Overview" className="@container/cardio animate-enter pt-5">
              <QuickPresets onPick={openLog} />
              <div className="mt-5 grid items-start gap-x-7 @3xl/cardio:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
                <section className="band min-w-0" aria-label="Weekly volume and pace">
                  <SectionHead title="Weekly volume & pace" aside={<span className="num text-xs text-ink-3">{range} weeks</span>} />
                  <WeeklyChart emptyArt={emptyArt} data={data} onOpenLog={() => openLog()} />
                </section>
                <section className="band min-w-0" aria-label="Heart-rate zones">
                  <SectionHead title="Heart-rate zones" />
                  <ZonePanel data={data} birthYear={settings?.data?.profile.birth_year ?? null} />
                </section>
              </div>
            </div>
          ) : null}

          {tab === 'activities' ? (
            <section role="tabpanel" aria-label="Activities" className="animate-enter pt-6">
              <SectionHead title="Activities" aside={<span className="num text-[11.5px] text-ink-3">{data.activities.length} in range</span>} />
              <ActivityList emptyArt={emptyArt} data={data} onOpenLog={() => openLog()} />
            </section>
          ) : null}
        </div>
      )}

      <Sheet open={logOpen} onClose={() => setLogOpen(false)} eyebrow="Interval builder" title="Log cardio" width={760}>
        {logOpen && units.ready ? <Builder initialPreset={preset} onLogged={() => setLogOpen(false)} /> : <SkeletonRows rows={3} />}
      </Sheet>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── zones

function ZonePanel({ data, birthYear }: { data: CardioOverviewDto; birthYear: number | null }) {
  const [maxHr, setMaxHr] = useMaxHr();
  const [text, setText] = useState<string | null>(null);
  const estimate = estimateMaxHr(birthYear);
  const today = data.range.to;
  const week = data.activities.filter((a) => a.local_date >= addDays(today, -6));

  const local = maxHr ? zoneSummary(week, maxHr) : null;
  const server = data.zone_totals_7d ?? null;
  const minutes = ZONES.map((z) => {
    if (local) return (local.zones.find((x) => x.zone === z.zone)?.seconds ?? 0) / 60;
    return server?.find((x) => x.zone === z.zone)?.minutes ?? 0;
  });
  const covered = minutes.reduce((a, b) => a + b, 0);
  const totalWeek = week.reduce((s, a) => s + a.duration_s, 0) / 60;
  const unknownMin = Math.max(0, totalWeek - covered);
  const haveSource = local !== null || server !== null;
  const totalBar = covered + unknownMin;

  const zoneTip = local
    ? `Computed on this device using ${maxHr} bpm max HR.${unknownMin > 0.5 ? ` ${fmtTrim(unknownMin, 0)} min without HR are hatched.` : ''}`
    : server
      ? `Computed using server reference max HR. Set yours to override.${unknownMin > 0.5 ? ` ${fmtTrim(unknownMin, 0)} min without HR are hatched.` : ''}`
      : 'Log activities with avg HR and set a max HR to compute zones.';

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow flex items-center gap-1.5">
            Last 7 days
            <span tabIndex={0} role="note" aria-label={zoneTip} data-tip={zoneTip} data-tip-align="left" className="inline-flex cursor-help text-ink-3 hover:text-ink">
              <HelpCircle size={12} aria-hidden />
            </span>
          </p>
          <p className="mt-1 text-[30px] font-semibold leading-none text-coral-ink">
            {covered > 0 ? (
              <span className="num-est" data-tip="Zones estimated from each session's average HR" data-tip-align="left">
                <span className="tilde" aria-hidden>~</span>
                <AnimatedNumber value={covered} format={(n) => fmtTrim(n, 0)} />
                <span className="ml-1.5 text-[14px] font-normal text-ink-3">min in zones</span>
              </span>
            ) : (
              <Num
                value={haveSource && totalWeek > 0 ? 0 : null}
                estimated
                unit="min in zones"
                why="Estimated from each activity's average heart rate"
                unknownTip="No heart-rate data in the last 7 days"
              />
            )}
          </p>
        </div>
        <label className="block">
          <span className="label">
            Max HR <span className="font-normal normal-case tracking-normal text-ink-3">· device</span>
          </span>
          <span className="flex items-center gap-1.5">
            <input
              className="input input-sm input-num !w-[80px]"
              inputMode="numeric"
              placeholder={estimate ? String(estimate) : '—'}
              aria-label="Max heart rate in beats per minute"
              value={text ?? (maxHr ? String(maxHr) : '')}
              onChange={(e) => {
                setText(e.target.value);
                const n = toNumber(e.target.value);
                if (e.target.value.trim() === '') setMaxHr(null);
                else if (n !== null && n >= 100 && n <= 240) setMaxHr(Math.round(n));
              }}
              onBlur={() => setText(null)}
            />
            <span className="text-[12px] text-ink-3">bpm</span>
            {!maxHr && estimate ? (
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setMaxHr(estimate)} title="220 − age estimate">
                Use ~{estimate}
              </button>
            ) : null}
          </span>
        </label>
      </div>

      {/* stacked bar */}
      <div className="mt-5 flex h-9 w-full overflow-hidden rounded-xl border border-line" role="img" aria-label={`Zone split: ${ZONES.map((z, i) => `zone ${z.zone} ${Math.round(minutes[i] ?? 0)} minutes`).join(', ')}`}>
        {totalBar === 0 ? (
          <span className="h-full w-full" style={{ background: 'var(--hatch)' }} />
        ) : (
          <>
            {ZONES.map((z, i) => {
              const m = minutes[i] ?? 0;
              if (m <= 0) return null;
              const pct = (m / totalBar) * 100;
              return (
                <span key={z.zone} className="relative h-full overflow-hidden" style={{ width: `${pct}%` }} title={`Zone ${z.zone} · ${z.name} · ${fmtTrim(m, 0)} min`}>
                  <span className="animate-enter grid h-full w-full origin-left place-items-center text-[11px] font-bold" style={{ background: z.color, ['--enter-delay' as string]: `${i * 40}ms` } as CSSProperties}>
                    {m / totalBar > 0.08 && <span className="rounded bg-bg px-1 text-ink">Z{z.zone}</span>}
                  </span>
                </span>
              );
            })}
            {unknownMin > 0.5 ? (
              <span className="h-full" style={{ width: `${(unknownMin / totalBar) * 100}%`, background: 'var(--hatch)' }} title={`${fmtTrim(unknownMin, 0)} min with no HR data`} />
            ) : null}
          </>
        )}
      </div>

      <ul className="mt-4 divide-y divide-line">
        {ZONES.map((z, i) => {
          const m = minutes[i] ?? 0;
          const pct = covered > 0 ? Math.min(1, m / covered) : 0;
          return (
            <li key={z.zone} className="grid grid-cols-[2.25rem_minmax(0,1fr)_auto] items-center gap-2.5 py-2">
              <span className="num grid h-7 place-items-center border-l-4 bg-surface text-xs font-bold text-ink" style={{ borderColor: z.color }}>Z{z.zone}</span>
              <span className="min-w-0">
                <span className="block text-[13px] font-semibold">{z.name}</span>
                <span className="num block text-xs text-ink-3">
                  {z.range}{maxHr ? ` · ${Math.round(maxHr * [0, 0.6, 0.7, 0.8, 0.9][i]!)}${i < 4 ? `–${Math.round(maxHr * [0.6, 0.7, 0.8, 0.9, 1][i]!)}` : '+'} bpm` : ''}
                </span>
              </span>
              <span className="num text-right text-sm font-semibold">
                {haveSource ? fmtTrim(m, 0) : '—'} min
                {covered > 0 && <span className="block text-xs font-normal text-ink-3">{Math.round(pct * 100)}%</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── weekly chart

function WeeklyChart({ data, onOpenLog, emptyArt }: { data: CardioOverviewDto; onOpenLog: () => void; emptyArt?: ReactNode }) {
  const units = useUnits();
  const [wrapRef, measuredW] = useContainerWidth<HTMLDivElement>(720);
  const weeks = useMemo(() => {
    const paceBy = new Map((data.weekly_series ?? []).map((w) => [w.week_start, w.avg_pace_s_per_km]));
    return data.weekly.map((w) => ({ ...w, pace: paceBy.get(w.week_start) ?? null }));
  }, [data.weekly, data.weekly_series]);

  if (weeks.length === 0) {
    return (
      <EmptyState
        art={emptyArt}
        title="No cardio weeks yet"
        action={
          <button type="button" className="btn btn-primary btn-sm tactile" onClick={onOpenLog}>
            <Plus size={14} /> Log activity
          </button>
        }
      >
        Log an activity to chart weekly volume and pace.
      </EmptyState>
    );
  }

  const W = Math.max(280, measuredW);
  const compact = W < 440;
  const H = compact ? 228 : 272;
  const pad = { l: compact ? 36 : 44, r: compact ? 42 : 50, t: 20, b: 32 };
  const band = (W - pad.l - pad.r) / weeks.length;
  const barW = Math.max(4, Math.min(44, band * 0.62));
  const maxMin = Math.max(30, ...weeks.map((w) => w.total_moving_s / 60));
  const ticks = niceTicks(0, maxMin, compact ? 3 : 4);
  const top = ticks[ticks.length - 1] ?? maxMin;
  const y = linear([0, Math.max(top, maxMin)], [H - pad.b, pad.t]);
  const xs = weeks.map((_, i) => pad.l + band * (i + 0.5));
  const paces = weeks.flatMap((w) => (w.pace !== null ? [w.pace] : []));
  const pLo = paces.length ? Math.min(...paces) : 0;
  const pHi = paces.length ? Math.max(...paces) : 1;
  const span = Math.max(20, pHi - pLo);
  const py = linear([pLo - span * 0.2, pHi + span * 0.2], [pad.t + 8, H - pad.b - 8]);
  const pacePts = weeks.flatMap((w, i) => (w.pace !== null ? [{ x: xs[i] ?? 0, y: py(w.pace) }] : []));
  const paceLine = pacePts.length > 1 ? linePath(pacePts) : '';
  const paceLen = pacePts.length > 1 ? pathLength(pacePts) : 1;
  const maxLabels = W < 400 ? 4 : W < 620 ? 5 : 8;
  const labelEvery = Math.max(1, Math.ceil(weeks.length / maxLabels));
  const r = data.rollups;

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <dl className="grid flex-1 grid-cols-2 gap-x-5 gap-y-2.5 sm:flex sm:flex-wrap sm:gap-x-8">
          <Roll label="Time moving">
            <span className="num">{fmtDuration(r.total_moving_s)}</span>
          </Roll>
          <Roll label="Distance">
            {r.total_distance_m !== null ? (
              <>
                <AnimatedNumber value={metersToDisplay(r.total_distance_m, units.distance_unit)} decimals={1} />
                <span className="ml-1 text-[12px] font-normal text-ink-3">{units.distance_unit}</span>
              </>
            ) : (
              <Num value={null} unknownTip="No distance recorded in range" />
            )}
          </Roll>
          <Roll label="Avg pace">
            {r.avg_pace_s_per_km !== null ? <span className="num">{formatPace(r.avg_pace_s_per_km, units)}</span> : <Num value={null} unknownTip="Needs an activity with distance" />}
          </Roll>
          <Roll label="Avg HR">
            {r.avg_heart_rate !== null ? (
              <>
                <AnimatedNumber value={r.avg_heart_rate} decimals={0} />
                <span className="ml-1 text-[12px] font-normal text-ink-3">bpm</span>
              </>
            ) : (
              <Num value={null} unknownTip="No heart-rate data in range" />
            )}
          </Roll>
        </dl>
        <span
          tabIndex={0}
          role="note"
          aria-label="Higher on the pace axis is faster. Weeks without distance omit the pace point."
          data-tip="Higher pace is faster. Weeks without distance omit the pace point."
          data-tip-align="right"
          className="inline-flex cursor-help items-center gap-1 text-[11px] text-ink-3 hover:text-ink"
        >
          <HelpCircle size={13} aria-hidden />
        </span>
      </div>

      <div ref={wrapRef} className="w-full">
        <ScrubChart
          width={W}
          height={H}
          xs={xs}
          label={`Weekly cardio minutes and average pace across ${weeks.length} weeks`}
          tipY={6}
          tip={(i) => {
            const w = weeks[i];
            if (!w) return null;
            return (
              <>
                <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em]">Week of {fmtDate(w.week_start)}</span>
                <span className="num block text-[13px] font-semibold">
                  {Math.round(w.total_moving_s / 60)} min · {w.count} session{w.count === 1 ? '' : 's'}
                </span>
                <span className="num block">
                  {w.total_distance_m !== null ? formatDistance(w.total_distance_m, units, { decimals: 1 }) : 'distance —'} · {w.pace !== null ? formatPace(w.pace, units) : 'pace —'}
                </span>
              </>
            );
          }}
        >
          {(active) => (
            <>
              {ticks.map((t) => (
                <g key={t}>
                  <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} stroke="var(--line)" strokeWidth={1} strokeDasharray={t === 0 ? undefined : '2 5'} />
                  <text x={pad.l - 6} y={y(t)} textAnchor="end" dominantBaseline="central" fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--ink-3)">
                    {t}
                  </text>
                </g>
              ))}
              <text x={pad.l - 6} y={pad.t - 8} textAnchor="end" fontSize={9.5} fontWeight={700} letterSpacing="0.1em" fill="var(--ink-3)">
                MIN
              </text>
              <text x={W - pad.r + 6} y={pad.t - 8} fontSize={9.5} fontWeight={700} letterSpacing="0.1em" fill="var(--coral-ink)">
                /{units.distance_unit}
              </text>
              {paces.length > 0
                ? [pLo, pHi]
                    .filter((v, i, a) => a.indexOf(v) === i)
                    .map((v) => (
                      <text key={v} x={W - pad.r + 6} y={py(v)} dominantBaseline="central" fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill="var(--coral-ink)">
                        {formatPace(v, units, { unit: false })}
                      </text>
                    ))
                : null}
              {active !== null ? <rect x={(xs[active] ?? 0) - band / 2} y={pad.t} width={band} height={H - pad.t - pad.b} fill="var(--ink)" opacity={0.05} rx={6} /> : null}
              {weeks.map((w, i) => {
                const m = w.total_moving_s / 60;
                const h = Math.max(m > 0 ? 2 : 0, y(0) - y(m));
                const cx0 = xs[i] ?? 0;
                const showLabel = i === weeks.length - 1 || (i % labelEvery === 0 && i + labelEvery <= weeks.length - 1);
                return (
                  <g key={w.week_start}>
                    <rect
                      x={cx0 - barW / 2}
                      y={y(0) - h}
                      width={barW}
                      height={h}
                      rx={2}
                      fill="var(--accent)"
                      fillOpacity={0.12}
                      stroke="var(--accent)"
                      opacity={active === null || active === i ? 1 : 0.4}
                      style={{
                        transformBox: 'fill-box',
                        transformOrigin: '50% 100%',
                        transition: 'opacity 160ms ease-out, transform 420ms var(--ease-out)',
                      }}
                    />
                    {showLabel ? (
                      <text x={cx0} y={H - pad.b + 16} textAnchor="middle" fontSize={11} fontFamily="var(--font-sans)" className="tabular-nums" fill={active === i ? 'var(--ink)' : 'var(--ink-3)'}>
                        {fmtDate(w.week_start, { weekday: false })}
                      </text>
                    ) : null}
                  </g>
                );
              })}
              {paceLine ? (
                <path
                  className="arc-draw"
                  d={paceLine}
                  fill="none"
                  stroke="var(--coral)"
                  strokeWidth={2.2}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeDasharray={`${paceLen} ${paceLen}`}
                  strokeDashoffset={0}
                  style={{ ['--len' as string]: paceLen } as CSSProperties}
                />
              ) : null}
              {weeks.map((w, i) =>
                w.pace !== null ? (
                  <path key={w.week_start} transform={`translate(${xs[i] ?? 0} ${py(w.pace)})`} d="M0 -4 4 0 0 4 -4 0Z"
                    fill={active === i ? 'var(--coral)' : 'var(--elevated)'} stroke="var(--coral)" strokeWidth={active === i ? 3 : 1.5} />
                ) : null,
              )}
            </>
          )}
        </ScrubChart>
      </div>
    </div>
  );
}

function Roll({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow !text-[10px]">{label}</dt>
      <dd className="mt-0.5 num text-[21px] font-semibold leading-tight text-accent-ink">{children}</dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── builder

interface Staged {
  id: string;
  input: CardioInput;
}

function QuickPresets({ onPick }: { onPick: (preset: QuickPreset) => void }) {
  return (
    <section aria-label="Quick presets">
      <p className="eyebrow !text-[10px]">Quick presets</p>
      <div className="mt-2 flex flex-wrap gap-2 pb-1" role="group" aria-label="Prefill the activity">
        {QUICK_PRESETS.map((p) => (
          <button key={p.id} type="button" className="pill tactile min-h-[44px] shrink-0 whitespace-nowrap !text-[13px]"
            onClick={() => onPick(p)} title={`Prefill this activity: ${p.label}${p.zone ? `, target zone ${p.zone}` : ''}`}>
            <CardioIcon type={p.type} size={16} /> <span className="num">{p.label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function presetSegment(p: QuickPreset, unit: DistanceUnit): SegmentDraft {
  return seg(p.segment, p.minutes, null, unit, p.zone);
}

function Builder({ initialPreset, onLogged }: { initialPreset: QuickPreset | null; onLogged?: () => void }) {
  const units = useUnits();
  const toast = useToast();
  const [type, setType] = useState<CardioActivityType>(initialPreset?.type ?? 'run');
  const [segments, setSegments] = useState<SegmentDraft[]>(() => [initialPreset ? presetSegment(initialPreset, units.distance_unit) : seg('Main', 30, null, units.distance_unit)]);
  const [avgHr, setAvgHr] = useState('');
  const [maxHr, setMaxHr] = useState('');
  const [rpe, setRpe] = useState<number | null>(null);
  const [when, setWhen] = useState('');
  const [note, setNote] = useState(initialPreset?.note ?? '');
  const [batch, setBatch] = useState<Staged[]>([]);
  const [busy, setBusy] = useState<'one' | 'batch' | null>(null);
  const [error, setError] = useState<unknown>(null);

  const pace = pacePreview(segments);
  const patch = (id: string, change: Partial<SegmentDraft>) => setSegments((list) => list.map((s) => (s.id === id ? { ...s, ...change } : s)));

  const build = (): CardioInput | null => {
    const duration = Math.round(pace.movingSeconds);
    if (duration < 1) return null;
    const withDistance = segments.filter((s) => s.distance !== null && s.distance > 0);
    const units = new Set(withDistance.map((s) => s.unit));
    const sameUnit = units.size === 1 ? withDistance[0]?.unit : undefined;
    const distance =
      withDistance.length === 0
        ? undefined
        : sameUnit && (sameUnit === 'km' || sameUnit === 'mi' || sameUnit === 'm' || sameUnit === 'yd')
          ? { value: Number(withDistance.reduce((sum, s) => sum + (s.distance ?? 0), 0).toFixed(3)), unit: sameUnit }
          : { value: Number((pace.distanceM / 1000).toFixed(3)), unit: 'km' as const };
    const hr = toNumber(avgHr);
    const mx = toNumber(maxHr);
    const includePlan = segments.length > 1 || segments.some((s) => s.targetZone !== null);
    const plan = includePlan ? segments.map((s) => `${s.label || 'Segment'} ${s.minutes !== null ? `${fmtTrim(s.minutes, 1)}′` : ''}${s.distance ? ` ${fmtTrim(s.distance, 2)} ${s.unit}` : ''}${s.targetZone ? ` Z${s.targetZone}` : ''}`.trim()).join(' · ') : '';
    const notes = [note.trim(), plan].filter(Boolean).join(' — ').slice(0, 1000);
    return {
      activity_type: type,
      duration_s: duration,
      ...(distance ? { distance } : {}),
      ...(hr !== null && hr >= 25 && hr <= 250 ? { avg_heart_rate: Math.round(hr) } : {}),
      ...(mx !== null && mx >= 25 && mx <= 250 ? { max_heart_rate: Math.round(mx) } : {}),
      ...(rpe !== null ? { rpe } : {}),
      ...(when ? { started_at: new Date(when).toISOString() } : {}),
      ...(notes ? { notes } : {}),
    };
  };
  const input = build();
  const hrProblem = (() => {
    const hr = toNumber(avgHr);
    const mx = toNumber(maxHr);
    return hr !== null && mx !== null && mx < hr ? 'Max HR cannot be below avg HR.' : null;
  })();

  const logMany = async (items: CardioInput[], key: 'one' | 'batch') => {
    setBusy(key);
    setError(null);
    const undos: UndoAction[] = [];
    let done = 0;
    try {
      for (const item of items) {
        const res = await api.cardio.log(item);
        undos.push(res.undo ?? null);
        done += 1;
      }
      notifyDataChanged();
      playSound('workout');
      const first = items[0];
      toast.push({
        title: items.length === 1 && first ? `${ACTIVITY_LABEL[first.activity_type] ?? 'Cardio'} logged` : `${items.length} activities logged`,
        detail: items.length === 1 && first ? describeCardio(first) : items.map((i) => ACTIVITY_LABEL[i.activity_type] ?? 'Cardio').join(' · '),
        tone: 'ok',
        undo: async () => {
          for (const u of [...undos].reverse()) await runUndo(u);
          notifyDataChanged();
        },
      });
      if (key === 'batch') setBatch([]);
      onLogged?.();
      return true;
    } catch (cause) {
      setError(cause);
      if (done > 0) {
        notifyDataChanged();
        if (key === 'batch') setBatch((list) => list.slice(done));
      }
      return false;
    } finally {
      setBusy(null);
    }
  };

  const prefill = (actions: QuickAction[]): boolean => {
    const a = actions.find((x): x is QuickAction & { kind: 'cardio' } => x.kind === 'cardio');
    if (!a) return false;
    const unit = a.input.distance?.unit;
    setType(a.input.activity_type);
    setSegments([seg('Main', a.input.duration_s > 0 ? Number((a.input.duration_s / 60).toFixed(2)) : null, a.input.distance?.value ?? null, unit ?? units.distance_unit)]);
    setAvgHr(a.input.avg_heart_rate ? String(a.input.avg_heart_rate) : '');
    setMaxHr(a.input.max_heart_rate ? String(a.input.max_heart_rate) : '');
    setRpe(a.input.rpe ?? null);
    return true;
  };

  return (
    <div className="space-y-6">
      <QuickPresets onPick={(p) => {
        setType(p.type);
        setSegments([presetSegment(p, units.distance_unit)]);
        setNote(p.note ?? '');
      }} />
      {/* live readout strip */}
      <div className="border-y border-line py-4">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="eyebrow flex items-center gap-2">
              <CardioIcon type={type} size={15} active /> {ACTIVITY_LABEL[type]} · preview
            </p>
            <p className="kin mt-1.5 text-[46px] leading-[0.9] text-ink sm:text-[52px]" style={{ fontVariantNumeric: 'tabular-nums' }}>
              {fmtClock(Math.round(pace.movingSeconds))}
            </p>
          </div>
          <dl className="grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-3 sm:gap-x-6">
            <Roll label="Distance">
              <Num value={pace.distanceM > 0 ? metersToDisplay(pace.distanceM, units.distance_unit) : null} decimals={2} unit={units.distance_unit} unknownTip="No distance set" />
            </Roll>
            <Roll label="Speed">
              <Num value={pace.kmh === null ? null : kmToDisplay(pace.kmh, units.distance_unit)} decimals={1} unit={speedUnit(units)} unknownTip="Needs distance and time" />
            </Roll>
            <Roll label="Pace">{pace.secondsPerKm !== null ? <span className="num">{formatPace(pace.secondsPerKm, units)}</span> : <Num value={null} unknownTip="Needs distance and time" />}</Roll>
          </dl>
        </div>
        {pace.missingSegments > 0 && pace.distanceM > 0 ? (
          <p className="mt-3 border-t border-line pt-2.5 text-[11.5px] leading-snug text-attn">
            <span className="num">{pace.missingSegments}</span> segment{pace.missingSegments === 1 ? '' : 's'} without distance — excluded from pace.
          </p>
        ) : null}
      </div>

      <div className="min-w-0">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <AiPrefill example={units.distance_unit === 'mi' ? 'Ran 3mi in 24:30 avg hr 156' : 'Ran 5km in 24:30 avg hr 156'} onPlan={prefill} />
        </div>

        <div role="radiogroup" aria-label="Activity type" className="flex flex-wrap gap-1.5">
          {TYPES.map((t) => (
            <button key={t} type="button" role="radio" aria-checked={type === t} data-on={type === t} data-tone="accent" className="pill tactile" onClick={() => setType(t)}>
              <CardioIcon type={t} size={15} active={type === t} /> {ACTIVITY_LABEL[t]}
            </button>
          ))}
        </div>

        <div className="mt-4">
          <span className="label">Templates</span>
          <div className="flex flex-wrap gap-1.5">
            {TEMPLATES.map((t) => (
              <button
                key={t.name}
                type="button"
                className="pill tactile min-h-[44px] border-dashed"
                title={t.blurb}
                onClick={() => {
                  setType(t.type);
                  setSegments(t.build(units.distance_unit));
                  setNote(t.note ?? '');
                }}
              >
                {t.name}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4">
          <div className="mb-1.5 hidden grid-cols-[1fr_84px_84px_70px_70px_60px] gap-2 px-1 text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3 sm:grid">
            <span>Segment</span>
            <span>Minutes</span>
            <span>Distance</span>
            <span>Unit</span>
            <span>Zone</span>
            <span />
          </div>
          <ol className="space-y-2">
            {segments.map((s, i) => (
              <li key={s.id} className="grid grid-cols-2 gap-2 border-t border-line py-3 sm:grid-cols-[1fr_84px_84px_70px_70px_60px] sm:items-center sm:border-0 sm:p-0">
                <div className="col-span-2 sm:col-span-1">
                  <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3 sm:hidden">Segment</span>
                  <input className="input input-sm" aria-label={`Segment ${i + 1} label`} value={s.label} maxLength={40} onChange={(e) => patch(s.id, { label: e.target.value })} />
                </div>
                <div>
                  <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3 sm:hidden">Minutes</span>
                  <input className="input input-sm input-num" inputMode="decimal" placeholder="min" aria-label={`Segment ${i + 1} minutes`} value={s.minutes ?? ''} onChange={(e) => patch(s.id, { minutes: toNumber(e.target.value) })} />
                </div>
                <div>
                  <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3 sm:hidden">Distance</span>
                  <input className="input input-sm input-num" inputMode="decimal" placeholder="—" aria-label={`Segment ${i + 1} distance`} value={s.distance ?? ''} onChange={(e) => patch(s.id, { distance: toNumber(e.target.value) })} />
                </div>
                <div>
                  <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3 sm:hidden">Unit</span>
                  <select className="input input-sm" aria-label={`Segment ${i + 1} distance unit`} value={s.unit} onChange={(e) => patch(s.id, { unit: e.target.value as SegmentDraft['unit'] })}>
                    <option value="km">km</option>
                    <option value="mi">mi</option>
                    <option value="m">m</option>
                    <option value="yd">yd</option>
                  </select>
                </div>
                <div>
                  <span className="mb-0.5 block text-[10px] font-bold uppercase tracking-[0.08em] text-ink-3 sm:hidden">Zone</span>
                  <select className="input input-sm" aria-label={`Segment ${i + 1} target zone`} value={s.targetZone ?? ''} onChange={(e) => patch(s.id, { targetZone: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">—</option>
                    {ZONES.map((z) => (
                      <option key={z.zone} value={z.zone}>
                        Z{z.zone}
                      </option>
                    ))}
                  </select>
                </div>
                <span className="col-span-2 flex justify-end gap-1 sm:col-span-1">
                  <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Duplicate segment ${i + 1}`} onClick={() => setSegments((list) => [...list.slice(0, i + 1), { ...s, id: uuid() }, ...list.slice(i + 1)])}>
                    <CopyPlus size={13} />
                  </button>
                  <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label={`Remove segment ${i + 1}`} disabled={segments.length <= 1} onClick={() => setSegments((list) => list.filter((x) => x.id !== s.id))}>
                    <Trash2 size={13} />
                  </button>
                </span>
              </li>
            ))}
          </ol>
          <button type="button" className="btn btn-quiet btn-sm mt-2" disabled={segments.length >= 24} onClick={() => setSegments((list) => [...list, seg(`Segment ${list.length + 1}`, 5, null, units.distance_unit)])}>
            <Plus size={13} /> Add segment
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <label className="block">
            <span className="label">Avg HR</span>
            <input className="input input-sm input-num" inputMode="numeric" placeholder="bpm" value={avgHr} onChange={(e) => setAvgHr(e.target.value)} />
          </label>
          <label className="block">
            <span className="label">Max HR</span>
            <input className="input input-sm input-num" inputMode="numeric" placeholder="bpm" value={maxHr} onChange={(e) => setMaxHr(e.target.value)} />
          </label>
          <label className="col-span-2 block">
            <span className="label">Started · optional</span>
            <input className="input input-sm" type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
          </label>
        </div>
        <div className="mt-3">
          <span className="label">Effort · RPE</span>
          <div role="radiogroup" aria-label="Rate of perceived exertion" className="flex flex-wrap gap-1.5">
            {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((r) => (
              <button key={r} type="button" role="radio" aria-checked={rpe === r} data-on={rpe === r} className="pill num" onClick={() => setRpe(rpe === r ? null : r)}>
                {r}
              </button>
            ))}
          </div>
        </div>
        <label className="mt-3 block">
          <span className="label">Notes · optional</span>
          <input className="input input-sm" value={note} maxLength={300} placeholder="Route, weather, how it felt…" onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>

      {/* actions & batch staging */}
      <div className="border-t border-line pt-4">
        {hrProblem ? <p className="mb-3 text-[12px] text-err">{hrProblem}</p> : null}
        {error ? (
          <div className="mb-3">
            <InlineError error={error} />
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-primary tactile flex-1 sm:flex-none" disabled={!input || busy !== null || hrProblem !== null} onClick={() => input && void logMany([input], 'one')}>
            {busy === 'one' ? <Loader2 size={15} className="animate-spin" /> : null} Log {ACTIVITY_LABEL[type]?.toLowerCase()}
          </button>
          <button type="button" className="btn tactile flex-1 sm:flex-none" disabled={!input || busy !== null || hrProblem !== null} onClick={() => input && setBatch((list) => [...list, { id: uuid(), input }])}>
            <Layers size={14} /> Add to batch
          </button>
          {!input ? <p className="w-full text-[11.5px] text-ink-3 sm:ml-auto sm:w-auto">Add a duration to log.</p> : null}
        </div>

        {batch.length > 0 ? (
          <div className="animate-enter mt-4 border-t border-line pt-4">
            <p className="eyebrow">
              Batch · <span className="num">{batch.length}</span>
            </p>
            <ul className="mt-2 divide-y divide-line">
              {batch.map((b) => (
                <li key={b.id} className="flex items-center gap-2 py-2 text-[12.5px]">
                  <CardioIcon type={b.input.activity_type} size={15} />
                  <span className="num min-w-0 flex-1 truncate text-ink-2">{describeCardio(b.input)}</span>
                  <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Remove from batch" onClick={() => setBatch((list) => list.filter((x) => x.id !== b.id))}>
                    <X size={12} />
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="btn btn-ink tactile mt-3 w-full sm:w-auto" disabled={busy !== null} onClick={() => void logMany(batch.map((b) => b.input), 'batch')}>
              {busy === 'batch' ? <Loader2 size={15} className="animate-spin" /> : null} Log all {batch.length}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── list

function ActivityList({ data, onOpenLog, emptyArt }: { data: CardioOverviewDto; onOpenLog: () => void; emptyArt?: ReactNode }) {
  const toast = useToast();
  const units = useUnits();
  const [busy, setBusy] = useState<string | null>(null);
  if (data.activities.length === 0) {
    return (
      <EmptyState
        art={emptyArt}
        title="No activities in this range"
        action={
          <button type="button" className="btn btn-primary btn-sm tactile" onClick={onOpenLog}>
            <Plus size={14} /> Log activity
          </button>
        }
      >
        Widen the range or log a new cardio session.
      </EmptyState>
    );
  }

  const remove = async (a: CardioOverviewDto['activities'][number]) => {
    setBusy(a.id);
    try {
      await api.cardio.remove(a.id);
      notifyDataChanged();
      toast.push({
        title: `${ACTIVITY_LABEL[a.activity_type] ?? 'Activity'} removed`,
        detail: fmtDate(a.local_date),
        tone: 'ok',
        undo: async () => {
          await api.cardio.log({
            activity_type: a.activity_type,
            started_at: a.started_at,
            duration_s: a.duration_s,
            ...(a.input_distance !== null && a.input_distance_unit ? { distance: { value: a.input_distance, unit: a.input_distance_unit } } : {}),
            ...(a.avg_heart_rate !== null ? { avg_heart_rate: a.avg_heart_rate } : {}),
            ...(a.max_heart_rate !== null ? { max_heart_rate: a.max_heart_rate } : {}),
            ...(a.elevation_gain_m !== null ? { elevation_gain_m: a.elevation_gain_m } : {}),
            ...(a.rpe !== null ? { rpe: a.rpe } : {}),
            ...(a.notes ? { notes: a.notes } : {}),
          });
          notifyDataChanged();
        },
      });
    } catch (error) {
      toast.fail('Nothing was removed', error);
    } finally {
      setBusy(null);
    }
  };

  return (
    <ul className="divide-y divide-line border-y border-line">
      {data.activities.map((a) => (
        <li key={a.id} className="flex flex-col gap-3 py-3.5 lg:flex-row lg:items-center lg:gap-4">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl border border-line bg-cobalt-soft">
              <CardioIcon type={a.activity_type} size={21} />
            </span>
            <div className="min-w-0 flex-1">
              <p className="truncate text-[14.5px] font-semibold text-ink">
                {ACTIVITY_LABEL[a.activity_type] ?? a.activity_type} <span className="ml-1 text-[12px] font-normal text-ink-3">{fmtDate(a.local_date)}</span>
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5">
                <ChannelBadge channel={a.source_channel === 'agent' ? 'agent' : a.source_channel === 'mcp' ? 'mcp' : 'manual'} />
                {a.notes ? <span className="max-w-[260px] truncate text-[11.5px] text-ink-3">{a.notes}</span> : null}
              </p>
            </div>
            <button type="button" className="btn btn-quiet btn-icon btn-sm shrink-0 lg:hidden" aria-label={`Remove this ${ACTIVITY_LABEL[a.activity_type] ?? 'activity'}`} disabled={busy === a.id} onClick={() => void remove(a)}>
              {busy === a.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
            </button>
          </div>
          <div className="grid grid-cols-3 gap-x-3 gap-y-2 sm:grid-cols-5 lg:w-[400px] lg:shrink-0">
            <Cell label="Distance">
              <Num value={distanceValue(a.distance_m, units)} decimals={2} unit={units.distance_unit} unknownTip="No distance recorded" />
            </Cell>
            <Cell label="Time">
              <span className="num">{fmtClock(a.duration_s)}</span>
            </Cell>
            <Cell label="Pace">{a.avg_pace_s_per_km !== null ? <span className="num">{formatPace(a.avg_pace_s_per_km, units)}</span> : <Num value={null} unknownTip="Needs distance" />}</Cell>
            <Cell label="Avg HR">
              <Num value={a.avg_heart_rate} unknownTip="No HR recorded" />
            </Cell>
            <Cell label="Energy">
              <Num value={energyValue(a.energy_kcal_estimate, units)} estimated unit={units.energy_unit} why="MET estimate from activity, duration and weight" unknownTip="No estimate" />
            </Cell>
          </div>
          <button type="button" className={cx('btn btn-quiet btn-icon btn-sm hidden shrink-0 lg:inline-flex')} aria-label={`Remove this ${ACTIVITY_LABEL[a.activity_type] ?? 'activity'}`} disabled={busy === a.id} onClick={() => void remove(a)}>
            {busy === a.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-ink-3">{label}</p>
      <p className="mt-0.5 truncate text-[13.5px] font-semibold text-ink sm:text-[14px]">{children}</p>
    </div>
  );
}

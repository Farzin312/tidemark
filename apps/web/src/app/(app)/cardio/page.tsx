'use client';

import { CopyPlus, Layers, Loader2, Plus, Trash2, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { CardioActivityType } from '@cadence/contracts';
import { api, notifyDataChanged, runUndo, type CardioInput, type CardioOverviewDto, type UndoAction } from '../../../lib/client/api';
import { ACTIVITY_LABEL, pacePreview, ZONES, zoneSummary, type SegmentDraft } from '../../../lib/client/cardio-math';
import { addDays, fmtClock, fmtDate, fmtDuration, fmtPace, fmtTrim, localDate, toNumber, uuid } from '../../../lib/client/format';
import { linear, linePath, niceTicks } from '../../../lib/client/geometry';
import { useApi, useMounted } from '../../../lib/client/hooks';
import { estimateMaxHr, useMaxHr } from '../../../lib/client/maxhr';
import { describeCardio, type QuickAction } from '../../../lib/client/quicklog';
import { ScrubChart } from '../../../components/charts/Scrub';
import { AiPrefill, QuickLogBar } from '../../../components/coach/QuickLogBar';
import { ChannelBadge } from '../../../components/activity/Receipts';
import { CardioIcon } from '../../../components/ui/CadenceIcons';
import { Num } from '../../../components/ui/Num';
import { useToast } from '../../../components/ui/Toast';
import { cx, EmptyState, InlineError, LoadError, PageHeader, SectionHead, Segmented, Skeleton, SkeletonRows } from '../../../components/ui/kit';

const TYPES: CardioActivityType[] = ['run', 'walk', 'hike', 'cycle', 'indoor_cycle', 'row', 'swim', 'elliptical', 'stair'];
type RangeKey = '4' | '12' | '26';

const seg = (label: string, minutes: number | null, distance: number | null = null, unit: SegmentDraft['unit'] = 'km', targetZone: number | null = null): SegmentDraft => ({ id: uuid(), label, minutes, distance, unit, targetZone });

interface Template {
  name: string;
  blurb: string;
  type: CardioActivityType;
  note?: string;
  build: () => SegmentDraft[];
}

const TEMPLATES: Template[] = [
  { name: 'Zone 2 · 45 min Base', blurb: 'One steady aerobic block', type: 'run', build: () => [seg('Zone 2 steady', 45, null, 'km', 2)] },
  {
    name: '4×4 Norwegian VO₂max',
    blurb: '4 min hard / 3 min easy, four rounds',
    type: 'run',
    build: () => [seg('Warm-up', 10, null, 'km', 2), ...[1, 2, 3, 4].flatMap((n) => [seg(`Interval ${n}`, 4, null, 'km', 5), seg(`Recover ${n}`, 3, null, 'km', 2)]), seg('Cool-down', 5, null, 'km', 1)],
  },
  { name: 'Tempo · 25 min', blurb: 'Warm-up, 25 min tempo, cool-down', type: 'run', build: () => [seg('Warm-up', 10, null, 'km', 2), seg('Tempo', 25, null, 'km', 3), seg('Cool-down', 5, null, 'km', 1)] },
  { name: 'Incline 12 % Walk', blurb: '30 min treadmill climb', type: 'walk', note: 'Treadmill at 12 % incline', build: () => [seg('12 % incline', 30, null, 'km', 2)] },
  { name: '2000 m Row', blurb: 'The classic erg test piece', type: 'row', build: () => [seg('2000 m piece', null, 2000, 'm', 5)] },
];

export default function CardioPage() {
  const mounted = useMounted();
  const today = mounted ? localDate() : null;
  const [range, setRange] = useState<RangeKey>('12');
  const from = today ? addDays(today, -(Number(range) * 7 - 1)) : null;
  const overview = useApi(today && from ? `cardio:${from}:${today}` : null, (signal) => api.cardio.overview({ from: from ?? '', to: today ?? '', limit: 200 }, signal));
  const settings = useApi('settings', (signal) => api.settings.get(signal));
  const data = overview.data;

  return (
    <div>
      <PageHeader
        eyebrow="Cardio"
        title={
          <>
            Engine <span className="display-italic">work</span>.
          </>
        }
        lede="Distance, time and heart rate in; pace, zones and weekly volume out. Pace is always computed from what you logged — never typed, never guessed."
        actions={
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
        }
      />

      <QuickLogBar context="cardio" className="-mt-1 mb-6" />

      {overview.initial || !today ? (
        <div className="space-y-6">
          <Skeleton className="h-[220px] w-full rounded-3xl" />
          <SkeletonRows rows={5} />
        </div>
      ) : !data ? (
        <LoadError error={overview.error} what="your cardio" onRetry={overview.reload} />
      ) : (
        <div className="space-y-12">
          <section aria-label="Heart-rate zones">
            <SectionHead index="01" title="Heart-rate zones" sub="Five zones as shares of your max heart rate." />
            <ZonePanel data={data} birthYear={settings.data?.profile.birth_year ?? null} />
          </section>

          <section aria-label="Weekly volume and pace">
            <SectionHead index="02" title="Weekly volume & pace" sub="Bars are minutes moved; the line is average pace. Drag across the chart to read a week." />
            <WeeklyChart data={data} />
          </section>

          <section aria-label="Log cardio">
            <SectionHead index="03" title="Interval builder" sub="One activity or a whole batch. Stack segments, watch pace update, log it." />
            <Builder />
          </section>

          <section aria-label="Activities">
            <SectionHead index="04" title="Activities" aside={<span className="num text-[11.5px] text-ink-3">{data.activities.length} in range</span>} />
            <ActivityList data={data} />
          </section>
        </div>
      )}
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

  // Device max HR wins when set; otherwise the server's own 7-day zone totals are shown as-is.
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

  return (
    <div className="panel px-4 py-5 sm:px-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow">Last 7 days</p>
          <p className="mt-1 text-[30px] font-semibold leading-none text-ink">
            <Num value={covered > 0 ? covered : haveSource && totalWeek > 0 ? 0 : null} estimated unit="min in zones" why="Zones are estimated from each activity's average heart rate — a session spent partly in two zones lands in one." unknownTip="No heart-rate data in the last 7 days" />
          </p>
        </div>
        <label className="block">
          <span className="label">
            Max heart rate <span className="font-normal normal-case tracking-normal text-ink-3">· this device</span>
          </span>
          <span className="flex items-center gap-1.5">
            <input
              className="input input-sm input-num !w-[84px]"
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
              <button type="button" className="btn btn-quiet btn-sm" onClick={() => setMaxHr(estimate)} title="220 − age: a coarse estimate you can overwrite">
                Use ~{estimate}
              </button>
            ) : null}
          </span>
        </label>
      </div>

      {/* stacked bar */}
      <div className="mt-5 flex h-9 w-full overflow-hidden rounded-xl border border-line" role="img" aria-label={`Zone split: ${ZONES.map((z, i) => `zone ${z.zone} ${Math.round(minutes[i] ?? 0)} minutes`).join(', ')}`}>
        {covered + unknownMin === 0 ? (
          <span className="h-full w-full" style={{ background: 'var(--hatch)' }} />
        ) : (
          <>
            {ZONES.map((z, i) => {
              const m = minutes[i] ?? 0;
              return m > 0 ? (
                <span key={z.zone} className="grid h-full place-items-center text-[11px] font-bold text-white transition-[width] duration-500" style={{ width: `${(m / (covered + unknownMin)) * 100}%`, background: z.color }} title={`Zone ${z.zone} · ${z.name} · ${fmtTrim(m, 0)} min`}>
                  {m / (covered + unknownMin) > 0.08 ? `Z${z.zone}` : ''}
                </span>
              ) : null;
            })}
            {unknownMin > 0.5 ? <span className="h-full" style={{ width: `${(unknownMin / (covered + unknownMin)) * 100}%`, background: 'var(--hatch)' }} title={`${fmtTrim(unknownMin, 0)} min with no heart-rate data — unknown, not zone 1`} /> : null}
          </>
        )}
      </div>

      <ul className="mt-4 grid grid-cols-2 gap-x-5 gap-y-2.5 sm:grid-cols-5">
        {ZONES.map((z, i) => {
          const m = minutes[i] ?? 0;
          return (
            <li key={z.zone} className="flex items-start gap-2">
              <span className="mt-1 h-3 w-3 shrink-0 rounded-[4px]" style={{ background: z.color }} aria-hidden />
              <span className="min-w-0">
                <span className="block text-[12.5px] font-semibold text-ink">
                  Z{z.zone} · {z.name}
                </span>
                <span className="block text-[11.5px] text-ink-3">
                  {z.range}
                  {maxHr ? ` · ${Math.round(maxHr * [0, 0.6, 0.7, 0.8, 0.9][i]!)}${i < 4 ? `–${Math.round(maxHr * [0.6, 0.7, 0.8, 0.9, 1][i]!)}` : '+'} bpm` : ''}
                </span>
                <span className="num block text-[14px] font-semibold text-ink">
                  {haveSource ? fmtTrim(m, 0) : '—'} <span className="text-[10.5px] font-medium text-ink-3">min{covered > 0 ? ` · ${Math.round((m / covered) * 100)}%` : ''}</span>
                </span>
              </span>
            </li>
          );
        })}
      </ul>
      <p className="mt-4 border-t border-line pt-3 text-[12px] leading-snug text-ink-3">
        {local
          ? `Computed on this device with your max HR of ${maxHr} bpm.`
          : server
            ? 'Shown as computed by the server from its own reference max HR. Set yours above to re-compute here.'
            : 'No zone data yet. Log an activity with an average heart rate, and set a max heart rate above.'}{' '}
        {unknownMin > 0.5 ? `${fmtTrim(unknownMin, 0)} min this week have no heart rate and are hatched, not counted as easy.` : ''}
      </p>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── weekly chart

function WeeklyChart({ data }: { data: CardioOverviewDto }) {
  const weeks = useMemo(() => {
    const paceBy = new Map((data.weekly_series ?? []).map((w) => [w.week_start, w.avg_pace_s_per_km]));
    return data.weekly.map((w) => ({ ...w, pace: paceBy.get(w.week_start) ?? null }));
  }, [data.weekly, data.weekly_series]);

  if (weeks.length === 0) return <EmptyState title="No weeks to chart yet">Log an activity — or tap “Ran 5km in 24:30” in the bar above — and the first bar appears.</EmptyState>;

  const W = 760;
  const H = 280;
  const pad = { l: 44, r: 52, t: 18, b: 34 };
  const band = (W - pad.l - pad.r) / weeks.length;
  const barW = Math.min(46, band * 0.62);
  const maxMin = Math.max(30, ...weeks.map((w) => w.total_moving_s / 60));
  const ticks = niceTicks(0, maxMin, 4);
  const top = ticks[ticks.length - 1] ?? maxMin;
  const y = linear([0, Math.max(top, maxMin)], [H - pad.b, pad.t]);
  const xs = weeks.map((_, i) => pad.l + band * (i + 0.5));
  const paces = weeks.flatMap((w) => (w.pace !== null ? [w.pace] : []));
  const pLo = paces.length ? Math.min(...paces) : 0;
  const pHi = paces.length ? Math.max(...paces) : 1;
  const span = Math.max(20, pHi - pLo);
  // Faster (fewer seconds per km) sits higher.
  const py = linear([pLo - span * 0.2, pHi + span * 0.2], [pad.t + 8, H - pad.b - 8]);
  const pacePts = weeks.flatMap((w, i) => (w.pace !== null ? [{ x: xs[i] ?? 0, y: py(w.pace) }] : []));
  const r = data.rollups;

  return (
    <div className="panel px-3 py-4 sm:px-5">
      <dl className="mb-3 flex flex-wrap gap-x-8 gap-y-2 px-1">
        <Roll label="Time moving">
          <span className="num">{fmtDuration(r.total_moving_s)}</span>
        </Roll>
        <Roll label="Distance">
          <Num value={r.total_distance_m === null ? null : r.total_distance_m / 1000} decimals={1} unit="km" unknownTip="No activity in range recorded a distance" />
        </Roll>
        <Roll label="Avg pace">
          {r.avg_pace_s_per_km !== null ? <span className="num">{fmtPace(r.avg_pace_s_per_km)} /km</span> : <Num value={null} unknownTip="Needs at least one activity with a distance" />}
        </Roll>
        <Roll label="Avg heart rate">
          <Num value={r.avg_heart_rate} unit="bpm" unknownTip="No heart-rate data in range" />
        </Roll>
      </dl>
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
              <span className="block text-[10.5px] font-bold uppercase tracking-[0.1em] opacity-70">Week of {fmtDate(w.week_start)}</span>
              <span className="num block text-[13px] font-semibold">
                {Math.round(w.total_moving_s / 60)} min · {w.count} session{w.count === 1 ? '' : 's'}
              </span>
              <span className="num block">
                {w.total_distance_m !== null ? `${fmtTrim(w.total_distance_m / 1000, 1)} km` : 'distance —'} · {w.pace !== null ? `${fmtPace(w.pace)} /km` : 'pace —'}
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
                <text x={pad.l - 8} y={y(t)} textAnchor="end" dominantBaseline="central" fontSize={11} fontFamily="var(--font-mono)" fill="var(--ink-3)">
                  {t}
                </text>
              </g>
            ))}
            <text x={pad.l - 8} y={pad.t - 6} textAnchor="end" fontSize={9.5} fontWeight={700} letterSpacing="0.1em" fill="var(--ink-3)">
              MIN
            </text>
            <text x={W - pad.r + 8} y={pad.t - 6} fontSize={9.5} fontWeight={700} letterSpacing="0.1em" fill="var(--cobalt)">
              PACE
            </text>
            {paces.length > 0
              ? [pLo, pHi].filter((v, i, a) => a.indexOf(v) === i).map((v) => (
                  <text key={v} x={W - pad.r + 8} y={py(v)} dominantBaseline="central" fontSize={11} fontFamily="var(--font-mono)" fill="var(--cobalt)">
                    {fmtPace(v)}
                  </text>
                ))
              : null}
            {active !== null ? <rect x={(xs[active] ?? 0) - band / 2} y={pad.t} width={band} height={H - pad.t - pad.b} fill="var(--ink)" opacity={0.05} rx={6} /> : null}
            {weeks.map((w, i) => {
              const m = w.total_moving_s / 60;
              const h = Math.max(m > 0 ? 2 : 0, y(0) - y(m));
              const cx0 = xs[i] ?? 0;
              return (
                <g key={w.week_start}>
                  <rect x={cx0 - barW / 2} y={y(0) - h} width={barW} height={h} rx={5} fill="var(--accent)" opacity={active === null || active === i ? 1 : 0.42} style={{ transition: 'opacity 160ms' }} />
                  {weeks.length <= 14 || i % 2 === 0 ? (
                    <text x={cx0} y={H - pad.b + 16} textAnchor="middle" fontSize={10.5} fontFamily="var(--font-mono)" fill={active === i ? 'var(--ink)' : 'var(--ink-3)'}>
                      {fmtDate(w.week_start, { weekday: false })}
                    </text>
                  ) : null}
                </g>
              );
            })}
            {pacePts.length > 1 ? <path d={linePath(pacePts)} fill="none" stroke="var(--cobalt)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" /> : null}
            {weeks.map((w, i) =>
              w.pace !== null ? <circle key={w.week_start} cx={xs[i] ?? 0} cy={py(w.pace)} r={active === i ? 5.2 : 3.4} fill="var(--bg)" stroke="var(--cobalt)" strokeWidth={2} style={{ transition: 'r 160ms var(--ease-bounce)' }} /> : null,
            )}
          </>
        )}
      </ScrubChart>
      <p className="mt-2 px-1 text-[11.5px] text-ink-3">Pace is averaged only over activities with a distance; a week without one shows no point rather than a zero. Higher on the pace axis is faster.</p>
    </div>
  );
}

function Roll({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="eyebrow !text-[10px]">{label}</dt>
      <dd className="mt-0.5 text-[20px] font-semibold leading-none text-ink">{children}</dd>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── builder

interface Staged {
  id: string;
  input: CardioInput;
}

function Builder() {
  const toast = useToast();
  const [type, setType] = useState<CardioActivityType>('run');
  const [segments, setSegments] = useState<SegmentDraft[]>(() => [seg('Main', 30)]);
  const [avgHr, setAvgHr] = useState('');
  const [maxHr, setMaxHr] = useState('');
  const [rpe, setRpe] = useState<number | null>(null);
  const [when, setWhen] = useState('');
  const [note, setNote] = useState('');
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
    const plan = segments.length > 1 ? segments.map((s) => `${s.label || 'Segment'} ${s.minutes !== null ? `${fmtTrim(s.minutes, 1)}′` : ''}${s.distance ? ` ${fmtTrim(s.distance, 2)} ${s.unit}` : ''}${s.targetZone ? ` Z${s.targetZone}` : ''}`.trim()).join(' · ') : '';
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
    return hr !== null && mx !== null && mx < hr ? 'Max heart rate cannot be lower than the average.' : null;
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
    setSegments([seg('Main', a.input.duration_s > 0 ? Number((a.input.duration_s / 60).toFixed(2)) : null, a.input.distance?.value ?? null, unit === 'mi' || unit === 'm' ? unit : 'km')]);
    setAvgHr(a.input.avg_heart_rate ? String(a.input.avg_heart_rate) : '');
    setMaxHr(a.input.max_heart_rate ? String(a.input.max_heart_rate) : '');
    setRpe(a.input.rpe ?? null);
    return true;
  };

  return (
    <div className="grid gap-6 lg:grid-cols-12">
      <div className="lg:col-span-8">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <AiPrefill example="Ran 5km in 24:30 avg hr 156" onPlan={prefill} />
        </div>

        <div role="radiogroup" aria-label="Activity type" className="flex flex-wrap gap-1.5">
          {TYPES.map((t) => (
            <button key={t} type="button" role="radio" aria-checked={type === t} data-on={type === t} data-tone="accent" className="pill tactile" onClick={() => setType(t)}>
              <CardioIcon type={t} size={15} live={type === t} /> {ACTIVITY_LABEL[t]}
            </button>
          ))}
        </div>

        <div className="mt-4">
          <span className="label">Start from a template</span>
          <div className="flex flex-wrap gap-1.5">
            {TEMPLATES.map((t) => (
              <button
                key={t.name}
                type="button"
                className="pill tactile border-dashed"
                title={t.blurb}
                onClick={() => {
                  setType(t.type);
                  setSegments(t.build());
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
              <li key={s.id} className="grid grid-cols-[1fr_1fr] gap-2 rounded-xl border border-line p-2 sm:grid-cols-[1fr_84px_84px_70px_70px_60px] sm:border-0 sm:p-0">
                <input className="input input-sm col-span-2 sm:col-span-1" aria-label={`Segment ${i + 1} label`} value={s.label} maxLength={40} onChange={(e) => patch(s.id, { label: e.target.value })} />
                <input className="input input-sm input-num" inputMode="decimal" placeholder="min" aria-label={`Segment ${i + 1} minutes`} value={s.minutes ?? ''} onChange={(e) => patch(s.id, { minutes: toNumber(e.target.value) })} />
                <input className="input input-sm input-num" inputMode="decimal" placeholder="—" aria-label={`Segment ${i + 1} distance`} value={s.distance ?? ''} onChange={(e) => patch(s.id, { distance: toNumber(e.target.value) })} />
                <select className="input input-sm" aria-label={`Segment ${i + 1} distance unit`} value={s.unit} onChange={(e) => patch(s.id, { unit: e.target.value as SegmentDraft['unit'] })}>
                  <option value="km">km</option>
                  <option value="mi">mi</option>
                  <option value="m">m</option>
                </select>
                <select className="input input-sm" aria-label={`Segment ${i + 1} target zone`} value={s.targetZone ?? ''} onChange={(e) => patch(s.id, { targetZone: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">—</option>
                  {ZONES.map((z) => (
                    <option key={z.zone} value={z.zone}>
                      Z{z.zone}
                    </option>
                  ))}
                </select>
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
          <button type="button" className="btn btn-quiet btn-sm mt-2" disabled={segments.length >= 24} onClick={() => setSegments((list) => [...list, seg(`Segment ${list.length + 1}`, 5)])}>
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

      {/* live summary */}
      <aside className="lg:col-span-4">
        <div className="panel sticky top-24 px-5 py-5">
          <p className="eyebrow flex items-center gap-2">
            <CardioIcon type={type} size={16} live /> {ACTIVITY_LABEL[type]} · live
          </p>
          <p className="kin mt-2 text-[58px] leading-[0.9] text-ink" style={{ fontVariantNumeric: 'tabular-nums' }}>
            {fmtClock(Math.round(pace.movingSeconds))}
          </p>
          <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3">
            <Roll label="Distance">
              <Num value={pace.distanceM > 0 ? pace.distanceM / 1000 : null} decimals={2} unit="km" unknownTip="No segment has a distance yet" />
            </Roll>
            <Roll label="Speed">
              <Num value={pace.kmh} decimals={1} unit="km/h" unknownTip="Needs a distance and a time" />
            </Roll>
            <Roll label="Pace / km">{pace.secondsPerKm !== null ? <span className="num">{fmtPace(pace.secondsPerKm)}</span> : <Num value={null} unknownTip="Needs a distance and a time" />}</Roll>
            <Roll label="Pace / mi">{pace.secondsPerMile !== null ? <span className="num">{fmtPace(pace.secondsPerMile)}</span> : <Num value={null} unknownTip="Needs a distance and a time" />}</Roll>
          </dl>
          {pace.missingSegments > 0 && pace.distanceM > 0 ? (
            <p className="mt-3 text-[11.5px] leading-snug text-attn">
              <span className="num">{pace.missingSegments}</span> segment{pace.missingSegments === 1 ? ' has' : 's have'} no distance — left unknown, not counted as zero.
            </p>
          ) : null}
          {hrProblem ? <p className="mt-3 text-[12px] text-err">{hrProblem}</p> : null}
          {error ? <InlineError error={error} /> : null}

          <button type="button" className="btn btn-primary tactile mt-4 w-full" disabled={!input || busy !== null || hrProblem !== null} onClick={() => input && void logMany([input], 'one')}>
            {busy === 'one' ? <Loader2 size={15} className="animate-spin" /> : null} Log this {ACTIVITY_LABEL[type]?.toLowerCase()}
          </button>
          <button type="button" className="btn tactile mt-2 w-full" disabled={!input || busy !== null || hrProblem !== null} onClick={() => input && setBatch((list) => [...list, { id: uuid(), input }])}>
            <Layers size={14} /> Add to batch
          </button>
          {!input ? <p className="mt-2 text-[11.5px] text-ink-3">Give at least one segment a duration.</p> : null}

          {batch.length > 0 ? (
            <div className="rise mt-4 border-t border-line pt-3">
              <p className="eyebrow">
                Batch · <span className="num">{batch.length}</span>
              </p>
              <ul className="mt-2 space-y-1.5">
                {batch.map((b) => (
                  <li key={b.id} className="flex items-center gap-2 text-[12.5px]">
                    <CardioIcon type={b.input.activity_type} size={15} />
                    <span className="num min-w-0 flex-1 truncate text-ink-2">{describeCardio(b.input)}</span>
                    <button type="button" className="btn btn-quiet btn-icon btn-sm" aria-label="Remove from batch" onClick={() => setBatch((list) => list.filter((x) => x.id !== b.id))}>
                      <X size={12} />
                    </button>
                  </li>
                ))}
              </ul>
              <button type="button" className="btn btn-ink tactile mt-3 w-full" disabled={busy !== null} onClick={() => void logMany(batch.map((b) => b.input), 'batch')}>
                {busy === 'batch' ? <Loader2 size={15} className="animate-spin" /> : null} Log all {batch.length}
              </button>
            </div>
          ) : null}
        </div>
      </aside>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────── list

function ActivityList({ data }: { data: CardioOverviewDto }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  if (data.activities.length === 0) return <EmptyState title="Nothing in this range">Widen the range above, or log the first one with the builder.</EmptyState>;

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
        <li key={a.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5 py-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-surface">
            <CardioIcon type={a.activity_type} size={21} />
          </span>
          <div className="min-w-[150px] flex-1">
            <p className="text-[14.5px] font-semibold text-ink">
              {ACTIVITY_LABEL[a.activity_type] ?? a.activity_type} <span className="ml-1 text-[12px] font-normal text-ink-3">{fmtDate(a.local_date)}</span>
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <ChannelBadge channel={a.source_channel === 'agent' ? 'agent' : a.source_channel === 'mcp' ? 'mcp' : 'manual'} />
              {a.notes ? <span className="max-w-[320px] truncate text-[11.5px] text-ink-3">{a.notes}</span> : null}
            </p>
          </div>
          <Cell label="Distance">
            <Num value={a.distance_m === null ? null : a.distance_m / 1000} decimals={2} unit="km" unknownTip="No distance recorded for this activity" />
          </Cell>
          <Cell label="Time">
            <span className="num">{fmtClock(a.duration_s)}</span>
          </Cell>
          <Cell label="Pace">{a.avg_pace_s_per_km !== null ? <span className="num">{fmtPace(a.avg_pace_s_per_km)}</span> : <Num value={null} unknownTip="Pace needs a distance" />}</Cell>
          <Cell label="Avg HR">
            <Num value={a.avg_heart_rate} unknownTip="No heart rate recorded" />
          </Cell>
          <Cell label="Energy">
            <Num value={a.energy_kcal_estimate} estimated unit="kcal" why="Estimated from activity type, duration and bodyweight (MET) — not a measurement" unknownTip="No estimate available" />
          </Cell>
          <button type="button" className={cx('btn btn-quiet btn-icon btn-sm shrink-0')} aria-label={`Remove this ${ACTIVITY_LABEL[a.activity_type] ?? 'activity'}`} disabled={busy === a.id} onClick={() => void remove(a)}>
            {busy === a.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Cell({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="w-[76px] shrink-0">
      <p className="text-[9.5px] font-bold uppercase tracking-[0.1em] text-ink-3">{label}</p>
      <p className="mt-0.5 text-[14px] font-semibold text-ink">{children}</p>
    </div>
  );
}

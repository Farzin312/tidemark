'use client';

import { Camera, Plus } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { api, type ProgressOverviewDto } from '../../../lib/client/api';
import { useUnits, kgToDisplay } from '../../../lib/client/units';
import { addDays, fmt, fmtDate, titleCase } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { useCoach } from '../../../components/coach/CoachProvider';
import { AttachButton } from '../../../components/coach/VisionAttach';
import { AchievementsHub } from '../../../components/gamification/AchievementsHub';
import { TideCompanionCard } from '../../../components/gamification/TideCompanionCard';
import { Backfill } from '../../../components/progress/Backfill';
import { measurementDisplay, MeasurementHistory, type MeasurementHistoryRow } from '../../../components/progress/MeasurementHistory';
import { TdeeMath } from '../../../components/progress/TdeeMath';
import { WeightChart } from '../../../components/progress/WeightChart';
import { StreakStrip } from '../../../components/today/StreakStrip';
import { IconScaleWave, IconSpark, IconTrophyCrest, PrMedal } from '../../../components/ui/CadenceIcons';
import { Delta, Num } from '../../../components/ui/Num';
import { LoadError, Meter, PageHeader, SectionHead, Segmented, Sheet, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

type Zoom = '14' | '30' | '90';
type ProgressTab = 'weight' | 'expenditure' | 'consistency' | 'awards';

const METRIC_LABEL: Record<string, string> = {
  body_weight: 'Weight',
  body_fat_pct: 'Body fat',
  waist: 'Waist',
  hips: 'Hips',
  chest: 'Chest',
  neck: 'Neck',
  upper_arm: 'Upper arm',
  forearm: 'Forearm',
  thigh: 'Thigh',
  calf: 'Calf',
  resting_heart_rate: 'Resting HR',
};

export default function ProgressPage() {
  return <Suspense fallback={<SkeletonRows rows={4} />}><ProgressViews /></Suspense>;
}

function ProgressViews() {
  const requested = useSearchParams().get('tab');
  const tab: ProgressTab = requested === 'awards' || requested === 'expenditure' || requested === 'consistency' ? requested : 'weight';
  const setTab = (next: ProgressTab) => {
    const query = new URLSearchParams(window.location.search);
    if (next === 'weight') query.delete('tab');
    else query.set('tab', next);
    const suffix = query.toString();
    window.history.replaceState(null, '', window.location.pathname + (suffix ? '?' + suffix : '') + window.location.hash);
  };
  const [zoom, setZoom] = useState<Zoom>('30');
  const [logOpen, setLogOpen] = useState(false);
  const overview = useApi(tab === 'awards' ? null : `progress:${zoom}`, (signal) => api.progress.overview(Number(zoom), signal));
  // The calendar summary carries the streaks (and the server's own "today") on servers that compute them.
  const calendar = useApi(tab === 'consistency' ? 'calendar:current' : null, (signal) => api.calendar.month(undefined, signal));
  const coach = useCoach();
  const units = useUnits();
  const router = useRouter();
  const data = overview.data;
  const streaks = calendar.data?.streaks ?? null;
  const serverToday = calendar.data?.today ?? '';

  const handleMeasurementRemoved = (row: MeasurementHistoryRow) => {
    overview.setData((prev) => {
      if (!prev) return prev;
      if (row.metric === 'body_weight') {
        return {
          ...prev,
          weight: {
            ...prev.weight,
            observations: prev.weight.observations.filter((o) => {
              const maybeId = (o as { id?: string }).id;
              if (row.id && maybeId) return maybeId !== row.id;
              return !(o.measured_at === row.measured_at && o.value === row.value);
            }),
          },
        };
      }
      return {
        ...prev,
        measurements: prev.measurements.filter((m) => !(m.metric === row.metric && m.local_date === row.local_date && m.latest_value === row.value)),
      };
    });
  };

  return (
    <div className="@container/progress">
      <PageHeader
        title="Progress"
        art={tab === 'awards' ? <IconTrophyCrest size={46} tone="gold" /> : <IconScaleWave size={46} tone="cobalt" />}
        lede="Track your trends, review your training, and see what Tide has earned."
        actions={
          <button type="button" className="btn btn-primary tactile" onClick={() => setLogOpen(true)}>
            <Plus size={15} /> Log measurement
          </button>
        }
      />

      <ViewTabs
        className="gap-3 sm:gap-6"
        label="Progress views"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'weight', label: 'Weight' },
          { value: 'expenditure', label: 'Expenditure' },
          { value: 'consistency', label: 'Consistency' },
          { value: 'awards', label: 'Tide & Awards' },
        ]}
      />

      {tab !== 'awards' && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Segmented
            label="Zoom"
            size="sm"
            value={zoom}
            onChange={setZoom}
            options={[
              { value: '14', label: '14 D' },
              { value: '30', label: '30 D' },
              { value: '90', label: '90 D' },
            ]}
          />
          {(tab === 'weight' || tab === 'expenditure') && (
            <button type="button" className="btn btn-sm tactile" onClick={() => coach.compose('Explain my weight trend and expenditure.', 'tdee')}><IconSpark size={14} /> Ask Coach why</button>
          )}
          {tab === 'weight' && (
            <AttachButton className="btn btn-sm tactile" label="Read a scale photo with Coach" disabled={coach.busy} onFile={(file) => {
              coach.setOpen(true);
              void coach.sendImage(file, 'Read this scale photo.');
            }}><Camera size={14} /> Read scale photo</AttachButton>
          )}
        </div>
      )}

      {tab === 'awards' ? <AwardsView /> : overview.initial || !units.ready ? (
        <div className="space-y-6">
          <Skeleton className="h-[360px] w-full rounded-3xl" />
          <SkeletonRows rows={4} />
        </div>
      ) : !data ? (
        <LoadError error={overview.error} what="your progress" onRetry={overview.reload} />
      ) : (
        <div>
          {tab === 'weight' ? (
            <div role="tabpanel" aria-label="Weight trend and measurement history" className="animate-enter grid min-w-0 gap-4 pt-5 @3xl/progress:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
              <section className="card min-w-0 p-4 sm:p-5">
                <SectionHead
                  title="Weight trend"
                  aside={<span className="num text-[11.5px] text-ink-3">{`${fmtDate(data.range.from, { weekday: false })} – ${fmtDate(data.range.to, { weekday: false })}`}</span>}
                />
                <div aria-busy={overview.loading}>
                  <WeightChart weight={data.weight} onOpenLog={() => setLogOpen(true)} />
                </div>
              </section>

              <LatestBodyMetrics data={data} />

              <section className="@3xl/progress:col-span-2 mt-2 min-w-0">
                <SectionHead
                  title="Measurement history"
                  sub="Recorded weights, body fat %, and body metrics."
                  aside={<span className="num text-[11.5px] text-ink-3">{zoom}d</span>}
                />
                <MeasurementHistory data={data} onRemoved={handleMeasurementRemoved} onOpenLog={() => setLogOpen(true)} />
              </section>
            </div>
          ) : null}

          {tab === 'expenditure' ? (
            <section role="tabpanel" aria-label="Expenditure" className="animate-enter pt-6">
              <SectionHead title="Expenditure" />
              <TdeeMath tdee={data.tdee} weight={data.weight} warnings={data.warnings} />
            </section>
          ) : null}

          {tab === 'consistency' ? (
            <section role="tabpanel" aria-label="Measurements and consistency" className="animate-enter pt-6">
              {streaks ? (
                <StreakStrip streaks={streaks} today={serverToday} onPick={(day) => router.push(day === serverToday ? '/' : `/?date=${day}`)} className="card mb-5 min-w-0 p-4 sm:p-5" />
              ) : null}
              <SectionHead title="Measurements & consistency" aside={<span className="num text-[11.5px] text-ink-3">{zoom}d</span>} />
              <Glance data={data} onOpenLog={() => setLogOpen(true)} />
            </section>
          ) : null}
        </div>
      )}

      <Sheet open={logOpen} onClose={() => setLogOpen(false)} eyebrow="Log & backfill" title="Log measurements" width={640}>
        {logOpen && units.ready ? (
          <Backfill onSaved={() => setLogOpen(false)} />
        ) : <SkeletonRows rows={3} />}
      </Sheet>
    </div>
  );
}

function AwardsView() {
  const awards = useApi('gamification', (signal) => api.gamification.get(signal));
  return (
    <section role="tabpanel" aria-label="Tide & Awards" aria-busy={awards.loading} className="animate-enter space-y-6 pt-5">
      {awards.data ? (
        <>
          <TideCompanionCard summary={awards.data} hideTrophyLink />
          <AchievementsHub summary={awards.data} />
        </>
      ) : awards.initial ? (
        <><Skeleton className="h-52 w-full rounded-2xl" /><SkeletonRows rows={3} /></>
      ) : <LoadError error={awards.error} what="Tide and your awards" onRetry={awards.reload} />}
    </section>
  );
}

function LatestBodyMetrics({ data }: { data: ProgressOverviewDto }) {
  const units = useUnits();
  const weights = [...data.weight.observations].sort((a, b) => b.measured_at.localeCompare(a.measured_at));
  const latest = weights[0];
  const prior = latest && weights.find((w) => w.local_date <= addDays(latest.local_date, -30));
  const weight = latest && {
    latest_value: latest.value, unit: data.weight.unit, local_date: latest.local_date,
    change_30d: prior ? latest.value - prior.value : null,
  };

  return (
    <section className="card min-w-0 p-4 sm:p-5">
      <SectionHead title="Latest body metrics" />
      <dl className="grid grid-cols-2 gap-x-3 gap-y-5 @3xl/progress:grid-cols-1 @3xl/progress:divide-y @3xl/progress:divide-line">
        {['body_weight', 'body_fat_pct', 'waist', 'resting_heart_rate'].map((key) => {
          const metric = key === 'body_weight' ? weight : data.measurements.find((m) => m.metric === key);
          const reading = metric && measurementDisplay(metric.latest_value, metric.unit, units);
          const delta = metric?.change_30d != null ? measurementDisplay(metric.change_30d, metric.unit, units) : null;
          const decimals = reading?.unit === 'bpm' ? 0 : 1;
          return (
            <div key={key} className="@3xl/progress:pt-3 @3xl/progress:first:pt-0">
              <dt className="text-[13px] font-medium text-ink-2">{METRIC_LABEL[key]}</dt>
              <dd className="mt-1 text-[22px] font-semibold leading-tight">
                {units.ready ? <Num value={reading?.value} unit={reading?.unit} decimals={decimals} unknownTip="No reading available" /> : <Skeleton className="h-6 w-16" />}
              </dd>
              {metric && <dd className="num mt-1 text-xs text-ink-3">{fmtDate(metric.local_date, { weekday: false })}</dd>}
              {units.ready && delta && <dd className="mt-1 text-xs text-ink-2"><Delta value={delta.value} decimals={decimals} unit={delta.unit === '%' ? 'pp' : delta.unit} /> over 30d</dd>}
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function Glance({ data, onOpenLog }: { data: ProgressOverviewDto; onOpenLog: () => void }) {
  const units = useUnits();
  const volume = kgToDisplay(data.training.total_volume_kg, units.load_unit);
  const n = data.nutrition;
  const t = data.training;
  return (
    <div className="grid gap-4 @3xl/progress:grid-cols-3">
      <div className="card min-w-0 p-4" data-tone="cobalt">
        <p className="eyebrow">Body measurements</p>
        {data.measurements.length === 0 ? (
          <div className="mt-3 space-y-3">
            <p className="text-[13px] leading-snug text-ink-3">Track waist, body fat, or resting HR alongside scale trends.</p>
            <button type="button" className="btn btn-sm tactile" onClick={onOpenLog}>
              <Plus size={13} /> Log measurement
            </button>
          </div>
        ) : (
          <ul className="mt-3 divide-y divide-line border-t border-line">
            {data.measurements.map((m) => {
              const display = measurementDisplay(m.latest_value, m.unit, units);
              return (
                <li key={m.metric} className="flex items-baseline justify-between gap-3 py-2.5">
                  <span className="min-w-0">
                    <span className="block truncate text-[13.5px] font-semibold text-ink">{METRIC_LABEL[m.metric] ?? titleCase(m.metric.replace(/_/g, ' '))}</span>
                    <span className="block text-[11px] text-ink-3">{fmtDate(m.local_date)}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className="block text-[18px] font-semibold text-ink">
                      <Num value={display.value} decimals={m.unit === 'bpm' ? 0 : 1} unit={display.unit} />
                    </span>
                    <span className="block text-[11px] text-ink-3">
                      30d <Delta value={m.change_30d === null ? null : measurementDisplay(m.change_30d, m.unit, units).value} decimals={1} />
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="card min-w-0 p-4">
        <p className="eyebrow">Diary coverage</p>
        <p className="mt-3 text-[28px] font-semibold leading-none text-ink sm:text-[30px]">
          <span className="num">{n.days_complete}</span>
          <span className="num text-[15px] font-medium text-ink-3"> / {n.days_in_range} reviewed</span>
        </p>
        <div className="mt-3">
          <Meter value={n.days_complete} max={n.days_in_range} tone="ink" height={5} label="Reviewed diary days" />
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4">
          <div>
            <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Partial days</dt>
            <dd className="num mt-0.5 text-[17px] font-semibold text-ink">{n.days_partial}</dd>
          </div>
          <div>
            <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">On target</dt>
            <dd className="mt-0.5 text-[17px] font-semibold text-ink">
              <Num value={n.target_adherence_pct} decimals={0} unit="%" unknownTip="Needs an active nutrition goal and a reviewed day" />
            </dd>
          </div>
        </dl>
      </div>

      <div className="card min-w-0 p-4" data-tone="gold">
        <p className="eyebrow">Training</p>
        <p className="mt-3 text-[28px] font-semibold leading-none text-ink sm:text-[30px]">
          <span className="num">{t.sessions_completed}</span>
          <span className="num text-[15px] font-medium text-ink-3"> sessions{t.sessions_planned !== null ? ` / ${t.sessions_planned}` : ''}</span>
        </p>
        <div className="mt-3">
          <Meter value={t.sessions_planned !== null ? t.sessions_completed : null} max={t.sessions_planned} tone="accent" height={5} label="Sessions completed against plan" />
        </div>
        <dl className="mt-4 grid grid-cols-3 gap-3 border-t border-line pt-4">
          <div>
            <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Sets</dt>
            <dd className="num mt-0.5 text-[17px] font-semibold text-ink">{fmt(t.total_sets)}</dd>
          </div>
          <div>
            <dt className="text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">Volume</dt>
            <dd className="mt-0.5 text-[17px] font-semibold text-ink">
              <Num value={volume >= 1000 ? volume / 1000 : volume} decimals={volume >= 1000 ? 1 : 0} unit={volume < 1000 ? units.load_unit : units.load_unit === 'lb' ? 'klb' : 't'} />
            </dd>
          </div>
          <div>
            <dt className="flex items-center gap-1 text-[10.5px] font-bold uppercase tracking-[0.1em] text-ink-3">
              <PrMedal flag="e1rm" size={13} /> PRs
            </dt>
            <dd className="num mt-0.5 text-[17px] font-semibold text-ink">{t.prs.length}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

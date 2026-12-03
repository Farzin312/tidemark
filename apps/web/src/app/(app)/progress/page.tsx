'use client';

import { ArrowRight, Camera, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { api, type ProgressOverviewDto } from '../../../lib/client/api';
import { useUnits, displayToKg, kgToDisplay, kcalToDisplay, weightDeltaUnit } from '../../../lib/client/units';
import { addDays, fmt, fmtDate, titleCase } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { useCoach } from '../../../components/coach/CoachProvider';
import { AttachButton } from '../../../components/coach/VisionAttach';
import { AchievementsHub } from '../../../components/gamification/AchievementsHub';
import { TideCompanionCard } from '../../../components/gamification/TideCompanionCard';
import { TideMascot } from '../../../components/mascot/TideMascot';
import { Backfill } from '../../../components/progress/Backfill';
import { measurementDisplay, MeasurementHistory, type MeasurementHistoryRow } from '../../../components/progress/MeasurementHistory';
import { TdeeMath } from '../../../components/progress/TdeeMath';
import { WeightChart } from '../../../components/progress/WeightChart';
import { StreakStrip } from '../../../components/today/StreakStrip';
import { IconBarbell, IconFuelFlame, IconScaleWave, IconSpark, IconTrophyCrest, PR_LABEL, PrMedal } from '../../../components/ui/CadenceIcons';
import { Delta, Num } from '../../../components/ui/Num';
import { EmptyState, LoadError, Meter, PageHeader, SectionHead, Segmented, Sheet, Skeleton, SkeletonRows, StatCard, ViewTabs } from '../../../components/ui/kit';

type Zoom = '14' | '30' | '90';
type ProgressTab = 'overview' | 'weight' | 'strength' | 'measurements' | 'awards';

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

const TDEE_METHOD_LABEL: Record<string, string> = {
  cold_start_mifflin: 'Cold-start baseline',
  blended: 'Blended model',
  energy_balance: 'Energy balance',
};

function parseTab(requested: string | null): ProgressTab {
  if (requested === 'awards') return 'awards';
  if (requested === 'weight' || requested === 'expenditure') return 'weight';
  if (requested === 'strength') return 'strength';
  if (requested === 'measurements') return 'measurements';
  return 'overview';
}

export default function ProgressPage() {
  return (
    <Suspense fallback={<SkeletonRows rows={4} />}>
      <ProgressViews />
    </Suspense>
  );
}

function ProgressViews() {
  const requested = useSearchParams().get('tab');
  const [tab, setTabState] = useState<ProgressTab>(() => parseTab(requested));
  useEffect(() => {
    setTabState(parseTab(requested));
  }, [requested]);

  const setTab = (next: ProgressTab) => {
    setTabState(next);
    const query = new URLSearchParams(window.location.search);
    if (next === 'overview') query.delete('tab');
    else query.set('tab', next);
    const suffix = query.toString();
    window.history.replaceState(null, '', window.location.pathname + (suffix ? '?' + suffix : '') + window.location.hash);
  };

  const [zoom, setZoom] = useState<Zoom>('30');
  const [logOpen, setLogOpen] = useState(false);
  const overview = useApi(tab === 'awards' ? null : `progress:${zoom}`, (signal) => api.progress.overview(Number(zoom), signal));
  // The calendar summary carries the streaks (and the server's own "today") on servers that compute them.
  const calendar = useApi(tab === 'overview' ? 'calendar:current' : null, (signal) => api.calendar.month(undefined, signal));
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
        lede="Weight trends, adaptive expenditure, strength milestones, and Tide awards."
        actions={
          <button type="button" className="btn btn-primary tactile" onClick={() => setLogOpen(true)}>
            <Plus size={15} /> Log measurement
          </button>
        }
      />

      <ViewTabs
        className="gap-4 sm:gap-6"
        label="Progress views"
        value={tab}
        onChange={setTab}
        options={[
          { value: 'overview', label: 'Overview' },
          { value: 'weight', label: 'Weight & TDEE' },
          { value: 'strength', label: 'Strength' },
          { value: 'measurements', label: 'Measurements' },
          { value: 'awards', label: 'Awards' },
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
          {(tab === 'overview' || tab === 'weight') && (
            <button type="button" className="btn btn-sm tactile" onClick={() => coach.compose('Explain my weight trend and expenditure.', 'tdee')}>
              <IconSpark size={14} /> Ask Coach why
            </button>
          )}
          {(tab === 'overview' || tab === 'weight' || tab === 'measurements') && (
            <AttachButton
              className="btn btn-sm tactile"
              label="Read a scale photo with Coach"
              disabled={coach.busy}
              onFile={(file) => {
                coach.setOpen(true);
                void coach.sendImage(file, 'Read this scale photo.');
              }}
            >
              <Camera size={14} /> Read scale photo
            </AttachButton>
          )}
        </div>
      )}

      {tab === 'awards' ? (
        <AwardsView />
      ) : overview.initial || !units.ready ? (
        <div className="mt-5 space-y-6">
          <div className="grid grid-cols-2 gap-3 @3xl/progress:grid-cols-4">
            <Skeleton className="h-[108px] w-full rounded-[18px]" />
            <Skeleton className="h-[108px] w-full rounded-[18px]" />
            <Skeleton className="h-[108px] w-full rounded-[18px]" />
            <Skeleton className="h-[108px] w-full rounded-[18px]" />
          </div>
          <Skeleton className="h-[320px] w-full rounded-2xl" />
          <SkeletonRows rows={3} />
        </div>
      ) : !data ? (
        <div className="mt-5">
          <LoadError error={overview.error} what="your progress" onRetry={overview.reload} />
        </div>
      ) : (
        <div className="mt-5">
          {tab === 'overview' ? (
            <div role="tabpanel" aria-label="Progress overview" className="animate-enter space-y-2">
              <OverviewKpiStrip data={data} zoom={zoom} />

              <section className="band mt-5">
                <SectionHead
                  title="Weight trend"
                  aside={
                    <div className="flex items-center gap-3">
                      <span className="num hidden text-[12px] text-ink-3 sm:inline">
                        {fmtDate(data.range.from, { weekday: false })} – {fmtDate(data.range.to, { weekday: false })}
                      </span>
                      <button type="button" className="link-target text-[12.5px] font-semibold text-accent-ink hover:underline" onClick={() => setTab('weight')}>
                        Weight &amp; TDEE <ArrowRight size={13} aria-hidden />
                      </button>
                    </div>
                  }
                />
                <div aria-busy={overview.loading}>
                  <WeightChart weight={data.weight} onOpenLog={() => setLogOpen(true)} />
                </div>
              </section>

              {streaks ? (
                <section className="band">
                  <StreakStrip streaks={streaks} today={serverToday} onPick={(day) => router.push(day === serverToday ? '/' : `/?date=${day}`)} />
                </section>
              ) : null}

              <section className="band">
                <SectionHead title="Nutrition & training consistency" aside={<span className="num text-[12px] text-ink-3">{zoom}d window</span>} />
                <ConsistencySplit data={data} onOpenStrength={() => setTab('strength')} />
              </section>
            </div>
          ) : null}

          {tab === 'weight' ? (
            <div role="tabpanel" aria-label="Weight and adaptive expenditure" className="animate-enter">
              <section className="band first:border-t-0 first:pt-0">
                <SectionHead
                  title="Weight trend"
                  aside={
                    <span className="num text-[12px] text-ink-3">
                      {fmtDate(data.range.from, { weekday: false })} – {fmtDate(data.range.to, { weekday: false })}
                    </span>
                  }
                />
                <div aria-busy={overview.loading}>
                  <WeightChart weight={data.weight} onOpenLog={() => setLogOpen(true)} />
                </div>
              </section>

              <section className="band">
                <SectionHead title="Adaptive expenditure" sub="How your logged intake and smoothed weight trend update daily TDEE." />
                <TdeeMath tdee={data.tdee} weight={data.weight} warnings={data.warnings} />
              </section>
            </div>
          ) : null}

          {tab === 'strength' ? (
            <div role="tabpanel" aria-label="Strength progress" className="animate-enter space-y-2">
              <StrengthView data={data} zoom={zoom} />
            </div>
          ) : null}

          {tab === 'measurements' ? (
            <div role="tabpanel" aria-label="Body measurements and history" className="animate-enter">
              <section className="band first:border-t-0 first:pt-0">
                <SectionHead title="Latest body metrics" sub="Most recent readings and 30-day change across tracked metrics." />
                <LatestBodyMetrics data={data} />
              </section>

              <section className="band">
                <SectionHead
                  title="Measurement history"
                  sub="Recorded weights, body fat %, and girth measurements."
                  aside={<span className="num text-[12px] text-ink-3">{zoom}d</span>}
                />
                <MeasurementHistory data={data} onRemoved={handleMeasurementRemoved} onOpenLog={() => setLogOpen(true)} />
              </section>
            </div>
          ) : null}
        </div>
      )}

      <Sheet open={logOpen} onClose={() => setLogOpen(false)} eyebrow="Log & backfill" title="Log measurements" width={640}>
        {logOpen && units.ready ? <Backfill onSaved={() => setLogOpen(false)} /> : <SkeletonRows rows={3} />}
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
          <TideCompanionCard summary={awards.data} hideTrophyLink hideQuests />
          <AchievementsHub summary={awards.data} />
        </>
      ) : awards.initial ? (
        <>
          <Skeleton className="h-52 w-full rounded-2xl" />
          <SkeletonRows rows={3} />
        </>
      ) : (
        <LoadError error={awards.error} what="Tide and your awards" onRetry={awards.reload} />
      )}
    </section>
  );
}

function OverviewKpiStrip({ data, zoom }: { data: ProgressOverviewDto; zoom: Zoom }) {
  const units = useUnits();
  const lastTrend = data.weight.trend.at(-1) ?? null;
  const trendDisplay = lastTrend ? kgToDisplay(displayToKg(lastTrend.value, data.weight.unit), units.body_weight_unit) : null;
  const rateUnit = weightDeltaUnit(units);
  const rateDisplay = data.weight.rate_per_week ? kgToDisplay(displayToKg(data.weight.rate_per_week.value, data.weight.unit), rateUnit) : null;
  const tdeeDisplay = data.tdee ? kcalToDisplay(data.tdee.estimate_kcal, units.energy_unit) : null;
  const volume = kgToDisplay(data.training.total_volume_kg, units.load_unit);
  const volumeCompact = volume >= 1000 ? `${fmt(volume / 1000, 1)} ${units.load_unit === 'lb' ? 'klb' : 't'}` : `${fmt(volume, 0)} ${units.load_unit}`;

  return (
    <div className="grid grid-cols-2 gap-3 @3xl/progress:grid-cols-4">
      <StatCard
        label="Trend weight"
        icon={<IconScaleWave size={18} tone="cobalt" />}
        value={<Num value={trendDisplay} decimals={1} estimated why="Smoothed Kalman trend estimate" unknownTip="Appears after two weigh-ins" />}
        unit={trendDisplay !== null ? units.body_weight_unit : undefined}
        sub={rateDisplay !== null ? <Delta value={rateDisplay} decimals={2} unit={`${rateUnit}/wk`} /> : 'Log two weigh-ins for a rate'}
      />
      <StatCard
        label="Expenditure"
        icon={<IconFuelFlame size={18} tone="coral" />}
        value={<Num value={tdeeDisplay} estimated why="Adaptive daily TDEE estimate" unknownTip="Complete Setup Studio or log diary + scale data" />}
        unit={tdeeDisplay !== null ? `${units.energy_unit}/d` : undefined}
        sub={data.tdee ? (TDEE_METHOD_LABEL[data.tdee.method] ?? 'Adaptive model') : 'Needs baseline data'}
      />
      <StatCard
        label="Diary coverage"
        value={
          <>
            <span className="num">{data.nutrition.days_complete}</span>
            <span className="text-[15px] font-medium text-ink-3">/{data.nutrition.days_in_range}</span>
          </>
        }
        unit="days"
        sub={
          <>
            On target <Num value={data.nutrition.target_adherence_pct} decimals={0} unit="%" unknownTip="Needs an active nutrition goal and a reviewed day" />
          </>
        }
      />
      <StatCard
        label={`Training · ${zoom}d`}
        icon={<IconBarbell size={18} tone="gold" />}
        value={data.training.sessions_completed}
        unit={data.training.sessions_planned !== null ? `/ ${data.training.sessions_planned}` : 'sessions'}
        sub={`${fmt(data.training.total_sets)} sets · ${volumeCompact} · ${data.training.prs.length} PR${data.training.prs.length === 1 ? '' : 's'}`}
      />
    </div>
  );
}

function ConsistencySplit({ data, onOpenStrength }: { data: ProgressOverviewDto; onOpenStrength: () => void }) {
  const units = useUnits();
  const n = data.nutrition;
  const t = data.training;
  const volume = kgToDisplay(t.total_volume_kg, units.load_unit);
  const avgKcal = n.avg_daily.energy_kcal !== null ? kcalToDisplay(n.avg_daily.energy_kcal, units.energy_unit) : null;

  return (
    <div className="grid gap-8 @3xl/progress:grid-cols-2">
      <div className="min-w-0">
        <div className="flex items-baseline justify-between gap-2">
          <p className="eyebrow">Nutrition diary</p>
          <span className="num text-[12.5px] text-ink-3">
            {n.days_complete} reviewed · {n.days_partial} partial
          </span>
        </div>
        <p className="mt-2.5 flex items-baseline gap-2">
          <span className="num num-display text-[30px] font-semibold leading-none text-ink">{n.days_complete}</span>
          <span className="num text-[14px] font-medium text-ink-3">/ {n.days_in_range} days reviewed</span>
        </p>
        <div className="mt-3">
          <Meter value={n.days_complete} max={n.days_in_range} tone="coral" height={6} label="Reviewed diary days" />
        </div>
        <dl className="mt-4 grid grid-cols-3 gap-4 border-t border-line pt-4">
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Avg intake</dt>
            <dd className="mt-1 text-[17px] font-semibold text-ink">
              <Num value={avgKcal} unit={units.energy_unit} unknownTip="No verified daily average yet" />
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Avg protein</dt>
            <dd className="mt-1 text-[17px] font-semibold text-ink">
              <Num value={n.avg_daily.protein_g} unit="g" unknownTip="No verified protein average yet" />
            </dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">On target</dt>
            <dd className="mt-1 text-[17px] font-semibold text-ink">
              <Num value={n.target_adherence_pct} decimals={0} unit="%" unknownTip="Needs an active nutrition goal and a reviewed day" />
            </dd>
          </div>
        </dl>
      </div>

      <div className="min-w-0 border-t border-line pt-6 @3xl/progress:border-l @3xl/progress:border-t-0 @3xl/progress:pl-8 @3xl/progress:pt-0">
        <div className="flex items-baseline justify-between gap-2">
          <p className="eyebrow">Strength &amp; volume</p>
          <button type="button" className="link-target text-[12.5px] font-semibold text-accent-ink hover:underline" onClick={onOpenStrength}>
            Strength detail <ArrowRight size={13} aria-hidden />
          </button>
        </div>
        <p className="mt-2.5 flex items-baseline gap-2">
          <span className="num num-display text-[30px] font-semibold leading-none text-ink">{t.sessions_completed}</span>
          <span className="num text-[14px] font-medium text-ink-3">
            sessions{t.sessions_planned !== null ? ` / ${t.sessions_planned} planned` : ''}
          </span>
        </p>
        <div className="mt-3">
          <Meter value={t.sessions_planned !== null ? t.sessions_completed : null} max={t.sessions_planned} tone="accent" height={6} label="Sessions completed against plan" />
        </div>
        <dl className="mt-4 grid grid-cols-3 gap-4 border-t border-line pt-4">
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Sets</dt>
            <dd className="num mt-1 text-[17px] font-semibold text-ink">{fmt(t.total_sets)}</dd>
          </div>
          <div>
            <dt className="text-[12px] font-medium text-ink-3">Volume</dt>
            <dd className="mt-1 text-[17px] font-semibold text-ink">
              <Num value={volume >= 1000 ? volume / 1000 : volume} decimals={volume >= 1000 ? 1 : 0} unit={volume < 1000 ? units.load_unit : units.load_unit === 'lb' ? 'klb' : 't'} />
            </dd>
          </div>
          <div>
            <dt className="flex items-center gap-1 text-[12px] font-medium text-ink-3">
              <PrMedal flag="e1rm" size={14} /> PRs
            </dt>
            <dd className="num mt-1 text-[17px] font-semibold text-ink">{t.prs.length}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}

function StrengthView({ data, zoom }: { data: ProgressOverviewDto; zoom: Zoom }) {
  const units = useUnits();
  const t = data.training;
  const volume = kgToDisplay(t.total_volume_kg, units.load_unit);
  const setsPerSession = t.sessions_completed > 0 ? t.total_sets / t.sessions_completed : null;
  const volPerSession = t.sessions_completed > 0 ? volume / t.sessions_completed : null;

  return (
    <>
      <div className="grid grid-cols-2 gap-3 @3xl/progress:grid-cols-4">
        <StatCard
          label={`Sessions · ${zoom}d`}
          icon={<IconBarbell size={18} tone="accent" />}
          value={t.sessions_completed}
          unit={t.sessions_planned !== null ? `/ ${t.sessions_planned}` : 'logged'}
          sub={t.sessions_planned !== null ? `${Math.round((t.sessions_completed / Math.max(1, t.sessions_planned)) * 100)}% of plan` : 'Set a weekly target on Goals'}
        />
        <StatCard
          label="Working sets"
          value={fmt(t.total_sets)}
          sub={setsPerSession !== null ? `~${fmt(setsPerSession, 1)} sets / session` : 'No completed sessions yet'}
        />
        <StatCard
          label="Total volume"
          value={<Num value={volume >= 1000 ? volume / 1000 : volume} decimals={volume >= 1000 ? 1 : 0} />}
          unit={volume < 1000 ? units.load_unit : units.load_unit === 'lb' ? 'klb' : 't'}
          sub={volPerSession !== null ? `~${fmt(volPerSession, 0)} ${units.load_unit} / session` : 'Log loaded sets to track volume'}
        />
        <StatCard
          label="Personal records"
          icon={<PrMedal flag="e1rm" size={18} />}
          value={t.prs.length}
          unit={t.prs.length === 1 ? 'PR' : 'PRs'}
          sub={`Earned in last ${zoom} days`}
        />
      </div>

      <section className="band mt-5">
        <SectionHead
          title="Personal records"
          sub="New best e1RM, top load, rep PRs, and single-set volume milestones in this window."
          aside={
            <Link href="/training" className="link-target text-[12.5px] font-semibold text-accent-ink hover:underline">
              Training log <ArrowRight size={13} aria-hidden />
            </Link>
          }
        />
        {t.prs.length === 0 ? (
          <EmptyState
            title="No personal records in this window"
            art={<TideMascot stage="steady" mood="idle" size={88} />}
            action={
              <Link href="/training" className="btn btn-primary btn-sm tactile">
                Open Training <ArrowRight size={14} aria-hidden />
              </Link>
            }
          >
            Beat your previous best e1RM, load, reps, or set volume during a workout to log a PR here.
          </EmptyState>
        ) : (
          <ul className="divide-y divide-line border-t border-line">
            {t.prs.map((pr) => {
              const massUnit = pr.unit === 'kg' || pr.unit === 'lb' ? pr.unit : null;
              const shownValue = massUnit ? kgToDisplay(displayToKg(pr.value, massUnit), units.load_unit) : pr.value;
              const shownUnit = massUnit ? units.load_unit : pr.unit;
              const decimals = massUnit ? 1 : 0;
              return (
                <li key={`${pr.set_id}-${pr.flag}`} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <PrMedal flag={pr.flag} size={20} className="shrink-0" />
                    <div className="min-w-0">
                      <p className="truncate text-[14.5px] font-semibold text-ink">{pr.exercise_name}</p>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2">
                        <span className="chip chip-gold">{PR_LABEL[pr.flag]}</span>
                        <span className="num text-[12px] text-ink-3">{fmtDate(pr.achieved_on, { year: true })}</span>
                      </div>
                    </div>
                  </div>
                  <p className="num num-display shrink-0 text-[20px] font-semibold text-ink">
                    <Num value={shownValue} decimals={decimals} unit={shownUnit} estimated={pr.flag === 'e1rm'} why="Estimated 1RM from logged load and reps" />
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="band">
        <SectionHead title="Plan adherence" />
        <div className="max-w-xl">
          <div className="mb-2 flex items-baseline justify-between gap-3">
            <span className="text-[13.5px] font-semibold text-ink">Completed vs planned sessions</span>
            <span className="num text-[13.5px] text-ink-2">
              {t.sessions_completed}
              <span className="text-ink-3"> / {t.sessions_planned ?? '—'}</span>
            </span>
          </div>
          <Meter value={t.sessions_planned !== null ? t.sessions_completed : null} max={t.sessions_planned} tone="accent" height={7} label="Sessions completed against plan" />
          <div className="mt-4 flex flex-wrap items-center gap-4 text-[13px]">
            <Link href="/goals" className="link-target font-semibold text-accent-ink hover:underline">
              Adjust weekly frequency on Goals <ArrowRight size={13} aria-hidden />
            </Link>
            <Link href="/cardio" className="link-target font-medium text-ink-2 hover:text-ink">
              Cardio logs <ArrowRight size={13} aria-hidden />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}

function LatestBodyMetrics({ data }: { data: ProgressOverviewDto }) {
  const units = useUnits();
  const weights = [...data.weight.observations].sort((a, b) => b.measured_at.localeCompare(a.measured_at));
  const latest = weights[0];
  const prior = latest && weights.find((w) => w.local_date <= addDays(latest.local_date, -30));
  const weight = latest
    ? {
        metric: 'body_weight',
        latest_value: latest.value,
        unit: data.weight.unit,
        local_date: latest.local_date,
        change_30d: prior ? latest.value - prior.value : null,
      }
    : null;

  const primaryKeys = ['body_weight', 'body_fat_pct', 'waist', 'resting_heart_rate'];
  const extraMetrics = data.measurements.filter((m) => !primaryKeys.includes(m.metric));

  return (
    <div className="space-y-6">
      <dl className="grid grid-cols-2 gap-x-6 gap-y-5 @3xl/progress:grid-cols-4">
        {primaryKeys.map((key) => {
          const metric = key === 'body_weight' ? weight : data.measurements.find((m) => m.metric === key);
          const reading = metric ? measurementDisplay(metric.latest_value, metric.unit, units) : null;
          const delta = metric?.change_30d != null ? measurementDisplay(metric.change_30d, metric.unit, units) : null;
          const decimals = reading?.unit === 'bpm' ? 0 : 1;
          return (
            <div key={key} className="min-w-0 border-t border-line pt-3">
              <dt className="eyebrow">{METRIC_LABEL[key]}</dt>
              <dd className="mt-1.5 text-[24px] font-semibold leading-none text-ink">
                {units.ready ? <Num value={reading?.value} unit={reading?.unit} decimals={decimals} className="num-display" unknownTip="No reading logged yet" /> : <Skeleton className="h-7 w-16" />}
              </dd>
              <dd className="num mt-1.5 text-[12px] text-ink-3">{metric ? fmtDate(metric.local_date, { weekday: false }) : 'No reading'}</dd>
              {units.ready && delta ? (
                <dd className="mt-1 text-[12px] text-ink-2">
                  <Delta value={delta.value} decimals={decimals} unit={delta.unit === '%' ? 'pp' : delta.unit} /> over 30d
                </dd>
              ) : null}
            </div>
          );
        })}
      </dl>

      {extraMetrics.length > 0 ? (
        <div className="border-t border-line pt-4">
          <p className="eyebrow mb-3">Additional measurements</p>
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 @3xl/progress:grid-cols-4">
            {extraMetrics.map((m) => {
              const reading = measurementDisplay(m.latest_value, m.unit, units);
              const delta = m.change_30d !== null ? measurementDisplay(m.change_30d, m.unit, units) : null;
              const decimals = m.unit === 'bpm' ? 0 : 1;
              return (
                <div key={m.metric} className="min-w-0">
                  <dt className="text-[12.5px] font-semibold text-ink-2">{METRIC_LABEL[m.metric] ?? titleCase(m.metric.replace(/_/g, ' '))}</dt>
                  <dd className="mt-1 text-[20px] font-semibold leading-none text-ink">
                    <Num value={reading.value} decimals={decimals} unit={reading.unit} className="num-display" />
                  </dd>
                  <dd className="num mt-1 text-[12px] text-ink-3">
                    {fmtDate(m.local_date, { weekday: false })}
                    {delta ? (
                      <>
                        {' '}
                        · <Delta value={delta.value} decimals={decimals} />
                      </>
                    ) : null}
                  </dd>
                </div>
              );
            })}
          </dl>
        </div>
      ) : null}
    </div>
  );
}

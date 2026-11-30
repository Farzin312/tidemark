'use client';

import { useState } from 'react';
import { api, type ProgressOverviewDto } from '../../../lib/client/api';
import { fmt, fmtDate, titleCase } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { Backfill } from '../../../components/progress/Backfill';
import { TdeeMath } from '../../../components/progress/TdeeMath';
import { WeightChart } from '../../../components/progress/WeightChart';
import { PrMedal } from '../../../components/ui/CadenceIcons';
import { Delta, Num } from '../../../components/ui/Num';
import { LoadError, Meter, PageHeader, SectionHead, Segmented, Skeleton, SkeletonRows } from '../../../components/ui/kit';

type Zoom = '14' | '30' | '90';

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
  const [zoom, setZoom] = useState<Zoom>('30');
  const overview = useApi(`progress:${zoom}`, (signal) => api.progress.overview(Number(zoom), signal));
  const data = overview.data;

  return (
    <div>
      <PageHeader
        eyebrow="Progress"
        title={
          <>
            The trend, <span className="display-italic">not the noise</span>.
          </>
        }
        lede="A filtered weight trend with its uncertainty showing, and an expenditure estimate that explains itself step by step."
        actions={
          <Segmented
            label="Zoom"
            value={zoom}
            onChange={setZoom}
            options={[
              { value: '14', label: '14 D' },
              { value: '30', label: '30 D' },
              { value: '90', label: '90 D' },
            ]}
          />
        }
      />

      <QuickLogBar context="progress" className="-mt-1 mb-6" />

      {overview.initial ? (
        <div className="space-y-6">
          <Skeleton className="h-[420px] w-full rounded-3xl" />
          <SkeletonRows rows={4} />
        </div>
      ) : !data ? (
        <LoadError error={overview.error} what="your progress" onRetry={overview.reload} />
      ) : (
        <div className="space-y-12">
          <section aria-label="Weight trend">
            <SectionHead
              index="01"
              title="Weight trend"
              sub="Drag across the chart to read any day: raw reading, trend, and whether a spike was set aside."
              aside={<span className="num text-[11.5px] text-ink-3">{`${fmtDate(data.range.from, { weekday: false })} – ${fmtDate(data.range.to, { weekday: false })}`}</span>}
            />
            <div className={overview.loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
              <WeightChart weight={data.weight} />
            </div>
          </section>

          <section aria-label="Energy expenditure, show your math">
            <SectionHead index="02" title="Expenditure · show your math" sub="From what you ate and how your weight moved to one number — every step visible." />
            <TdeeMath tdee={data.tdee} weight={data.weight} warnings={data.warnings} />
          </section>

          <section aria-label="Log and backfill measurements">
            <SectionHead index="03" title="Log & backfill" sub="Today's reading or a missed fortnight — same grid, one tap to save, one tap to undo." />
            <Backfill defaultUnits={data.weight.unit === 'lb' ? 'imperial' : 'metric'} />
          </section>

          <section aria-label="Measurements and consistency">
            <SectionHead index="04" title="Measurements & consistency" sub={`Across the ${zoom} days shown.`} />
            <Glance data={data} />
          </section>
        </div>
      )}
    </div>
  );
}

function Glance({ data }: { data: ProgressOverviewDto }) {
  const n = data.nutrition;
  const t = data.training;
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      <div className="panel px-5 py-5">
        <p className="eyebrow">Body measurements</p>
        {data.measurements.length === 0 ? (
          <p className="mt-3 text-[13px] leading-snug text-ink-3">Nothing besides weight yet. Add a waist or resting heart rate in the grid above.</p>
        ) : (
          <ul className="mt-3 divide-y divide-line">
            {data.measurements.map((m) => (
              <li key={m.metric} className="flex items-baseline justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <span className="block text-[13.5px] font-semibold text-ink">{METRIC_LABEL[m.metric] ?? titleCase(m.metric.replace(/_/g, ' '))}</span>
                  <span className="block text-[11px] text-ink-3">{fmtDate(m.local_date)}</span>
                </span>
                <span className="text-right">
                  <span className="block text-[18px] font-semibold text-ink">
                    <Num value={m.latest_value} decimals={m.unit === 'bpm' ? 0 : 1} unit={m.unit === 'pct' ? '%' : m.unit} />
                  </span>
                  <span className="block text-[11px] text-ink-3">
                    30 d <Delta value={m.change_30d} decimals={1} />
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="panel px-5 py-5">
        <p className="eyebrow">Diary coverage</p>
        <p className="mt-3 text-[30px] font-semibold leading-none text-ink">
          <span className="num">{n.days_complete}</span>
          <span className="num text-[16px] font-medium text-ink-3"> / {n.days_in_range} days reviewed</span>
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
              <Num value={n.target_adherence_pct} decimals={0} unit="%" unknownTip="Needs an active nutrition goal and at least one reviewed day" />
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-[11.5px] leading-snug text-ink-3">Only reviewed days feed the expenditure estimate; the rest are treated as unknown.</p>
      </div>

      <div className="panel px-5 py-5">
        <p className="eyebrow">Training</p>
        <p className="mt-3 text-[30px] font-semibold leading-none text-ink">
          <span className="num">{t.sessions_completed}</span>
          <span className="num text-[16px] font-medium text-ink-3"> sessions{t.sessions_planned !== null ? ` of ${t.sessions_planned} planned` : ''}</span>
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
              <Num value={t.total_volume_kg / 1000} decimals={1} unit="t" />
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

'use client';

import { Plus } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';
import { api, type ProgressOverviewDto } from '../../../lib/client/api';
import { fmt, fmtDate, titleCase } from '../../../lib/client/format';
import { useApi } from '../../../lib/client/hooks';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { Backfill } from '../../../components/progress/Backfill';
import { TdeeMath } from '../../../components/progress/TdeeMath';
import { WeightChart } from '../../../components/progress/WeightChart';
import { PrMedal } from '../../../components/ui/CadenceIcons';
import { Delta, Num } from '../../../components/ui/Num';
import { cx, LoadError, Meter, PageHeader, SectionHead, Segmented, Sheet, Skeleton, SkeletonRows } from '../../../components/ui/kit';

type Zoom = '14' | '30' | '90';
type ProgressTab = 'weight' | 'expenditure' | 'consistency';

const PROGRESS_TABS: readonly { id: ProgressTab; label: string }[] = [
  { id: 'weight', label: 'Weight' },
  { id: 'expenditure', label: 'Expenditure' },
  { id: 'consistency', label: 'Consistency' },
];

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
  const tabBaseId = useId();
  const [zoom, setZoom] = useState<Zoom>('30');
  const [tab, setTab] = useState<ProgressTab>('weight');
  const [logOpen, setLogOpen] = useState(false);
  const overview = useApi(`progress:${zoom}`, (signal) => api.progress.overview(Number(zoom), signal));
  const data = overview.data;

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = PROGRESS_TABS.length;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % count;
    else if (event.key === 'ArrowLeft') next = (index - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    if (next === null) return;
    event.preventDefault();
    const target = PROGRESS_TABS[next];
    if (!target) return;
    setTab(target.id);
    document.getElementById(`${tabBaseId}-tab-${target.id}`)?.focus();
  };

  return (
    <div>
      <PageHeader
        eyebrow="Progress"
        title={
          <>
            The trend, <span className="display-italic">not the noise</span>.
          </>
        }
        lede="Weight trend, expenditure, and body measurements."
        actions={
          <>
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
            <button type="button" className="btn btn-primary tactile" onClick={() => setLogOpen(true)}>
              <Plus size={15} /> Log measurement
            </button>
          </>
        }
      />

      <QuickLogBar context="progress" className="-mt-1 mb-6" />

      {overview.initial ? (
        <div className="space-y-6">
          <Skeleton className="h-[360px] w-full rounded-3xl" />
          <SkeletonRows rows={4} />
        </div>
      ) : !data ? (
        <LoadError error={overview.error} what="your progress" onRetry={overview.reload} />
      ) : (
        <div>
          <div className="no-scrollbar -mx-1 overflow-x-auto border-b border-line px-1">
            <div role="tablist" aria-label="Progress views" className="flex min-w-max items-center gap-6">
              {PROGRESS_TABS.map((t, i) => {
                const active = tab === t.id;
                return (
                  <button
                    key={t.id}
                    id={`${tabBaseId}-tab-${t.id}`}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    aria-controls={`${tabBaseId}-panel-${t.id}`}
                    tabIndex={active ? 0 : -1}
                    onClick={() => setTab(t.id)}
                    onKeyDown={(e) => onTabKeyDown(e, i)}
                    className={cx(
                      'relative -mb-px inline-flex shrink-0 items-center gap-2 border-b-2 pb-3 pt-1 text-[13.5px] font-semibold tracking-[-0.01em] transition-colors',
                      active ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink-2',
                    )}
                  >
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {tab === 'weight' ? (
            <section id={`${tabBaseId}-panel-weight`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-weight`} className="animate-enter pt-6">
              <SectionHead
                title="Weight trend"
                aside={<span className="num text-[11.5px] text-ink-3">{`${fmtDate(data.range.from, { weekday: false })} – ${fmtDate(data.range.to, { weekday: false })}`}</span>}
              />
              <div className={overview.loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
                <WeightChart weight={data.weight} onOpenLog={() => setLogOpen(true)} />
              </div>
            </section>
          ) : null}

          {tab === 'expenditure' ? (
            <section id={`${tabBaseId}-panel-expenditure`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-expenditure`} className="animate-enter pt-6">
              <SectionHead title="Expenditure" />
              <TdeeMath tdee={data.tdee} weight={data.weight} warnings={data.warnings} />
            </section>
          ) : null}

          {tab === 'consistency' ? (
            <section id={`${tabBaseId}-panel-consistency`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-consistency`} className="animate-enter pt-6">
              <SectionHead title="Measurements & consistency" aside={<span className="num text-[11.5px] text-ink-3">{zoom}d</span>} />
              <Glance data={data} onOpenLog={() => setLogOpen(true)} />
            </section>
          ) : null}
        </div>
      )}

      <Sheet open={logOpen} onClose={() => setLogOpen(false)} eyebrow="Log & backfill" title="Log measurements" width={640}>
        {logOpen ? <Backfill defaultUnits={data?.weight.unit === 'lb' ? 'imperial' : 'metric'} onSaved={() => setLogOpen(false)} /> : null}
      </Sheet>
    </div>
  );
}

function Glance({ data, onOpenLog }: { data: ProgressOverviewDto; onOpenLog: () => void }) {
  const n = data.nutrition;
  const t = data.training;
  return (
    <div className="grid gap-8 md:grid-cols-2 lg:grid-cols-3">
      <div className="min-w-0">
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
            {data.measurements.map((m) => (
              <li key={m.metric} className="flex items-baseline justify-between gap-3 py-2.5">
                <span className="min-w-0">
                  <span className="block truncate text-[13.5px] font-semibold text-ink">{METRIC_LABEL[m.metric] ?? titleCase(m.metric.replace(/_/g, ' '))}</span>
                  <span className="block text-[11px] text-ink-3">{fmtDate(m.local_date)}</span>
                </span>
                <span className="shrink-0 text-right">
                  <span className="block text-[18px] font-semibold text-ink">
                    <Num value={m.latest_value} decimals={m.unit === 'bpm' ? 0 : 1} unit={m.unit === 'pct' ? '%' : m.unit} />
                  </span>
                  <span className="block text-[11px] text-ink-3">
                    30d <Delta value={m.change_30d} decimals={1} />
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="min-w-0 border-t border-line pt-6 md:border-l md:border-t-0 md:pl-8 md:pt-0">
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

      <div className="min-w-0 border-t border-line pt-6 md:col-span-2 lg:col-span-1 lg:border-l lg:border-t-0 lg:pl-8 lg:pt-0">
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

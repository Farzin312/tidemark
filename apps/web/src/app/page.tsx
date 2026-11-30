'use client';

import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { TodayDashboardDto } from '@cadence/contracts';
import { api, notifyDataChanged } from '../lib/client/api';
import { addDays, fmt, fmtDate, greeting, localDate } from '../lib/client/format';
import { useApi, useMounted, useNow } from '../lib/client/hooks';
import { usePrefs } from '../lib/client/prefs';
import { copyDay } from '../lib/client/repeat';
import { InboxRow, ReceiptRow } from '../components/activity/Receipts';
import { useCoach } from '../components/coach/CoachProvider';
import { QuickLogBar } from '../components/coach/QuickLogBar';
import { BodyPulse } from '../components/today/BodyPulse';
import { ChronicleStream } from '../components/today/ChronicleStream';
import { DateStepper } from '../components/today/DateStepper';
import { FuelActions, FuelDial, HydrationBar, MacroColumns, MealSlotBar } from '../components/today/FuelDial';
import { MomentumStrip, weekEnding, type MomentumDay } from '../components/today/MomentumStrip';
import { TrainingCard } from '../components/today/TrainingCard';
import { IconCoach } from '../components/ui/CadenceIcons';
import { celebrateOnce } from '../components/ui/Celebrate';
import { Num, TotalNum } from '../components/ui/Num';
import { EmptyState, LoadError, PageHeader, SectionHead, Skeleton, SkeletonRows } from '../components/ui/kit';
import { useToast } from '../components/ui/Toast';

const LOGGED_KINDS = new Set(['meal_logged', 'meal_revised', 'weight_logged', 'measurement_logged', 'cardio_logged', 'sets_logged', 'workout_finished']);
const WORKOUT_KINDS = new Set(['workout_finished', 'cardio_logged']);

export default function TodayPage() {
  const mounted = useMounted();
  const now = useNow(30_000);
  const today = mounted ? localDate(new Date(now)) : null;
  const [picked, setPicked] = useState<string | null>(null);
  const date = picked ?? today;
  const { shell } = usePrefs();
  const coach = useCoach();
  const toast = useToast();
  const router = useRouter();
  const [repeating, setRepeating] = useState(false);

  const dash = useApi(date ? `today:${date}` : null, (s) => api.today(date ?? '', s));
  const hydration = useApi(date ? `hydration:${date}` : null, (s) => api.hydration.get(date ?? '', s));
  const progress = useApi('progress:30', (s) => api.progress.overview(30, s));
  const training = useApi('training-overview', (s) => api.training.overview(s));
  const cardioWeek = useApi(date ? `cardio:${date}` : null, (s) => api.cardio.overview({ from: addDays(date ?? '', -6), to: date ?? '' }, s));
  const inbox = useApi('inbox', (s) => api.inbox.list(s));
  const feed = useApi('activity:200', (s) => api.activity.list({ limit: 200 }, s));

  const d = dash.data;
  const sameDay = d !== null && d.date === date;
  const view: TodayDashboardDto | null = sameDay ? d : null;

  const momentum = useMemo<MomentumDay[]>(() => {
    if (!date || !today) return [];
    const loggedDays = new Set<string>();
    const workoutDays = new Set<string>();
    for (const item of feed.data ?? []) {
      if (item.outcome !== 'success') continue;
      const day = localDate(new Date(item.occurred_at));
      if (LOGGED_KINDS.has(item.kind)) loggedDays.add(day);
      if (WORKOUT_KINDS.has(item.kind)) workoutDays.add(day);
    }
    for (const s of training.data?.recent_sessions ?? []) if (s.status === 'completed') workoutDays.add(s.local_date);
    for (const a of cardioWeek.data?.activities ?? []) workoutDays.add(a.local_date);
    if (view && view.nutrition.meals.some((m) => m.status === 'active')) loggedDays.add(view.date);
    for (const day of workoutDays) loggedDays.add(day);
    const historyKnown = feed.data !== null;
    const sessionsKnown = training.data !== null || feed.data !== null;
    return weekEnding(date > today ? today : date).map((day) => ({
      date: day,
      future: day > today,
      logged: loggedDays.has(day) ? true : historyKnown || (view !== null && day === view.date) ? false : null,
      workout: workoutDays.has(day) ? true : sessionsKnown ? false : null,
    }));
  }, [date, today, feed.data, training.data, cardioWeek.data, view]);

  // Daily macro completion: protein reached with energy inside the target window. Fires once per day per device.
  useEffect(() => {
    if (!view || !today || view.date !== today) return;
    const t = view.nutrition.targets;
    const kcal = view.nutrition.totals.energy_kcal;
    const protein = view.nutrition.totals.protein_g;
    if (!t?.energy_kcal || !t.protein_g || kcal === null || protein === null) return;
    if (protein >= t.protein_g && kcal >= t.energy_kcal * 0.9 && kcal <= t.energy_kcal * 1.05) {
      celebrateOnce(`macros:${view.date}`, { tone: 'accent', label: 'Macros on target today' });
    }
  }, [view, today]);

  const openBulk = useCallback(() => router.push(`/nutrition?date=${date ?? ''}&bulk=1`), [router, date]);
  const compose = useCallback((prompt: string) => coach.compose(prompt, 'quick'), [coach]);

  const repeatYesterday = async () => {
    if (!date) return;
    setRepeating(true);
    try {
      const res = await copyDay(addDays(date, -1), date);
      if (res.meals === 0) {
        toast.push({ title: 'Nothing to repeat', detail: `${fmtDate(addDays(date, -1))} has no logged meals.`, tone: 'attn' });
      } else {
        notifyDataChanged();
        toast.push({ title: `Repeated ${res.meals} meal${res.meals === 1 ? '' : 's'} · ${res.items} items`, detail: 'Fresh nutrient snapshot taken now', tone: 'ok', undo: res.undo });
      }
    } catch (error) {
      toast.fail('Nothing was copied', error);
    } finally {
      setRepeating(false);
    }
  };

  if (!date || !today) {
    return (
      <div aria-busy="true">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-4 h-14 w-3/5" />
        <Skeleton className="mt-10 h-36 w-full" />
        <Skeleton className="mt-6 h-80 w-full" />
      </div>
    );
  }

  const isToday = date === today;
  const hour = new Date(now).getHours();
  const name = view?.display_name?.split(' ')[0] ?? null;
  const next = view?.training.next_planned ?? null;
  const pendingInbox = (inbox.data ?? []).filter((i) => i.status === 'pending' || i.status === 'delivered' || i.status === 'read');

  const controls = (
    <>
      <DateStepper date={date} today={today} onChange={(next) => setPicked(next === today ? null : next)} />
      <button type="button" className="btn btn-ink" onClick={() => coach.setOpen(true)}>
        <IconCoach size={18} tone="ink" /> Coach
      </button>
    </>
  );

  return (
    <div>
      <PageHeader
        eyebrow={
          <>
            {fmtDate(date, { year: !isToday })}
            {next ? (
              <span className="num ml-2 normal-case tracking-normal text-ink-3">
                · cycle {next.cycle_number}, session {next.cycle_position}/{next.cycle_length}
              </span>
            ) : null}
            <span className="ml-2 normal-case tracking-normal text-ink-3">· {shell === 'chronicle' ? 'Chronicle' : 'Atelier'}</span>
          </>
        }
        title={
          isToday ? (
            <>
              {greeting(hour)}
              {name ? (
                <>
                  , <span className="display-italic">{name}</span>
                </>
              ) : null}
              .
            </>
          ) : (
            <>
              <span className="display-italic">{fmtDate(date)}</span>, in review.
            </>
          )
        }
        lede={<Lede view={view} loading={dash.initial || (dash.loading && !sameDay)} isToday={isToday} />}
        actions={controls}
      />

      <QuickLogBar context="today" date={date} className="-mt-1 mb-6" />

      {view && view.warnings.length > 0 ? (
        <ul className="-mt-2 mb-6 flex flex-wrap gap-1.5">
          {view.warnings.map((w, i) => (
            <li key={i} className="chip chip-dashed !h-auto !whitespace-normal !py-1" data-tip={w.code}>
              {w.message}
            </li>
          ))}
        </ul>
      ) : null}

      {shell === 'chronicle' ? (
        <div className="grid gap-8 lg:grid-cols-12">
          <div className="lg:col-span-8">
            {view ? (
              <ChronicleStream dash={view} hydration={hydration.data} cardio={cardioWeek.data?.activities ?? []} now={now} onLog={compose} onBulk={openBulk} />
            ) : dash.error ? (
              <LoadError error={dash.error} what="this day" onRetry={dash.reload} />
            ) : (
              <SkeletonRows rows={5} />
            )}
          </div>
          <aside className="space-y-6 lg:col-span-4">
            <div className="border-t border-ink pt-3">
              <p className="eyebrow">Day ledger</p>
              <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-4">
                <Ledger label="kcal eaten">{view ? <TotalNum totals={view.nutrition.totals} code="energy_kcal" /> : <Num value={null} unknownTip="Not loaded" />}</Ledger>
                <Ledger label="kcal left">
                  <Num value={view?.nutrition.remaining.energy_kcal ?? null} unknownTip="No target, or energy unknown" />
                </Ledger>
                <Ledger label="Protein">{view ? <TotalNum totals={view.nutrition.totals} code="protein_g" decimals={0} unit="g" /> : <Num value={null} unknownTip="Not loaded" />}</Ledger>
                <Ledger label="Water">
                  <Num value={hydration.data?.total_ml ?? null} unit="ml" unknownTip="Hydration not loaded" />
                </Ledger>
              </dl>
            </div>
            <HydrationBar date={date} hydration={hydration} />
            <FuelActions onBulkAdd={openBulk} onRepeat={() => void repeatYesterday()} repeating={repeating} />
            <BodyPulse body={view?.body ?? null} progress={progress} />
          </aside>
        </div>
      ) : (
        <div className="space-y-10">
          <section aria-label="Momentum">
            <SectionHead index="01" title="Momentum" sub="Seven days, counted flexibly. Rest days keep it intact." />
            <MomentumStrip days={momentum} today={today} selected={date} onPick={(day) => setPicked(day === today ? null : day)} />
          </section>

          <div className="grid gap-x-8 gap-y-10 lg:grid-cols-12">
            <section className="lg:col-span-7" aria-label="Fuel and hydration">
              <SectionHead
                index="02"
                title="Fuel & hydration"
                aside={
                  <Link href={`/nutrition?date=${date}`} className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-ink-2 hover:text-ink">
                    Diary <ArrowRight size={13} />
                  </Link>
                }
              />
              <div className="panel px-5 py-6 sm:px-7">
                {view ? (
                  <>
                    <div className="grid items-center gap-6 sm:grid-cols-[minmax(0,260px)_1fr]">
                      <FuelDial nutrition={view.nutrition} size={260} />
                      <div className="min-w-0 space-y-6">
                        <MacroColumns nutrition={view.nutrition} />
                        <MealSlotBar meals={view.nutrition.meals} target={view.nutrition.targets?.energy_kcal ?? null} />
                      </div>
                    </div>
                    {view.nutrition.totals.unknown.length > 0 ? (
                      <p className="mt-5 rounded-xl border border-dashed border-line-strong px-3 py-2 text-[12px] leading-snug text-ink-2">
                        <span className="num-gte">≥</span> Totals are lower bounds: at least one logged item has no value for{' '}
                        <span className="num">{view.nutrition.totals.unknown.map((c) => c.replace(/_(g|mg|kcal)$/, '').replace(/_/g, ' ')).join(', ')}</span>. Unknown is excluded, never counted as 0.
                      </p>
                    ) : null}
                  </>
                ) : dash.error ? (
                  <LoadError error={dash.error} what="today's fuel" onRetry={dash.reload} />
                ) : (
                  <div className="grid items-center gap-6 sm:grid-cols-[260px_1fr]">
                    <Skeleton className="mx-auto h-[240px] w-[240px] !rounded-full" />
                    <SkeletonRows rows={3} />
                  </div>
                )}
                <div className="mt-6 border-t border-line pt-5">
                  <HydrationBar date={date} hydration={hydration} />
                </div>
                <div className="mt-5 border-t border-line pt-5">
                  <FuelActions onBulkAdd={openBulk} onRepeat={() => void repeatYesterday()} repeating={repeating} />
                </div>
              </div>
            </section>

            <section className="lg:col-span-5" aria-label="Training">
              <SectionHead index="03" title="Training cycle & next up" />
              <TrainingCard training={view?.training ?? null} overview={training} cardio={view?.cardio ?? null} cardioWeek={cardioWeek} date={date} />
            </section>

            <section className="lg:col-span-7" aria-label="Body and expenditure">
              <SectionHead index="04" title="Body & TDEE pulse" />
              <BodyPulse body={view?.body ?? null} progress={progress} />
            </section>

            <section className="lg:col-span-5" aria-label="Inbox and receipts">
              <SectionHead
                index="05"
                title="Inbox & receipts"
                aside={
                  <Link href="/activity" className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-ink-2 hover:text-ink">
                    All activity <ArrowRight size={13} />
                  </Link>
                }
              />
              <div className="panel px-5 py-2 sm:px-6">
                {inbox.error && !inbox.data ? (
                  <div className="py-3">
                    <LoadError error={inbox.error} what="the inbox" onRetry={inbox.reload} compact />
                  </div>
                ) : pendingInbox.length > 0 ? (
                  <ul className="[&>li:first-child]:border-t-0">
                    {pendingInbox.slice(0, 3).map((item) => (
                      <InboxRow key={item.id} item={item} compact />
                    ))}
                  </ul>
                ) : inbox.initial ? null : (
                  <p className="py-3.5 text-[13px] text-ink-3">Inbox clear — nothing needs a decision.</p>
                )}
                <div className="border-t border-line">
                  {view ? (
                    view.recent_activity.length > 0 ? (
                      <ul className="[&>li:first-child]:border-t-0">
                        {view.recent_activity.slice(0, 5).map((item) => (
                          <ReceiptRow key={item.id} item={item} now={now} dense />
                        ))}
                      </ul>
                    ) : (
                      <div className="py-4">
                        <EmptyState title="No receipts yet">Every write — yours, the Coach&apos;s, or a connected app&apos;s — lands here with one-tap Undo.</EmptyState>
                      </div>
                    )
                  ) : dash.error ? (
                    <p className="py-3.5 text-[13px] text-ink-3">Receipts will appear when this day loads.</p>
                  ) : (
                    <SkeletonRows rows={3} className="py-3" />
                  )}
                </div>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}

function Ledger({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="eyebrow !text-[10px]">{label}</dt>
      <dd className="mt-1 text-[24px] font-medium leading-none tracking-[-0.03em] text-ink">{children}</dd>
    </div>
  );
}

function Lede({ view, loading, isToday }: { view: TodayDashboardDto | null; loading: boolean; isToday: boolean }) {
  if (!view) return loading ? 'Reading your day…' : 'Your day could not be loaded. Calculators, plate math and planners below still work on this device.';
  const rem = view.nutrition.remaining.energy_kcal;
  const pRem = view.nutrition.remaining.protein_g;
  const next = view.training.next_planned;
  const active = view.training.active_session;
  const hasTarget = view.nutrition.targets?.energy_kcal != null;
  return (
    <>
      {!hasTarget ? (
        <>
          No energy target is set yet — <Link href="/goals" className="font-semibold text-ink underline decoration-dotted underline-offset-4">set one in Goals</Link>.
        </>
      ) : rem === null ? (
        'Energy so far is unknown for at least part of what is logged.'
      ) : rem >= 0 ? (
        <>
          <span className="num font-semibold text-ink">{fmt(rem)}</span> kcal {isToday ? 'left' : 'were left'}
          {pRem !== null && pRem > 0 ? (
            <>
              {' '}
              and <span className="num font-semibold text-ink">{fmt(pRem)}</span> g of protein to go
            </>
          ) : pRem !== null ? (
            ', protein covered'
          ) : null}
          .
        </>
      ) : (
        <>
          <span className="num font-semibold text-ink">{fmt(Math.abs(rem))}</span> kcal past target — one day is one data point.
        </>
      )}{' '}
      {isToday ? (
        active ? (
          <>A workout is open.</>
        ) : next ? (
          <>
            <span className="font-semibold text-ink">{next.day_name}</span> is next in the rotation.
          </>
        ) : null
      ) : null}
    </>
  );
}

'use client';

import { ArrowRight, SlidersHorizontal } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { api, notifyDataChanged, type TodayView } from '../lib/client/api';
import { useDayRoute } from '../lib/client/calendar';
import { addDays, fmt, fmtDate, greeting, localDate } from '../lib/client/format';
import { useApi, useNow } from '../lib/client/hooks';
import { humanizeWarning } from '../lib/client/humanize';
import { usePrefs } from '../lib/client/prefs';
import { copyDay } from '../lib/client/repeat';
import { energyValue, fluidLabel, fluidValue, useSharedSettings, useUnits } from '../lib/client/units';
import { InboxRow, ReceiptRow } from '../components/activity/Receipts';
import { TideCompanionCard } from '../components/gamification/TideCompanionCard';
import { useCoach } from '../components/coach/CoachProvider';
import { QuickLogBar } from '../components/coach/QuickLogBar';
import { ShellToggle } from '../components/shell/ShellFrame';
import { BodyPulse } from '../components/today/BodyPulse';
import { ChronicleStream, isAthleteActivity } from '../components/today/ChronicleStream';
import { DateStepper } from '../components/today/DateStepper';
import { FuelActions, FuelDial, MacroColumns, MealSlotBar } from '../components/today/FuelDial';
import { HydrationStrip, useWaterPour } from '../components/today/HydrationStrip';
import { MomentumStrip, weekEnding, type MomentumDay } from '../components/today/MomentumStrip';
import { OnboardingGuide, type SetupStep } from '../components/today/OnboardingGuide';
import { readOnboardingDone } from '../components/settings/coach-profile';
import { StreakStrip } from '../components/today/StreakStrip';
import { TodayActions } from '../components/today/TodayActions';
import { TrainingCard } from '../components/today/TrainingCard';
import { IconBarbell, IconFuelFlame, IconReceipts, IconScaleWave } from '../components/ui/CadenceIcons';
import { Num, TotalNum } from '../components/ui/Num';
import { Card, cx, EmptyState, LoadError, NoticeBanner, PageHeader, Skeleton, SkeletonRows, ViewTabs } from '../components/ui/kit';
import { useToast } from '../components/ui/Toast';

const LOGGED_KINDS = new Set(['meal_logged', 'meal_revised', 'weight_logged', 'measurement_logged', 'cardio_logged', 'sets_logged', 'workout_finished']);
const WORKOUT_KINDS = new Set(['workout_finished', 'cardio_logged']);

export default function TodayPage() {
  const now = useNow(30_000);
  // The day on screen lives in `?date=`; "today" is the server's day for this user (timezone + day boundary).
  const { date, today, setDate: pick, markersByDate, onMonthChange } = useDayRoute();
  const { shell } = usePrefs();
  const coach = useCoach();
  const toast = useToast();
  const router = useRouter();
  const [repeating, setRepeating] = useState(false);
  // Directed UX: one horizon at a time. Overview is the day; Activity carries receipts and the approval inbox.
  const [tab, setTab] = useState<'overview' | 'activity'>('overview');
  // Setup Studio in adjust mode: opened from the header, or deep-linked as `/?setup=1&step=0..3` (from Settings).
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupStep, setSetupStep] = useState<SetupStep | undefined>(undefined);
  const [localDone, setLocalDone] = useState(false);
  useEffect(() => {
    setLocalDone(readOnboardingDone());
    const query = new URLSearchParams(window.location.search);
    const raw = Number(query.get('step'));
    if (query.get('setup') === '1') {
      setSetupOpen(true);
      setSetupStep(Number.isInteger(raw) && raw >= 0 && raw <= 3 ? (raw as SetupStep) : 0);
    }
    if (query.get('view') === 'activity') setTab('activity');
  }, []);
  const closeSetup = useCallback(() => {
    setSetupOpen(false);
    setLocalDone(readOnboardingDone());
    try {
      const url = new URL(window.location.href);
      if (url.searchParams.has('setup') || url.searchParams.has('step')) {
        url.searchParams.delete('setup');
        url.searchParams.delete('step');
        window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      /* the address bar keeps its query; nothing else depends on it */
    }
  }, []);

  const dash = useApi(date ? `today:${date}` : null, (s) => api.today(date ?? '', s));
  const hydration = useApi(date ? `hydration:${date}` : null, (s) => api.hydration.get(date ?? '', s));
  const progress = useApi('progress:30', (s) => api.progress.overview(30, s));
  const training = useApi('training-overview', (s) => api.training.overview(s));
  const cardioWeek = useApi(date ? `cardio:${date}` : null, (s) => api.cardio.overview({ from: addDays(date ?? '', -6), to: date ?? '' }, s));
  const inbox = useApi('inbox', (s) => api.inbox.list(s));
  const feed = useApi('activity:200', (s) => api.activity.list({ limit: 200 }, s));
  // Settings come from the shell's single read (the same one `useUnits()` formats with); the setup guide edits
  // that copy in place. Outside the shell (never, in practice) the page reads its own.
  const sharedSettings = useSharedSettings();
  const ownSettings = useApi(sharedSettings ? null : 'settings', (s) => api.settings.get(s));
  const settings = sharedSettings ?? ownSettings;
  const units = useUnits();
  const water = useWaterPour(date ?? '', hydration);

  const d = dash.data;
  const sameDay = d !== null && d.date === date;
  const view: TodayView | null = sameDay ? d : null;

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
    // The month summary is the server's own count per day, so it also covers days the feed window missed.
    for (const [day, marker] of Object.entries(markersByDate)) {
      if ((marker.meals ?? 0) > 0 || marker.weighed_in) loggedDays.add(day);
      if ((marker.workouts ?? 0) > 0 || (marker.cardio ?? 0) > 0) workoutDays.add(day);
    }
    for (const day of workoutDays) loggedDays.add(day);
    const historyKnown = feed.data !== null;
    const sessionsKnown = training.data !== null || feed.data !== null;
    return weekEnding(date > today ? today : date).map((day) => ({
      date: day,
      future: day > today,
      logged: loggedDays.has(day) ? true : historyKnown || (view !== null && day === view.date) ? false : null,
      workout: workoutDays.has(day) ? true : sessionsKnown ? false : null,
    }));
  }, [date, today, feed.data, training.data, cardioWeek.data, view, markersByDate]);

  const openBulk = useCallback(() => router.push(`/nutrition?date=${date ?? ''}&bulk=1`), [router, date]);
  const compose = useCallback((prompt: string) => coach.compose(prompt, 'quick'), [coach]);

  const repeatYesterday = async () => {
    if (!date) return;
    setRepeating(true);
    try {
      const res = await copyDay(addDays(date, -1), date);
      if (res.meals === 0) {
        toast.push({ title: 'Nothing to repeat', detail: `No meals on ${fmtDate(addDays(date, -1))}`, tone: 'attn' });
      } else {
        notifyDataChanged();
        toast.push({ title: `Repeated ${res.meals} meal${res.meals === 1 ? '' : 's'}`, detail: `${res.items} items`, tone: 'ok', undo: res.undo });
      }
    } catch (error) {
      toast.fail('Nothing was copied', error);
    } finally {
      setRepeating(false);
    }
  };

  if (!date || !today) {
    return (
      <div aria-busy="true" className="@container/today">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="mt-4 h-12 w-3/5" />
        <Skeleton className="mt-8 h-12 w-full !rounded-2xl" />
        <div className="mt-6 grid grid-cols-1 gap-4 sm:gap-5 @4xl/today:grid-cols-12">
          <Skeleton className="h-80 w-full !rounded-[18px] @4xl/today:col-span-7" />
          <Skeleton className="h-80 w-full !rounded-[18px] @4xl/today:col-span-5" />
        </div>
      </div>
    );
  }

  const isToday = date === today;
  const hour = new Date(now).getHours();
  const name = view?.display_name?.split(' ')[0] ?? null;
  const next = view?.training.next_planned ?? null;
  const pendingInbox = (inbox.data ?? []).filter((i) => i.status === 'pending' || i.status === 'delivered' || i.status === 'read');
  const more = 'link-target inline-flex items-center gap-1 text-[13px] font-semibold text-accent-ink transition-colors hover:text-ink';
  const loggedMeals = view ? view.nutrition.meals.filter((m) => m.status === 'active').length : 0;
  // Tide is on unless the athlete switched the mascot off (`ui.mascot_enabled`, default true). The companion
  // needs the server's gamification summary; an older server simply omits it and the card stays away.
  const mascotEnabled = settings.data?.preferences['ui.mascot_enabled'] !== false;
  const companion = mascotEnabled ? (view?.gamification ?? null) : null;
  const onboardingDone = settings.data !== null && (Boolean(settings.data.profile.onboarding_completed_at) || localDone);
  // The day itself has not answered yet: placeholders, never zeros or "not loaded".
  const dayLoading = view === null && !dash.error;
  const historyLoading = dayLoading || (feed.data === null && !feed.error);
  // Athlete records only: sign-ins, settings changes and exports live in the Activity ledger.
  const dayActivity = view ? view.recent_activity.filter(isAthleteActivity) : [];
  // The server's streak summary when it sends one; the seven-day momentum rings otherwise.
  const consistency = (className: string) =>
    view?.streaks ? (
      <StreakStrip streaks={view.streaks} today={today} selected={date} onPick={pick} className={className} />
    ) : (
      <MomentumStrip days={momentum} today={today} selected={date} onPick={pick} loading={historyLoading} className={className} />
    );
  const waterStrip = <HydrationStrip key={date} date={date} hydration={hydration} />;

  const warnings =
    view && view.warnings.length > 0 ? (
      <div className="mb-5 space-y-2">
        {view.warnings.map((w) => <NoticeBanner tone="attn" dismissible key={`${date}-${w.code}-${w.message}`}>
          {humanizeWarning(w)}
        </NoticeBanner>)}
      </div>
    ) : null;

  return (
    <div className="@container/today">
      <PageHeader
        eyebrow={
          <>
            {fmtDate(date, { year: !isToday })}
            {next ? (
              <>
                {' · '}
                <span className="num normal-case tracking-normal">
                  Cycle {next.cycle_number} · {next.cycle_position}/{next.cycle_length}
                </span>
              </>
            ) : null}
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
            <span className="display-italic">{fmtDate(date)}</span>
          )
        }
        lede={<Lede view={view} loading={dash.initial || (dash.loading && !sameDay)} isToday={isToday} />}
        actions={
          <>
            <DateStepper date={date} today={today} onChange={pick} markersByDate={markersByDate} onMonthChange={onMonthChange} />
            <ShellToggle />
            {onboardingDone && !setupOpen ? (
              <button
                type="button"
                className="btn btn-quiet btn-sm"
                onClick={() => {
                  setSetupStep(0);
                  setSetupOpen(true);
                }}
              >
                <SlidersHorizontal size={14} aria-hidden /> Adjust setup
              </button>
            ) : null}
          </>
        }
      />

      {isToday || setupOpen ? <OnboardingGuide className="mb-6" settings={settings} forceOpen={setupOpen} initialStep={setupStep} onClose={closeSetup} /> : null}

      {/* Manual first: one tap each, no typing. In the Atelier bento the Training tile carries the session's own
          Start button beside the fuel dial, so this row drops its copy once the grid goes wide. */}
      <TodayActions
        className="mb-3"
        date={date}
        hydration={hydration}
        training={view?.training ?? null}
        loading={dayLoading}
        startClassName={shell === 'chronicle' ? undefined : '@4xl/today:hidden'}
      />

      {/* The one "type or speak it" field on this page (the top-bar pill steps aside on Today). */}
      <QuickLogBar context="today" date={date} className="mb-6 sm:mb-8" />

      {shell === 'chronicle' ? (
        <>
          {warnings}
          <div className="grid gap-y-8 @4xl/today:grid-cols-12 @4xl/today:gap-x-8">
            <div className="min-w-0 @4xl/today:col-span-8">
              {view ? (
                <ChronicleStream dash={view} hydration={hydration.data} cardio={cardioWeek.data?.activities ?? []} now={now} onLog={compose} onBulk={openBulk} onPour={(ml) => void water.pour(ml)} />
              ) : dash.error ? (
                <LoadError error={dash.error} what="this day" onRetry={dash.reload} />
              ) : (
                <SkeletonRows rows={5} />
              )}
            </div>
            {/* Summary rail beside the stream: Tide first, then hairline-separated bands. */}
            <aside aria-label="Day summary" className="min-w-0 border-t border-line pt-6 @4xl/today:col-span-4 @4xl/today:border-l @4xl/today:border-t-0 @4xl/today:pl-8 @4xl/today:pt-0">
              {companion ? (
                <div className="mb-5">
                  <TideCompanionCard summary={companion} compact />
                </div>
              ) : null}
              {consistency('pb-5')}
              <dl className="grid grid-cols-2 gap-x-4 gap-y-4 border-t border-line py-5">
                <Ledger label="Eaten" loading={dayLoading}>
                  {view ? <TotalNum totals={view.nutrition.totals} code="energy_kcal" unit={units.energy_unit} className="num-display" /> : <Num value={null} unknownTip="Couldn't load this day" />}
                </Ledger>
                <Ledger label="Left" loading={dayLoading}>
                  <Num value={energyValue(view?.nutrition.remaining.energy_kcal, units)} unit={units.energy_unit} className="num-display" unknownTip={view ? 'No target, or energy unknown' : "Couldn't load this day"} />
                </Ledger>
                <Ledger label="Protein" loading={dayLoading}>
                  {view ? <TotalNum totals={view.nutrition.totals} code="protein_g" decimals={0} unit="g" className="num-display" /> : <Num value={null} unknownTip="Couldn't load this day" />}
                </Ledger>
                {/* Same unit as the water strip below it: ml, or fl oz for imperial users. */}
                <Ledger label="Water" loading={(hydration.data === null && !hydration.error) || !units.ready}>
                  <Num value={fluidValue(hydration.data?.total_ml, units)} unit={fluidLabel(units)} className="num-display" unknownTip="Couldn't load hydration" />
                </Ledger>
              </dl>
              <div className="band">{waterStrip}</div>
              <div className="band">
                <FuelActions onBulkAdd={openBulk} onRepeat={() => void repeatYesterday()} repeating={repeating} />
              </div>
              <BodyPulse body={view?.body ?? null} progress={progress} className="band !pb-0" />
            </aside>
          </div>
        </>
      ) : (
        <>
          {warnings}
          <ViewTabs
            label="Today views"
            value={tab}
            onChange={setTab}
            className="mb-6"
            options={[
              { value: 'overview', label: 'Overview' },
              { value: 'activity', label: 'Activity', badge: pendingInbox.length > 0 ? pendingInbox.length : undefined, badgeTone: 'attn' },
            ]}
          />

          {tab === 'overview' ? (
            <div role="tabpanel" aria-label="Overview" className="grid grid-cols-1 gap-x-10 gap-y-6 @4xl/today:grid-cols-12">
              {companion ? (
                <div className="min-w-0 @4xl/today:col-span-12">
                  <TideCompanionCard summary={companion} variant="strip" />
                </div>
              ) : null}

              {/* The hero: one elevated Fuel surface. Inside it everything is open type and hairlines. */}
              <Card padded={false} role="region" aria-label="Fuel" className="@container/tile min-w-0 p-5 sm:p-6 @4xl/today:col-span-7">
                <BandHead
                  title="Fuel"
                  icon={<IconFuelFlame size={19} tone="coral" strokeWidth={1.8} />}
                  tone="coral"
                  aside={
                    <Link href={`/nutrition?date=${date}`} className={more}>
                      Diary <ArrowRight size={13} aria-hidden />
                    </Link>
                  }
                />
                {view ? (
                  <>
                    <div className="grid items-center gap-x-8 gap-y-6 @lg/tile:grid-cols-[minmax(0,240px)_1fr]">
                      <FuelDial nutrition={view.nutrition} size={252} />
                      <MacroColumns nutrition={view.nutrition} />
                    </div>
                    <div className="mt-6 border-t border-line pt-5">
                      <p className="mb-3 text-[13.5px] font-semibold text-ink">By meal</p>
                      <MealSlotBar meals={view.nutrition.meals} target={view.nutrition.targets?.energy_kcal ?? null} />
                      {loggedMeals === 0 ? <p className="mt-3 text-[13px] text-ink-2">Nothing logged {isToday ? 'yet' : 'on this day'}. Use Log meal, bulk add, or type one above.</p> : null}
                    </div>
                  </>
                ) : dash.error ? (
                  <LoadError error={dash.error} what="today's fuel" onRetry={dash.reload} />
                ) : (
                  <div className="grid items-center gap-x-8 gap-y-6 @lg/tile:grid-cols-[minmax(0,240px)_1fr]">
                    <Skeleton className="mx-auto aspect-square w-full max-w-[230px] !rounded-full" />
                    <SkeletonRows rows={3} />
                  </div>
                )}
                <div className="mt-5 border-t border-line pt-4">
                  <FuelActions onBulkAdd={openBulk} onRepeat={() => void repeatYesterday()} repeating={repeating} />
                </div>
              </Card>

              {/* Training and water: open bands beside the hero, split by a hairline. */}
              <div className="min-w-0 @4xl/today:col-span-5">
                <section aria-label="Training" className="min-w-0">
                  <BandHead
                    title="Training"
                    icon={<IconBarbell size={19} tone="gold" strokeWidth={1.8} />}
                    tone="gold"
                    aside={
                      <Link href="/training" className={more}>
                        Plan <ArrowRight size={13} aria-hidden />
                      </Link>
                    }
                  />
                  <TrainingCard training={view?.training ?? null} overview={training} cardio={view?.cardio ?? null} cardioWeek={cardioWeek} date={date} />
                </section>
                <div className="band mt-6 !pb-0">{waterStrip}</div>
              </div>

              <section aria-label="Body and trend" className="band min-w-0 @4xl/today:col-span-7">
                <BandHead title="Body & trend" icon={<IconScaleWave size={19} tone="cobalt" strokeWidth={1.8} />} tone="cobalt" />
                <BodyPulse body={view?.body ?? null} progress={progress} />
              </section>

              <section aria-label="Consistency" className="band min-w-0 @4xl/today:col-span-5">
                {consistency('')}
              </section>
            </div>
          ) : (
            <div role="tabpanel" aria-label="Activity" className="max-w-[880px]">
              {inbox.error && !inbox.data ? (
                <LoadError error={inbox.error} what="the inbox" onRetry={inbox.reload} compact />
              ) : pendingInbox.length > 0 ? (
                <section aria-label="Waiting on you" className="mb-8">
                  <BandHead
                    title="Waiting on you"
                    icon={<IconReceipts size={19} tone="coral" strokeWidth={1.8} />}
                    tone="coral"
                    aside={<span className="num rounded-md bg-coral-soft px-2 py-1 text-[12px] font-bold text-coral-ink">{pendingInbox.length} to review</span>}
                  />
                  <ul className="border-b border-line [&>li:first-child]:border-t-0">
                    {pendingInbox.slice(0, 6).map((item) => (
                      <InboxRow key={item.id} item={item} />
                    ))}
                  </ul>
                </section>
              ) : null}

              <section aria-label={isToday ? "Today's activity" : 'Activity on this day'}>
                <BandHead
                  title={isToday ? "Today's activity" : 'Activity on this day'}
                  icon={<IconReceipts size={19} tone="accent" strokeWidth={1.8} />}
                  tone="accent"
                  aside={
                    <Link href="/activity" className={more}>
                      All activity <ArrowRight size={13} aria-hidden />
                    </Link>
                  }
                />
                {view ? (
                  dayActivity.length > 0 ? (
                    <ul className="[&>li:first-child]:border-t-0">
                      {dayActivity.slice(0, 12).map((item) => (
                        <ReceiptRow key={item.id} item={item} now={now} />
                      ))}
                    </ul>
                  ) : (
                    <EmptyState title="No activity yet">Logged actions appear here with quick Undo.</EmptyState>
                  )
                ) : dash.error ? (
                  <LoadError error={dash.error} what="this day" onRetry={dash.reload} compact />
                ) : (
                  <SkeletonRows rows={4} />
                )}
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}

const HEAD_TONE: Record<'coral' | 'gold' | 'cobalt' | 'accent', string> = {
  coral: 'bg-coral-soft text-coral-ink',
  gold: 'bg-gold-soft text-gold-ink',
  cobalt: 'bg-cobalt-soft text-cobalt-ink',
  accent: 'bg-accent-soft text-accent-ink',
};

/** A band's header: a soft semantic icon tile (no frame), the title, and an optional aside link. */
function BandHead({ title, icon, tone = 'accent', aside }: { title: string; icon?: ReactNode; tone?: keyof typeof HEAD_TONE; aside?: ReactNode }) {
  return (
    <header className="mb-4 flex items-center justify-between gap-3">
      <h2 className="flex min-w-0 items-center gap-2.5 text-[16px] font-semibold tracking-[-0.015em] text-ink">
        {icon ? (
          <span aria-hidden className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-lg', HEAD_TONE[tone])}>
            {icon}
          </span>
        ) : null}
        <span className="truncate">{title}</span>
      </h2>
      {aside ? <div className="flex shrink-0 items-center">{aside}</div> : null}
    </header>
  );
}

function Ledger({ label, loading = false, children }: { label: string; loading?: boolean; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="eyebrow !text-[11px]">{label}</dt>
      <dd className="mt-1 text-[22px] font-medium leading-none tracking-[-0.03em] text-ink">{loading ? <Skeleton className="h-[22px] w-16" /> : children}</dd>
    </div>
  );
}

/** One line: what is left today, and what is next. */
function Lede({ view, loading, isToday }: { view: TodayView | null; loading: boolean; isToday: boolean }) {
  const units = useUnits();
  if (!view) return loading ? <Skeleton className="inline-block h-4 w-64 max-w-full align-middle" /> : "Couldn't load this day.";
  const rem = energyValue(view.nutrition.remaining.energy_kcal, units);
  const pRem = view.nutrition.remaining.protein_g;
  const next = view.training.next_planned;
  const active = view.training.active_session;
  const hasTarget = view.nutrition.targets?.energy_kcal != null;
  const strong = 'num font-semibold text-ink';
  return (
    <>
      {!hasTarget ? (
        <Link href="/goals" className="font-semibold text-ink underline decoration-dotted underline-offset-4">
          Set an energy target
        </Link>
      ) : rem === null ? (
        'Energy unknown for some items'
      ) : rem >= 0 ? (
        <>
          <span className={strong}>{fmt(rem)}</span> {units.energy_unit} left
          {pRem !== null && pRem > 0 ? (
            <>
              {' · '}
              <span className={strong}>{fmt(pRem)}</span> g protein to go
            </>
          ) : null}
        </>
      ) : (
        <>
          <span className={strong}>{fmt(Math.abs(rem))}</span> {units.energy_unit} over target
        </>
      )}
      {isToday && active ? ' · Workout in progress' : null}
      {isToday && !active && next ? (
        <>
          {' · '}
          <span className="font-semibold text-ink">{next.day_name}</span> next
        </>
      ) : null}
    </>
  );
}

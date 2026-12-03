'use client';

import { ArrowUpRight, ChevronDown, ChevronUp } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, notifyDataChanged, type WorkoutFinishedDto } from '../../../lib/client/api';
import { useApi } from '../../../lib/client/hooks';
import { fmtDuration, splitWorkoutTitle } from '../../../lib/client/format';
import { formatVolume, useSharedSettings, useUnits } from '../../../lib/client/units';
import { MUSCLE_LABEL, MUSCLES, muscleLoad, type Muscle } from '../../../lib/client/muscles';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { TideMascot } from '../../../components/mascot/TideMascot';
import { LiveSession } from '../../../components/training/LiveSession';
import { ProgramsHub } from '../../../components/training/ProgramsHub';
import { isEmptyAbandoned, MuscleSection, RecentSessions, sessionStartDetail, StartCard, TrophyShelf } from '../../../components/training/Sections';
import { SessionRecapSheet } from '../../../components/training/SessionRecap';
import { AnimatedNumber } from '../../../components/ui/AnimatedNumber';
import { useToast } from '../../../components/ui/Toast';
import { LoadError, Meter, PageHeader, SectionHead, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

type TrainingTab = 'recent' | 'split' | 'muscles' | 'records';

export default function TrainingPage() {
  const router = useRouter();
  const toast = useToast();
  const units = useUnits();
  const overview = useApi('training-overview', (signal) => api.training.overview(signal));
  const data = overview.data;
  const mascotOn = useSharedSettings()?.data?.preferences['ui.mascot_enabled'] !== false;
  // A session this tab just started, shown immediately while the overview catches up.
  const [startedId, setStartedId] = useState<string | null>(null);
  const [finish, setFinish] = useState<{ id: string; overview: typeof data } | null>(null);
  const [muscle, setMuscle] = useState<Muscle | null>(null);
  const [tab, setTab] = useState<TrainingTab>('recent');
  const [showHistoryWhileLive, setShowHistoryWhileLive] = useState(false);
  // Workout Complete recap: lives here so it outlasts the HUD, which unmounts once the session is finished.
  const [recap, setRecap] = useState<WorkoutFinishedDto | null>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const autoStarted = useRef(false);

  const serverActive = data?.active_session?.id ?? null;
  const finishedId = finish?.overview === data ? finish.id : null;
  const activeId = [startedId, serverActive].find((id) => id && id !== finishedId) ?? null;

  const handleStarted = (id: string) => {
    setFinish(null);
    setStartedId(id);
    setShowHistoryWhileLive(false);
  };

  // Deep links from Today: `?start=1` starts the next planned session once; `?session=active` scrolls to the HUD.
  useEffect(() => {
    if (!data || autoStarted.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('session') === 'active') {
      autoStarted.current = true;
      hudRef.current?.scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth', block: 'start' });
      return;
    }
    if (params.get('start') !== '1') return;
    autoStarted.current = true;
    router.replace('/training');
    if (data.active_session || !data.next_planned) return;
    api.workouts
      .start({ next_planned: true })
      .then((res) => {
        setStartedId(res.session.id);
        setShowHistoryWhileLive(false);
        notifyDataChanged();
        toast.push({ title: `${splitWorkoutTitle(res.session.title ?? 'Session').title || 'Session'} started`, detail: sessionStartDetail(res.session), tone: 'ok' });
      })
      .catch((error: unknown) => toast.fail("Couldn't start the session", error));
  }, [data, router, toast]);

  const musclesHit = useMemo(() => {
    if (!data) return 0;
    const load = muscleLoad(data.weekly_sets_by_muscle, data.muscle_volume_7d);
    return MUSCLES.filter((m) => load.sets[m] > 0).length;
  }, [data]);

  const prCount = data?.personal_records.length ?? 0;
  const loggedCount = data ? data.recent_sessions.filter((s) => !isEmptyAbandoned(s)).length : 0;
  const showOuterTabs = !activeId || showHistoryWhileLive;
  const weeklySetsGoal = Math.max(40, (data?.sessions_target_per_week ?? 4) * 16);
  const cardioMin7d = data?.cardio_last_7d ? Math.round(data.cardio_last_7d.moving_s / 60) : 0;

  const jumpToMuscles = () => {
    setTab('muscles');
    window.requestAnimationFrame(() => {
      tabsRef.current?.scrollIntoView({
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
        block: 'start',
      });
    });
  };

  return (
    <div>
      {/* A live session owns the screen: the page title, KPI pulse, and quick-log bar step aside until it ends. */}
      {activeId ? (
        <h1 className="sr-only">Training: live session</h1>
      ) : (
        <>
          <PageHeader
            eyebrow="Strength"
            title="Training"
            art={mascotOn ? <TideMascot stage="forged" pose="training" size={56} hideShadow /> : undefined}
          />

          {/* 4-tile Weekly Training Pulse KPI bar */}
          {overview.initial ? (
            <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              {Array.from({ length: 4 }, (_, i) => (
                <Skeleton key={i} className="h-[96px] w-full rounded-2xl" />
              ))}
            </div>
          ) : data ? (
            <section aria-label="Weekly training pulse" className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <div className="card p-3.5">
                <p className="eyebrow !text-[11px] !text-ink-2">Weekly sets · 7d</p>
                <p className="mt-1.5 flex items-baseline gap-1.5">
                  <AnimatedNumber value={data.weekly_total_sets} className="num kin text-[32px] font-semibold leading-none text-accent-ink" />
                  <span className="text-[12px] text-ink-3">sets</span>
                </p>
                <div className="mt-2.5">
                  <Meter value={data.weekly_total_sets} max={weeklySetsGoal} tone="accent" height={4} label="Weekly working sets" />
                </div>
              </div>

              <div className="card p-3.5">
                <p className="eyebrow !text-[11px] !text-ink-2">Sessions · 7d</p>
                <p className="mt-1.5 flex items-baseline gap-1">
                  <AnimatedNumber value={data.sessions_last_7d} className="num kin text-[32px] font-semibold leading-none text-ink" />
                  {data.sessions_target_per_week != null ? (
                    <span className="num text-[14px] text-ink-3">/ {data.sessions_target_per_week}</span>
                  ) : (
                    <span className="text-[12px] text-ink-3">{data.sessions_last_7d === 1 ? 'session' : 'sessions'}</span>
                  )}
                </p>
                <div className="mt-2.5">
                  <Meter value={data.sessions_last_7d} max={data.sessions_target_per_week} tone="accent" height={4} label="Weekly sessions target" />
                </div>
              </div>

              <div className="card p-3.5">
                <p className="eyebrow !text-[11px] !text-ink-2">Weekly tonnage</p>
                <p className="mt-1.5 flex items-baseline gap-1">
                  {units.ready ? (
                    <>
                      <span className="num kin text-[32px] font-semibold leading-none text-ink">
                        {formatVolume(data.weekly_total_volume_kg, units, { unit: false })}
                      </span>
                      <span className="text-[12px] text-ink-3">{units.load_unit}</span>
                    </>
                  ) : (
                    <Skeleton className="h-8 w-20" />
                  )}
                </p>
                <p className="mt-2 text-[12px] text-ink-3">7-day volume moved</p>
              </div>

              <div className="card flex flex-col justify-between p-3.5">
                <button
                  type="button"
                  onClick={jumpToMuscles}
                  className="-m-1.5 rounded-xl p-1.5 text-left transition-colors hover:bg-surface/65 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <p className="eyebrow flex items-center justify-between gap-1 !text-[11px] !text-ink-2">
                    <span>Muscles hit · 7d</span>
                    <ArrowUpRight size={13} className="text-ink-3" aria-hidden />
                  </p>
                  <p className="mt-1.5 flex items-baseline gap-1">
                    <span className="num kin text-[32px] font-semibold leading-none text-ink">{musclesHit}</span>
                    <span className="num text-[13px] text-ink-3">/ {MUSCLES.length} groups</span>
                  </p>
                </button>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  {cardioMin7d > 0 ? (
                    <Link
                      href="/cardio"
                      className="chip chip-cobalt num !h-6 !px-2 !text-[12px] hover:border-cobalt"
                      title={`${data.cardio_last_7d.sessions} cardio session${data.cardio_last_7d.sessions === 1 ? '' : 's'} in the last 7 days`}
                    >
                      Cardio 7d: {fmtDuration(data.cardio_last_7d.moving_s)}
                    </Link>
                  ) : (
                    <span className="text-[12px] text-ink-3">Tap for heatmap</span>
                  )}
                </div>
              </div>
            </section>
          ) : null}

          <QuickLogBar context="training" className="mb-6" />
        </>
      )}

      {overview.initial ? (
        <div className="space-y-6">
          <Skeleton className="h-[300px] w-full rounded-2xl" />
          <SkeletonRows rows={5} />
        </div>
      ) : !data ? (
        <LoadError error={overview.error} what="your training" onRetry={overview.reload} />
      ) : (
        <div className="space-y-8">
          <div ref={hudRef} className="scroll-mt-20">
            {activeId ? (
              <LiveSession
                key={activeId}
                sessionId={activeId}
                onReopened={(id) => {
                  setRecap(null);
                  handleStarted(id);
                }}
                onFinished={(result, action) => {
                  setFinish({ id: activeId, overview: data });
                  setStartedId(null);
                  setShowHistoryWhileLive(false);
                  if (action === 'finish') setRecap(result);
                }}
              />
            ) : (
              <StartCard overview={data} onStarted={handleStarted} onBrowsePrograms={() => setTab('split')} />
            )}
          </div>

          {activeId ? (
            <div className="flex items-center justify-between gap-3 border-t border-line pt-4">
              <p className="text-[12.5px] text-ink-3">
                {showHistoryWhileLive ? 'Browsing history while your session stays live above.' : 'Recent sessions, programs & records stay tucked away while you lift.'}
              </p>
              <button
                type="button"
                className="btn btn-quiet btn-sm shrink-0"
                aria-expanded={showHistoryWhileLive}
                onClick={() => setShowHistoryWhileLive((v) => !v)}
              >
                {showHistoryWhileLive ? (
                  <>
                    <ChevronUp size={14} aria-hidden /> Hide history
                  </>
                ) : (
                  <>
                    <ChevronDown size={14} aria-hidden /> Browse history
                  </>
                )}
              </button>
            </div>
          ) : null}

          {showOuterTabs ? (
            <div ref={tabsRef} className="animate-enter scroll-mt-16">
              <ViewTabs
                label="Training views"
                value={tab}
                onChange={setTab}
                options={[
                  { value: 'recent', label: 'Recent' },
                  { value: 'split', label: 'Programs' },
                  { value: 'muscles', label: 'Muscles' },
                  { value: 'records', label: 'Records', badge: prCount > 0 ? prCount : undefined },
                ]}
              />

              {tab === 'recent' ? (
                <section role="tabpanel" aria-label="Recent sessions" className="animate-enter pt-6">
                  <SectionHead title="Recent sessions" aside={loggedCount > 0 ? <span className="num text-[12px] text-ink-3">{loggedCount} logged</span> : undefined} />
                  <RecentSessions overview={data} onStarted={handleStarted} />
                </section>
              ) : null}

              {tab === 'split' ? (
                <section role="tabpanel" aria-label="Programs and split" className="animate-enter pt-6">
                  <SectionHead title="Programs & split" sub="Your running program, saved programs, and starter templates." />
                  <ProgramsHub overview={data} onStarted={handleStarted} />
                </section>
              ) : null}

              {tab === 'muscles' ? (
                <section role="tabpanel" aria-label="Muscle heatmap" className="animate-enter pt-6">
                  <SectionHead
                    title="Muscle heatmap"
                    sub="Tap any group to inspect 7-day volume and target exercises."
                    aside={
                      muscle ? (
                        <button type="button" className="chip chip-accent" onClick={() => setMuscle(null)} title="Clear muscle filter">
                          Filter: {MUSCLE_LABEL[muscle]} ×
                        </button>
                      ) : undefined
                    }
                  />
                  <MuscleSection overview={data} selected={muscle} onSelect={setMuscle} onStarted={handleStarted} />
                </section>
              ) : null}

              {tab === 'records' ? (
                <section role="tabpanel" aria-label="Personal records" className="animate-enter pt-6">
                  <SectionHead
                    title="PR trophy shelf"
                    sub="Best marks & e1RM trends."
                    aside={
                      muscle ? (
                        <button type="button" className="chip chip-accent" onClick={() => setMuscle(null)} title="Clear muscle filter">
                          Filter: {MUSCLE_LABEL[muscle]} ×
                        </button>
                      ) : undefined
                    }
                  />
                  <TrophyShelf overview={data} filter={muscle} onClearFilter={muscle ? () => setMuscle(null) : undefined} onStarted={handleStarted} />
                </section>
              ) : null}
            </div>
          ) : null}
        </div>
      )}

      <SessionRecapSheet result={recap} onClose={() => setRecap(null)} />
    </div>
  );
}

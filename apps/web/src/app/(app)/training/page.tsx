'use client';

import { ChevronDown, ChevronUp } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, notifyDataChanged, type WorkoutFinishedDto } from '../../../lib/client/api';
import { useApi } from '../../../lib/client/hooks';
import { splitWorkoutTitle } from '../../../lib/client/format';
import { useSharedSettings } from '../../../lib/client/units';
import { MUSCLE_LABEL, type Muscle } from '../../../lib/client/muscles';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { TideAvatar } from '../../../components/mascot/TideMascot';
import { LiveSession } from '../../../components/training/LiveSession';
import { ProgramsHub } from '../../../components/training/ProgramsHub';
import { isEmptyAbandoned, MuscleSection, RecentSessions, sessionStartDetail, StartCard, TrophyShelf } from '../../../components/training/Sections';
import { SessionRecapSheet } from '../../../components/training/SessionRecap';
import { AnimatedNumber } from '../../../components/ui/AnimatedNumber';
import { useToast } from '../../../components/ui/Toast';
import { LoadError, PageHeader, SectionHead, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

type TrainingTab = 'recent' | 'split' | 'muscles' | 'records';

export default function TrainingPage() {
  const router = useRouter();
  const toast = useToast();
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

  const prCount = data?.personal_records.length ?? 0;
  const loggedCount = data ? data.recent_sessions.filter((s) => !isEmptyAbandoned(s)).length : 0;
  const showOuterTabs = !activeId || showHistoryWhileLive;

  return (
    <div>
      {/* A live session owns the screen: the page title and the quick-log bar step aside until it ends. */}
      {activeId ? (
        <h1 className="sr-only">Training: live session</h1>
      ) : (
        <>
          <PageHeader
            eyebrow="Strength"
            title="Training"
            art={mascotOn && <TideAvatar mood="training" size={54} />}
            actions={
              data ? (
                <p className="text-[12.5px] text-ink-2">
                  <AnimatedNumber value={data.sessions_last_7d} className="num kin text-[30px] font-semibold text-accent-ink" />
                  {data.sessions_target_per_week != null ? (
                    <>
                      <span className="mx-1 text-ink-3">/</span>
                      <span className="num">{data.sessions_target_per_week}</span> <span className="text-ink-3">sessions · 7d</span>
                    </>
                  ) : (
                    <>
                      {' '}
                      <span className="text-ink-3">{data.sessions_last_7d === 1 ? 'session' : 'sessions'} · 7d</span>
                    </>
                  )}
                </p>
              ) : null
            }
          />

          <QuickLogBar context="training" className="-mt-1 mb-6" />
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
            <div className="animate-enter">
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
                  <SectionHead title="Recent sessions" aside={loggedCount > 0 ? <span className="num text-[11.5px] text-ink-3">{loggedCount} logged</span> : undefined} />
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
                    sub="Tap a muscle to inspect 7-day volume."
                    aside={
                      muscle ? (
                        <button type="button" className="chip chip-accent" onClick={() => setMuscle(null)} title="Clear muscle filter">
                          Filter: {MUSCLE_LABEL[muscle]} ×
                        </button>
                      ) : undefined
                    }
                  />
                  <MuscleSection overview={data} selected={muscle} onSelect={setMuscle} />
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

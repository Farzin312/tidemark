'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, notifyDataChanged } from '../../../lib/client/api';
import { useApi } from '../../../lib/client/hooks';
import { MUSCLE_LABEL, type Muscle } from '../../../lib/client/muscles';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { LiveSession } from '../../../components/training/LiveSession';
import { CyclePlanner, MuscleSection, RecentSessions, StartCard, TrophyShelf } from '../../../components/training/Sections';
import { AnimatedNumber } from '../../../components/ui/AnimatedNumber';
import { Num } from '../../../components/ui/Num';
import { useToast } from '../../../components/ui/Toast';
import { LoadError, PageHeader, SectionHead, Skeleton, SkeletonRows } from '../../../components/ui/kit';

export default function TrainingPage() {
  const router = useRouter();
  const toast = useToast();
  const overview = useApi('training-overview', (signal) => api.training.overview(signal));
  const data = overview.data;
  // A session this tab just started, shown immediately while the overview catches up.
  const [startedId, setStartedId] = useState<string | null>(null);
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const [muscle, setMuscle] = useState<Muscle | null>(null);
  const hudRef = useRef<HTMLDivElement>(null);
  const autoStarted = useRef(false);

  const serverActive = data?.active_session?.id ?? null;
  const activeId = [startedId, serverActive].find((id) => id && id !== finishedId) ?? null;

  // Deep links from Today: `?start=1` starts the next planned session once; `?session=active` scrolls to the HUD.
  useEffect(() => {
    if (!data || autoStarted.current) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('session') === 'active') {
      autoStarted.current = true;
      hudRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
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
        notifyDataChanged();
        toast.push({ title: `${res.session.title ?? 'Session'} started`, detail: 'Rest timer and plate loader are ready', tone: 'ok' });
      })
      .catch((error: unknown) => toast.fail("Couldn't start the session", error));
  }, [data, router, toast]);

  return (
    <div>
      <PageHeader
        eyebrow="Training"
        title={
          <>
            Lift, <span className="display-italic">logged</span>.
          </>
        }
        lede="Live session console, muscle volume, and rotating split."
        actions={
          data ? (
            <p className="text-[12.5px] text-ink-2">
              <AnimatedNumber value={data.sessions_last_7d} className="text-[22px] font-semibold text-ink" />
              <span className="mx-1 text-ink-3">/</span>
              <Num value={data.sessions_target_per_week} unknownTip="No weekly session target set" /> <span className="text-ink-3">sessions · 7d</span>
            </p>
          ) : null
        }
      />

      <QuickLogBar context="training" className="-mt-1 mb-6" />

      {overview.initial ? (
        <div className="space-y-6">
          <Skeleton className="h-[300px] w-full rounded-lg" />
          <SkeletonRows rows={5} />
        </div>
      ) : !data ? (
        <LoadError error={overview.error} what="your training" onRetry={overview.reload} />
      ) : (
        <div className="space-y-12">
          <div ref={hudRef} className="scroll-mt-24">
            {activeId ? (
              <LiveSession
                key={activeId}
                sessionId={activeId}
                onFinished={() => {
                  setFinishedId(activeId);
                  setStartedId(null);
                }}
              />
            ) : (
              <StartCard overview={data} onStarted={setStartedId} />
            )}
          </div>

          <section aria-label="Muscle heatmap">
            <SectionHead
              index="01"
              title="Muscle heatmap"
              sub="Tap a muscle to inspect 7-day volume."
              aside={muscle ? <span className="chip chip-accent">Filter: {MUSCLE_LABEL[muscle]}</span> : undefined}
            />
            <MuscleSection overview={data} selected={muscle} onSelect={setMuscle} />
          </section>

          <section aria-label="Rotating cycle planner">
            <SectionHead index="02" title="Rotating cycle planner" sub="Advances on completion." />
            <CyclePlanner overview={data} onStarted={setStartedId} />
          </section>

          <section aria-label="Personal record trophy shelf">
            <SectionHead index="03" title="PR trophy shelf" sub="Best marks & e1RM trends." />
            <TrophyShelf overview={data} filter={muscle} />
          </section>

          <section aria-label="Recent sessions">
            <SectionHead index="04" title="Recent sessions" />
            <RecentSessions overview={data} />
          </section>
        </div>
      )}
    </div>
  );
}

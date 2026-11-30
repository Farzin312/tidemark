'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api, notifyDataChanged } from '../../../lib/client/api';
import { useApi } from '../../../lib/client/hooks';
import { MUSCLE_LABEL, type Muscle } from '../../../lib/client/muscles';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { LiveSession } from '../../../components/training/LiveSession';
import { CyclePlanner, MuscleSection, RecentSessions, StartCard, TrophyShelf } from '../../../components/training/Sections';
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
        lede="A live HUD for the session in front of you, and a rotation that advances by sequence — never by the calendar, and never with a guilt streak."
        actions={
          data ? (
            <p className="text-[12.5px] text-ink-2">
              <span className="num text-[22px] font-semibold text-ink">{data.sessions_last_7d}</span>
              <span className="mx-1 text-ink-3">/</span>
              <Num value={data.sessions_target_per_week} unknownTip="No weekly session target set" /> <span className="text-ink-3">sessions · 7 days</span>
            </p>
          ) : null
        }
      />

      <QuickLogBar context="training" className="-mt-1 mb-6" />

      {overview.initial ? (
        <div className="space-y-6">
          <Skeleton className="h-[300px] w-full rounded-[28px]" />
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
              sub="Front and back. Tap a muscle to inspect its week and ask the Coach about it."
              aside={muscle ? <span className="chip chip-accent">Filter: {MUSCLE_LABEL[muscle]}</span> : undefined}
            />
            <MuscleSection overview={data} selected={muscle} onSelect={setMuscle} />
          </section>

          <section aria-label="Rotating cycle planner">
            <SectionHead index="02" title="Rotating cycle planner" sub="The wheel turns when a session is finished." />
            <CyclePlanner overview={data} onStarted={setStartedId} />
          </section>

          <section aria-label="Personal record trophy shelf">
            <SectionHead index="03" title="PR trophy shelf" sub="Medals by record type, with the e1RM trend underneath. Drag across a sparkline to read it." />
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

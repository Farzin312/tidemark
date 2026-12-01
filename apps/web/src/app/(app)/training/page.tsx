'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { api, notifyDataChanged } from '../../../lib/client/api';
import { useApi } from '../../../lib/client/hooks';
import { MUSCLE_LABEL, type Muscle } from '../../../lib/client/muscles';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { LiveSession } from '../../../components/training/LiveSession';
import { CyclePlanner, MuscleSection, RecentSessions, StartCard, TrophyShelf } from '../../../components/training/Sections';
import { AnimatedNumber } from '../../../components/ui/AnimatedNumber';
import { Num } from '../../../components/ui/Num';
import { useToast } from '../../../components/ui/Toast';
import { cx, LoadError, PageHeader, SectionHead, Skeleton, SkeletonRows } from '../../../components/ui/kit';

type TrainingTab = 'recent' | 'split' | 'muscles' | 'records';

const TRAINING_TABS: readonly { id: TrainingTab; label: string }[] = [
  { id: 'recent', label: 'Recent' },
  { id: 'split', label: 'Split' },
  { id: 'muscles', label: 'Muscles' },
  { id: 'records', label: 'Records' },
];

export default function TrainingPage() {
  const router = useRouter();
  const toast = useToast();
  const tabBaseId = useId();
  const overview = useApi('training-overview', (signal) => api.training.overview(signal));
  const data = overview.data;
  // A session this tab just started, shown immediately while the overview catches up.
  const [startedId, setStartedId] = useState<string | null>(null);
  const [finishedId, setFinishedId] = useState<string | null>(null);
  const [muscle, setMuscle] = useState<Muscle | null>(null);
  const [tab, setTab] = useState<TrainingTab>('recent');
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

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = TRAINING_TABS.length;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % count;
    else if (event.key === 'ArrowLeft') next = (index - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    if (next === null) return;
    event.preventDefault();
    const target = TRAINING_TABS[next];
    if (!target) return;
    setTab(target.id);
    document.getElementById(`${tabBaseId}-tab-${target.id}`)?.focus();
  };

  const prCount = data?.personal_records.length ?? 0;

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
        <div className="space-y-8">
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

          <div>
            <div className="no-scrollbar -mx-1 overflow-x-auto border-b border-line px-1">
              <div role="tablist" aria-label="Training views" className="flex min-w-max items-center gap-6">
                {TRAINING_TABS.map((t, i) => {
                  const active = tab === t.id;
                  const badge = t.id === 'records' && prCount > 0 ? prCount : null;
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
                      {badge !== null ? (
                        <span className={cx('num rounded-full px-1.5 py-0.5 text-[11px] leading-none', active ? 'bg-accent-soft text-accent-ink' : 'bg-surface text-ink-3')}>
                          {badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {tab === 'recent' ? (
              <section
                id={`${tabBaseId}-panel-recent`}
                role="tabpanel"
                aria-labelledby={`${tabBaseId}-tab-recent`}
                className="animate-enter pt-6"
              >
                <SectionHead title="Recent sessions" aside={data.recent_sessions.length > 0 ? <span className="num text-[11.5px] text-ink-3">{data.recent_sessions.length} logged</span> : undefined} />
                <RecentSessions overview={data} />
              </section>
            ) : null}

            {tab === 'split' ? (
              <section
                id={`${tabBaseId}-panel-split`}
                role="tabpanel"
                aria-labelledby={`${tabBaseId}-tab-split`}
                className="animate-enter pt-6"
              >
                <SectionHead title="Rotating cycle planner" sub="Advances on completion." />
                <CyclePlanner overview={data} onStarted={setStartedId} />
              </section>
            ) : null}

            {tab === 'muscles' ? (
              <section
                id={`${tabBaseId}-panel-muscles`}
                role="tabpanel"
                aria-labelledby={`${tabBaseId}-tab-muscles`}
                className="animate-enter pt-6"
              >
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
              <section
                id={`${tabBaseId}-panel-records`}
                role="tabpanel"
                aria-labelledby={`${tabBaseId}-tab-records`}
                className="animate-enter pt-6"
              >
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
                <TrophyShelf overview={data} filter={muscle} onClearFilter={muscle ? () => setMuscle(null) : undefined} />
              </section>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

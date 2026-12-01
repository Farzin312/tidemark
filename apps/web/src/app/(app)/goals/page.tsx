'use client';

import { useEffect, useId, useState, type KeyboardEvent } from 'react';
import { api } from '../../../lib/client/api';
import { useApi } from '../../../lib/client/hooks';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { ActiveGoals, Proposals } from '../../../components/goals/GoalCards';
import { draftFromGoal, MacroBuilder, type MacroDraft } from '../../../components/goals/MacroBuilder';
import { WeightCone } from '../../../components/goals/WeightCone';
import { cx, LoadError, PageHeader, SectionHead, Skeleton, SkeletonRows } from '../../../components/ui/kit';

type GoalsTab = 'active' | 'pace' | 'targets';

const GOALS_TABS: readonly { id: GoalsTab; label: string }[] = [
  { id: 'active', label: 'Active' },
  { id: 'pace', label: 'Pace model' },
  { id: 'targets', label: 'Targets' },
];

export default function GoalsPage() {
  const tabBaseId = useId();
  const goals = useApi('goals', (signal) => api.goals.overview(signal));
  const progress = useApi('progress:30', (signal) => api.progress.overview(30, signal));
  const [highlight, setHighlight] = useState<string | null>(null);
  const [edited, setEdited] = useState<MacroDraft | null>(null);
  const [tab, setTab] = useState<GoalsTab>('active');

  useEffect(() => {
    setHighlight(new URLSearchParams(window.location.search).get('proposal'));
  }, []);

  const data = goals.data;
  const weight = progress.data?.weight ?? null;
  const trendKg = weight && weight.trend.length > 0 ? (weight.trend[weight.trend.length - 1]?.value ?? null) : null;
  const weightKg = trendKg !== null && weight?.unit === 'lb' ? trendKg / 2.20462 : trendKg;
  const nutrition = data?.active.find((g) => g.kind === 'nutrition_targets') ?? null;
  const body = data?.active.find((g) => g.kind === 'body_weight') ?? null;
  const draft = edited ?? draftFromGoal(nutrition, weightKg);

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const count = GOALS_TABS.length;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % count;
    else if (event.key === 'ArrowLeft') next = (index - 1 + count) % count;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = count - 1;
    if (next === null) return;
    event.preventDefault();
    const target = GOALS_TABS[next];
    if (!target) return;
    setTab(target.id);
    document.getElementById(`${tabBaseId}-tab-${target.id}`)?.focus();
  };

  return (
    <div>
      <PageHeader
        eyebrow="Goals"
        title={
          <>
            Where you&apos;re <span className="display-italic">headed</span>.
          </>
        }
        lede="Weight pace, daily macros, and pending Coach proposals."
      />

      <QuickLogBar context="goals" className="-mt-1 mb-6" />

      {goals.initial ? (
        <div className="space-y-6">
          <Skeleton className="h-[320px] w-full rounded-3xl" />
          <SkeletonRows rows={4} />
        </div>
      ) : !data ? (
        <LoadError error={goals.error} what="your goals" onRetry={goals.reload} />
      ) : (
        <div className="space-y-8">
          {data.proposals.length > 0 ? (
            <section aria-label="Proposals awaiting your decision">
              <SectionHead title="Waiting on you" aside={<span className="chip chip-attn num">{data.proposals.length}</span>} />
              <Proposals proposals={data.proposals} highlight={highlight} />
            </section>
          ) : null}

          <div>
            <div className="no-scrollbar -mx-1 overflow-x-auto border-b border-line px-1">
              <div role="tablist" aria-label="Goals views" className="flex min-w-max items-center gap-6">
                {GOALS_TABS.map((t, i) => {
                  const active = tab === t.id;
                  const badge = t.id === 'active' && data.active.length > 0 ? data.active.length : null;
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

            {tab === 'active' ? (
              <section id={`${tabBaseId}-panel-active`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-active`} className="animate-enter pt-6">
                <SectionHead title="In effect now" aside={<span className="num text-[11.5px] text-ink-3">{data.active.length} active</span>} />
                <ActiveGoals overview={data} onNavigate={setTab} />
              </section>
            ) : null}

            {tab === 'pace' ? (
              <section id={`${tabBaseId}-panel-pace`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-pace`} className="animate-enter pt-6">
                <SectionHead title="Pace & projected weight" />
                {progress.initial ? (
                  <Skeleton className="h-[320px] w-full rounded-3xl" />
                ) : (
                  <WeightCone
                    weight={weight}
                    tdeeKcal={progress.data?.tdee?.estimate_kcal ?? null}
                    active={body}
                    onUseEnergy={(kcal) => {
                      setEdited({ ...draft, kcal });
                      setTab('targets');
                    }}
                  />
                )}
              </section>
            ) : null}

            {tab === 'targets' ? (
              <section id={`${tabBaseId}-panel-targets`} role="tabpanel" aria-labelledby={`${tabBaseId}-tab-targets`} className="animate-enter pt-6">
                <SectionHead title="Daily targets" />
                <MacroBuilder draft={draft} onDraft={setEdited} weightKg={weightKg} current={nutrition} />
              </section>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}

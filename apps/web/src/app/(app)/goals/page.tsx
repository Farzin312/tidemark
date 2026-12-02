'use client';

import { useEffect, useState } from 'react';
import { api } from '../../../lib/client/api';
import { displayToKg, useUnits } from '../../../lib/client/units';
import { useApi } from '../../../lib/client/hooks';
import { IconGoals, IconSpark } from '../../../components/ui/CadenceIcons';
import { useCoach } from '../../../components/coach/CoachProvider';
import { ActiveGoals, Proposals } from '../../../components/goals/GoalCards';
import { draftFromGoal, MacroBuilder, type MacroDraft } from '../../../components/goals/MacroBuilder';
import { WeightCone } from '../../../components/goals/WeightCone';
import { LoadError, PageHeader, SectionHead, Skeleton, SkeletonRows, ViewTabs } from '../../../components/ui/kit';

type GoalsTab = 'active' | 'pace' | 'targets';

export default function GoalsPage() {
  const goals = useApi('goals', (signal) => api.goals.overview(signal));
  const progress = useApi('progress:30', (signal) => api.progress.overview(30, signal));
  const [highlight, setHighlight] = useState<string | null>(null);
  const [edited, setEdited] = useState<MacroDraft | null>(null);
  const [tab, setTab] = useState<GoalsTab>('active');

  useEffect(() => {
    setHighlight(new URLSearchParams(window.location.search).get('proposal'));
  }, []);

  const units = useUnits();
  const coach = useCoach();
  const data = goals.data;
  const weight = progress.data?.weight ?? null;
  const trendValue = weight && weight.trend.length > 0 ? (weight.trend[weight.trend.length - 1]?.value ?? null) : null;
  const weightKg = trendValue !== null && weight ? displayToKg(trendValue, weight.unit) : null;
  const nutrition = data?.active.find((g) => g.kind === 'nutrition_targets') ?? null;
  const body = data?.active.find((g) => g.kind === 'body_weight') ?? null;
  const draft = edited ?? draftFromGoal(nutrition, weightKg);

  return (
    <div className="@container/goals">
      <PageHeader
        title="Goals"
        art={<IconGoals size={46} tone="gold" />}
        lede="Weight pace, daily macros, and pending Coach proposals."
        actions={<button type="button" className="btn btn-sm tactile" onClick={() => coach.compose('Propose an adjustment to my goals.', 'tdee')}><IconSpark size={14} /> Propose adjustment</button>}
      />

      {goals.initial || !units.ready ? (
        <div className="space-y-6">
          <Skeleton className="h-[320px] w-full rounded-3xl" />
          <SkeletonRows rows={4} />
        </div>
      ) : !data ? (
        <LoadError error={goals.error} what="your goals" onRetry={goals.reload} />
      ) : (
        <div className="space-y-8">
          <div>
            <ViewTabs
              label="Goals views"
              value={tab}
              onChange={setTab}
              options={[
                { value: 'active', label: 'Active', badge: data.active.length > 0 ? data.active.length : undefined },
                { value: 'pace', label: 'Pace model' },
                { value: 'targets', label: 'Targets' },
              ]}
            />

            {tab === 'active' ? (
              <section role="tabpanel" aria-label="Active goals" className="animate-enter pt-6">
                {data.proposals.length > 0 ? (
                  <section className="mb-6" aria-label="Proposals awaiting your decision">
                    <SectionHead title="Waiting on you" aside={<span className="chip chip-attn num">{data.proposals.length}</span>} />
                    <Proposals proposals={data.proposals} highlight={highlight} />
                  </section>
                ) : null}
                <SectionHead title="In effect now" aside={<span className="num text-[11.5px] text-ink-3">{data.active.length} active</span>} />
                <ActiveGoals overview={data} onNavigate={setTab} />
              </section>
            ) : null}

            {tab === 'pace' ? (
              <section role="tabpanel" aria-label="Pace model" className="animate-enter pt-6">
                <SectionHead title="Pace & projected weight" />
                {progress.initial ? (
                  <Skeleton className="h-[320px] w-full rounded-3xl" />
                ) : progress.error && !progress.data ? (
                  <LoadError error={progress.error} what="your weight trend" onRetry={progress.reload} />
                ) : (
                  <WeightCone
                    key={weight?.trend.length ? 'with-trend' : 'empty'}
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
              <section role="tabpanel" aria-label="Daily targets" className="animate-enter pt-6">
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

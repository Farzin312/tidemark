'use client';

import { useEffect, useState } from 'react';
import { api } from '../../../lib/client/api';
import { useApi } from '../../../lib/client/hooks';
import { QuickLogBar } from '../../../components/coach/QuickLogBar';
import { ActiveGoals, Proposals } from '../../../components/goals/GoalCards';
import { draftFromGoal, MacroBuilder, type MacroDraft } from '../../../components/goals/MacroBuilder';
import { WeightCone } from '../../../components/goals/WeightCone';
import { LoadError, PageHeader, SectionHead, Skeleton, SkeletonRows } from '../../../components/ui/kit';

export default function GoalsPage() {
  const goals = useApi('goals', (signal) => api.goals.overview(signal));
  // The projection starts from the current trend weight and expenditure estimate; goals still load without it.
  const progress = useApi('progress:30', (signal) => api.progress.overview(30, signal));
  const [highlight, setHighlight] = useState<string | null>(null);
  const [edited, setEdited] = useState<MacroDraft | null>(null);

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

  return (
    <div>
      <PageHeader
        eyebrow="Goals"
        title={
          <>
            Where you&apos;re <span className="display-italic">headed</span>.
          </>
        }
        lede="Pick a pace and see when you would arrive, shape daily targets with linked sliders, and review anything the Coach proposes before it takes effect."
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
        <div className="space-y-12">
          {data.proposals.length > 0 ? (
            <section aria-label="Proposals awaiting your decision">
              <SectionHead index="00" title="Waiting on you" sub="Proposed changes with their reasons. Nothing applies until you accept." aside={<span className="chip chip-attn num">{data.proposals.length}</span>} />
              <Proposals proposals={data.proposals} highlight={highlight} />
            </section>
          ) : null}

          <section aria-label="Rate of change and projected weight">
            <SectionHead index="01" title="Pace & projected weight" sub="Slide the rate; the cone redraws. Drag across the chart to read any week." />
            {progress.initial ? (
              <Skeleton className="h-[320px] w-full rounded-3xl" />
            ) : (
              <WeightCone
                weight={weight}
                tdeeKcal={progress.data?.tdee?.estimate_kcal ?? null}
                active={body}
                onUseEnergy={(kcal) => {
                  setEdited({ ...draft, kcal });
                  document.getElementById('macro-builder')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                }}
              />
            )}
          </section>

          <section id="macro-builder" aria-label="Daily energy and macro targets" className="scroll-mt-24">
            <SectionHead index="02" title="Daily targets" sub="Energy, protein and fat are yours to set; carbohydrate balances the rest." />
            <MacroBuilder draft={draft} onDraft={setEdited} weightKg={weightKg} current={nutrition} />
          </section>

          <section aria-label="Active goals">
            <SectionHead index="03" title="In effect now" aside={<span className="num text-[11.5px] text-ink-3">{data.active.length} active</span>} />
            <ActiveGoals overview={data} />
          </section>
        </div>
      )}
    </div>
  );
}

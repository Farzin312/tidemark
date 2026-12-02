'use client';

import { ArrowUpRight, CalendarDays, Dumbbell, Flame, Trophy } from 'lucide-react';
import Link from 'next/link';
import type { GamificationSummaryDto, MedalProgressDto, MonthlyChallengeDto } from '../../lib/client/api';
import { TideMascot } from '../mascot/TideMascot';
import { cx, Meter } from '../ui/kit';
import { TideRings } from './TideRings';

export const MONTHLY_TITLES: Record<MonthlyChallengeDto['id'], string> = {
  monthly_consistency: 'Steady Current',
  monthly_iron: 'Monthly Iron',
  monthly_protein: 'Protein Anchor',
  monthly_pr_hunter: 'PR Hunter',
  monthly_perfect_weeks: 'Perfect Weeks',
};

const TIER_RANK: Record<MedalProgressDto['tier'], number> = { locked: 0, bronze: 1, silver: 2, gold: 3, obsidian: 4 };

export function TideCompanionCard({ summary, hideTrophyLink = false, compact = false }: {
  summary: GamificationSummaryDto;
  hideTrophyLink?: boolean;
  compact?: boolean;
}) {
  const { level, mascot, medals, monthly_challenges: challenges, rings, streak } = summary;
  const badges = medals.filter((medal) => medal.tier !== 'locked')
    .sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier]).slice(0, 3).map(({ id }) => id);
  const challenge = challenges.filter(({ tier }) => tier === 'locked')
    .sort((a, b) => b.progress_fraction - a.progress_fraction)[0] ?? challenges[0];
  const attributes = [
    { label: 'Strength', score: mascot.strength_score, tone: 'accent' },
    { label: 'Vitality', score: mascot.vitality_score, tone: 'cobalt' },
    { label: 'Goal Momentum', score: mascot.goal_momentum, tone: 'gold' },
  ] as const;

  return (
    <section aria-label="Tide companion" className={cx('@container/companion rounded-3xl border border-line bg-elevated', compact ? 'p-4' : 'p-5 sm:p-6')}>
      <div className="grid min-w-0 gap-5 @min-[41rem]/companion:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="display text-[22px] leading-tight text-ink">Tide Companion</h2>
            <span className="rounded-lg bg-accent-soft px-2 py-1 text-xs font-semibold text-accent-ink">Lv {level.level} · {level.rank_title}</span>
          </div>
          <div className="my-4 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3">
            <TideMascot stage={mascot.stage} mood={mascot.mood} stance={mascot.training_stance}
              badgeMedals={badges} interactive size={compact ? 88 : 108} ariaLabel="Cheer on Tide" />
            <div>
              {mascot.training_stance === 'lean_mass' && (
                <span className="mb-1.5 inline-flex items-center gap-1 rounded-md bg-surface px-2 py-1 text-xs font-semibold text-ink-2">
                  <Dumbbell size={13} aria-hidden />Lean Mass Mode
                </span>
              )}
              <p className="text-sm font-medium leading-snug text-ink">{mascot.caption}</p>
              <p className="num mb-1.5 mt-3 text-xs text-ink-2">{level.xp_in_level} / {level.xp_for_next_level} XP</p>
              <Meter label="Experience this level" value={level.xp_in_level} max={level.xp_for_next_level} height={5} />
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-3 border-t border-line pt-3">
            {attributes.map(({ label, score, tone }) => (
              <div key={label} className="grid grid-rows-subgrid row-span-3 gap-y-1">
                <dt className="text-xs font-medium text-ink-2">{label}</dt>
                <dd className="num text-lg font-semibold text-ink">{score}<span className="text-[10px] font-normal text-ink-3">/100</span></dd>
                <dd><Meter label={label} value={score} max={100} tone={tone} /></dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="min-w-0 self-center border-t border-line pt-4 @min-[41rem]/companion:border-l @min-[41rem]/companion:border-t-0 @min-[41rem]/companion:pl-5 @min-[41rem]/companion:pt-0">
          <TideRings rings={rings} compact={compact} />
        </div>
      </div>
      <footer className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <span className="inline-flex items-center gap-1.5 rounded-lg bg-surface px-2 py-1.5 text-xs font-medium text-ink">
          <Flame size={15} aria-hidden className="text-accent" />{streak.current_days}-day streak
        </span>
        {challenge && (
          <span className="inline-flex items-center gap-1.5 rounded-lg bg-surface px-2 py-1.5 text-xs font-medium text-ink">
            <CalendarDays size={15} aria-hidden className="text-cobalt" />{MONTHLY_TITLES[challenge.id]} · {challenge.value}/{challenge.threshold}
          </span>
        )}
        {!hideTrophyLink && (
          <Link href="/progress?tab=awards" className="link-target inline-flex min-h-11 items-center gap-1.5 rounded-md text-xs font-semibold text-accent-ink @min-[41rem]/companion:ml-auto">
            <Trophy size={15} aria-hidden />View Trophy Room &amp; Monthly Medals<ArrowUpRight size={14} aria-hidden />
          </Link>
        )}
      </footer>
    </section>
  );
}

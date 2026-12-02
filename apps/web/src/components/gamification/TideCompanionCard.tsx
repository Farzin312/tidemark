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
    { label: 'Momentum', score: mascot.goal_momentum, tone: 'gold' },
  ] as const;

  return (
    <section aria-label="Tide companion" className={cx('@container/companion', compact ? 'py-2' : 'rounded-3xl border border-line bg-elevated p-5 sm:p-7')}>
      <div className="grid min-w-0 gap-5 @min-[43rem]/companion:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] @min-[43rem]/companion:gap-7">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className={cx('display text-ink', compact ? 'text-[22px]' : 'text-2xl')}>Tide Companion</h2>
            <span className="inline-flex items-center rounded-full bg-accent px-3 py-1 text-xs font-semibold text-on-accent">Lv {level.level} · {level.rank_title}</span>
          </div>
          <div className="my-5 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-4">
            <TideMascot stage={mascot.stage} mood={mascot.mood} stance={mascot.training_stance}
              badgeMedals={badges} interactive size={compact ? 88 : 116} ariaLabel="Cheer on Tide" />
            <div className="min-w-0 max-w-md">
              {mascot.training_stance === 'lean_mass' && (
                <span className="mb-1.5 inline-flex items-center gap-1 text-xs font-semibold text-accent-ink">
                  <Dumbbell size={13} aria-hidden />Lean Mass Mode
                </span>
              )}
              <p className="text-sm font-medium leading-snug text-ink">{mascot.caption}</p>
              <p className="num mb-1.5 mt-3 text-[13px] text-ink-2"><strong className="text-ink">{level.xp_in_level}</strong> / {level.xp_for_next_level} XP</p>
              <Meter label="Experience this level" value={level.xp_in_level} max={level.xp_for_next_level} height={7} />
            </div>
          </div>
          <dl className="grid grid-cols-3 gap-x-3 gap-y-1 border-t border-line pt-4">
            {attributes.map(({ label, score, tone }) => (
              <div key={label} className="row-span-3 grid min-w-0 grid-rows-subgrid">
                <dt className="text-[13px] font-medium leading-tight text-ink-2">{label}</dt>
                <dd className="num kin text-3xl leading-none text-ink">{score}<span className="num ml-0.5 text-xs font-normal text-ink-2">/100</span></dd>
                <dd className="mt-1"><Meter label={label} value={score} max={100} tone={tone} height={4} /></dd>
              </div>
            ))}
          </dl>
        </div>
        <div className="min-w-0 border-t border-line pt-5 @min-[43rem]/companion:border-l @min-[43rem]/companion:border-t-0 @min-[43rem]/companion:pl-7 @min-[43rem]/companion:pt-0">
          <TideRings rings={rings} compact={compact} />
        </div>
      </div>
      <footer className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-coral-soft px-3 py-1.5 text-xs font-semibold text-coral-ink">
          <Flame size={15} aria-hidden className="shrink-0 text-coral" />{streak.current_days}-day streak
        </span>
        {challenge && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent-ink">
            <CalendarDays size={15} aria-hidden className="shrink-0" />{MONTHLY_TITLES[challenge.id]} · {challenge.value}/{challenge.threshold}
          </span>
        )}
        {!hideTrophyLink && (
          <Link href="/progress?tab=awards" className="inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-semibold text-accent-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-accent @min-[43rem]/companion:ml-auto">
            <Trophy size={16} aria-hidden />Trophy Room<ArrowUpRight size={15} aria-hidden />
          </Link>
        )}
      </footer>
    </section>
  );
}

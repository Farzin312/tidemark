'use client';

import { XP_AWARDS, type DailyQuestId } from '@cadence/domain';
import { ArrowRight, ArrowUpRight, CalendarDays, Check, Sparkles, Dumbbell, Flame, Trophy } from 'lucide-react';
import Link from 'next/link';
import type { GamificationSummaryDto, MedalProgressDto, MonthlyChallengeDto } from '../../lib/client/api';
import { formatVolume, useSharedSettings, useUnits } from '../../lib/client/units';
import { tideAppearance, TideMascot } from '../mascot/TideMascot';
import { cx, Meter, Skeleton } from '../ui/kit';
import { TideRings } from './TideRings';

export const MONTHLY_TITLES: Record<MonthlyChallengeDto['id'], string> = {
  monthly_consistency: 'Steady Current',
  monthly_iron: 'Monthly Iron',
  monthly_protein: 'Protein Anchor',
  monthly_pr_hunter: 'PR Hunter',
  monthly_perfect_weeks: 'Perfect Weeks',
  monthly_hydration: 'Hydration Rhythm',
  monthly_cardio: 'Cardio Current',
  monthly_volume: 'Volume Builder',
};

const TIER_RANK: Record<MedalProgressDto['tier'], number> = { locked: 0, bronze: 1, silver: 2, gold: 3, obsidian: 4 };

const XP_SOURCES = {
  completed_workouts: 'Workouts', meals_logged: 'Meals', prs: 'PRs', cardio_sessions: 'Cardio',
  daily_quests: 'Daily Quests', medal_tiers: 'Medals', monthly_challenges: 'Monthly Challenges',
  streak_days: 'Streaks', hydration_target_days: 'Hydration', weigh_ins: 'Weigh-ins',
} satisfies Record<keyof GamificationSummaryDto['xp_breakdown'], string>;

export const QUEST_ACTIONS = {
  quest_fuel: { href: '/nutrition', label: 'Log meal' },
  quest_protein: { href: '/nutrition', label: 'Log protein' },
  quest_move: { href: '/training', label: 'Start workout' },
  quest_hydrate: { href: '/nutrition', label: 'Log water' },
  quest_weigh_in: { href: '/progress?tab=measurements', label: 'Log weight' },
} satisfies Record<DailyQuestId, { href: string; label: string }>;

function QuestStrip({ summary }: { summary: GamificationSummaryDto }) {
  const completed = summary.daily_quests.filter((quest) => quest.completed).length;
  return <section aria-label="Today's daily quests">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <h3 className="text-sm font-semibold">Daily Quests</h3>
      <span className="num text-xs text-ink-2">{completed}/{summary.daily_quests.length} · +{XP_AWARDS.daily_quests} XP Combo{summary.daily_combo_completed && ' earned'}</span>
    </div>
    <ul className="mt-2 flex flex-wrap gap-1.5">
      {summary.daily_quests.map((quest) => <li key={quest.id}>
        {quest.completed
          ? <span className="chip tide-quest-sparkle bg-accent-soft text-accent-ink"><Check size={13} aria-hidden />{quest.title}<Sparkles size={12} className="text-gold-ink" /><span className="sr-only"> complete</span></span>
          : <Link className="chip border border-line text-accent-ink hover:border-accent" href={QUEST_ACTIONS[quest.id].href}>{quest.title}<ArrowRight size={12} aria-hidden /></Link>}
      </li>)}
    </ul>
  </section>;
}

export function TideCompanionCard({ summary, hideTrophyLink = false, compact = false, variant = 'full', hideQuests = false }: {
  summary: GamificationSummaryDto;
  hideTrophyLink?: boolean;
  compact?: boolean;
  variant?: 'full' | 'strip';
  hideQuests?: boolean;
}) {
  const { level, mascot, medals, monthly_challenges: challenges, rings, streak } = summary;
  const { title } = tideAppearance(useSharedSettings()?.data);
  const units = useUnits();
  const pose = mascot.mood === 'celebrating' ? 'celebrating'
    : mascot.mood === 'strong_bulk' ? 'flex'
    : mascot.mood === 'training' ? 'training'
    : mascot.training_stance === 'endurance' ? 'running' : 'standing';
  const badges = medals.filter((medal) => medal.tier !== 'locked')
    .sort((a, b) => TIER_RANK[b.tier] - TIER_RANK[a.tier]).slice(0, 3).map(({ id }) => id);
  const challenge = challenges.filter(({ tier }) => tier === 'locked')
    .sort((a, b) => b.progress_fraction - a.progress_fraction)[0] ?? challenges[0];
  const attributes = [
    { label: 'Strength', score: mascot.strength_score, tone: 'accent' },
    { label: 'Vitality', score: mascot.vitality_score, tone: 'coral' },
    { label: 'Momentum', score: mascot.goal_momentum, tone: 'gold' },
  ] as const;

  if (variant === 'strip') return <section aria-label="Tide companion" className="@container/strip rounded-2xl border border-line bg-elevated px-4 py-3">
    <div className="grid items-center gap-3 @min-[38rem]/strip:grid-cols-2">
      <div className="flex min-w-0 items-center gap-3">
        <TideMascot stage={mascot.stage} pose={pose} size={88} interactive ariaLabel="Cheer on Tide" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="chip bg-accent text-on-accent">Lv {level.level} · {level.rank_title}</span>
            {title && <span className="chip chip-accent max-w-full truncate">{title}</span>}
            <span className="chip bg-coral-soft text-coral-ink"><Flame size={13} aria-hidden />{streak.current_days}-day streak</span>
          </div>
          <p className="num my-1 text-xs text-ink-2">{level.xp_in_level} / {level.xp_for_next_level} XP</p>
          <Meter label="Experience this level" value={level.xp_in_level} max={level.xp_for_next_level} height={5} />
          <p className="mt-1.5 text-xs text-ink-2">{mascot.caption}</p>
        </div>
      </div>
      <div className="border-t border-line pt-2 @min-[38rem]/strip:border-l @min-[38rem]/strip:border-t-0 @min-[38rem]/strip:pl-4 @min-[38rem]/strip:pt-0">
        {!hideQuests && <QuestStrip summary={summary} />}
        {!hideTrophyLink && <Link href="/progress?tab=awards" className="mt-1.5 inline-flex items-center gap-1 text-xs font-semibold text-accent-ink">Wardrobe &amp; Awards <ArrowRight size={13} aria-hidden /></Link>}
      </div>
    </div>
  </section>;

  return (
    <section aria-label="Tide companion" className={cx('@container/companion', compact ? 'py-2' : 'rounded-3xl border border-line bg-elevated p-5 sm:p-7')}>
      <div className="grid min-w-0 gap-5 @min-[43rem]/companion:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] @min-[43rem]/companion:gap-7">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className={cx('display text-ink', compact ? 'text-[22px]' : 'text-2xl')}>Tide Companion</h2>
            <span className="inline-flex items-center rounded-full bg-accent px-3 py-1 text-xs font-semibold text-on-accent">Lv {level.level} · {level.rank_title}</span>
            {summary.streak_multiplier > 1 && <span className="chip bg-gold-soft text-gold-ink">{summary.streak_multiplier}× Quest XP</span>}
            {title && <span className="chip chip-accent max-w-full break-words">{title}</span>}
          </div>
          <div className="my-5 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-4">
            <TideMascot stage={mascot.stage} pose={pose}
              badgeMedals={badges} interactive size={120} ariaLabel="Cheer on Tide" />
            <div className="min-w-0 max-w-md">
              {mascot.training_stance === 'lean_mass' && (
                <span className="mb-1.5 inline-flex items-center gap-1 text-xs font-semibold text-accent-ink">
                  <Dumbbell size={13} aria-hidden />Lean Mass Mode
                </span>
              )}
              <p className="text-sm font-medium leading-snug text-ink">{mascot.caption}</p>
              <p className="num mb-1.5 mt-3 text-[13px] text-ink-2"><strong className="text-ink">{level.xp_in_level}</strong> / {level.xp_for_next_level} XP</p>
              <Meter label="Experience this level" value={level.xp_in_level} max={level.xp_for_next_level} height={7} />
              <details className="mt-2 text-xs">
                <summary className="cursor-pointer py-1 font-semibold text-accent-ink">XP breakdown</summary>
                <dl className="mt-1 divide-y divide-line">
                  {(Object.keys(XP_SOURCES) as (keyof typeof XP_SOURCES)[]).map((key) =>
                    <div key={key} className="flex flex-wrap justify-between gap-x-2 py-1"><dt>{XP_SOURCES[key]}</dt><dd className="num">{summary.xp_breakdown[key]} XP</dd></div>)}
                </dl>
              </details>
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
      {!hideQuests && <div className="mt-4 border-t border-line pt-4"><QuestStrip summary={summary} /></div>}
      <footer className="mt-5 flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-coral-soft px-3 py-1.5 text-xs font-semibold text-coral-ink">
          <Flame size={15} aria-hidden className="shrink-0 text-coral" />{streak.current_days}-day streak
        </span>
        {challenge && (
          <span className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1.5 text-xs font-semibold text-accent-ink">
            <CalendarDays size={15} aria-hidden className="shrink-0" />{MONTHLY_TITLES[challenge.id]} · {challenge.unit === 'volume_kg'
              ? units.ready ? `${formatVolume(challenge.value, units)} / ${formatVolume(challenge.next_tier_threshold ?? challenge.threshold, units)}` : <Skeleton className="h-3 w-16" />
              : `${challenge.value}/${challenge.next_tier_threshold ?? challenge.threshold}`}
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

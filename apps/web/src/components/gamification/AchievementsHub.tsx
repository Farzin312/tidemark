'use client';

import { MASCOT_STAGES } from '@cadence/domain';
import { Award, CalendarDays, Check, Diamond, LockKeyhole, Repeat2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { GamificationSummaryDto, MascotStateDto, MedalProgressDto, MonthlyChallengeDto } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { formatVolume, useUnits } from '../../lib/client/units';
import { TideMascot } from '../mascot/TideMascot';
import { cx, EmptyState, Meter, SectionHead, Sheet, Skeleton } from '../ui/kit';
import { MedalArt } from './MedalArt';
import { MONTHLY_TITLES } from './TideCompanionCard';

const CATEGORIES = ['all', 'strength', 'nutrition', 'consistency', 'mastery'] as const;
type Category = typeof CATEGORIES[number];
type Tier = MonthlyChallengeDto['tier'] | MedalProgressDto['tier'];
const STAGE_MOOD: Record<MascotStateDto['stage'], MascotStateDto['mood']> = {
  rookie: 'idle', steady: 'fueling', forged: 'training', vanguard: 'encouraging', titan: 'strong_bulk', apex: 'celebrating',
};
const TIER_FILL: Record<Tier, string> = {
  locked: 'bg-sunken text-ink-2', bronze: 'bg-coral-soft text-coral-ink', silver: 'bg-sunken text-ink',
  gold: 'border border-gold/30 bg-gold-soft text-gold-ink', platinum: 'bg-accent-soft text-accent-ink', obsidian: 'bg-[#131828] text-[#FBBF24]',
};
const CHALLENGE_UNITS: Record<MonthlyChallengeDto['unit'], string> = {
  active_days: 'active days', workouts: 'workouts', training_target_weeks: 'weeks on training target',
  protein_days: 'days on protein target', prs: 'personal records', perfect_weeks: 'perfect weeks',
};
const NEXT_MEDAL_TIER = { locked: 'Bronze', bronze: 'Silver', silver: 'Gold', gold: 'Obsidian', obsidian: null } as const;
const MEDAL_UNITS: Record<MedalProgressDto['id'], string> = {
  first_iron: 'workouts', pr_breaker: 'personal records', tonnage_titan: 'volume',
  split_devotee: 'weeks', heavy_volume_day: 'volume', fuel_architect: 'days', protein_anchor: 'days',
  hydration_wave: 'days', macro_maestro: 'days', tide_rising: 'days', scale_clarity: 'weigh-ins',
  cardio_engine: 'sessions', perfect_week: 'weeks', consistent_month: 'months', course_set: 'milestones',
  goal_crusher: 'milestones', monthly_champion: 'monthly awards', all_rounder: 'activity types',
};

function medalTitle(id: MedalProgressDto['id']) {
  return id.split('_').map((part) => part === 'pr' ? 'PR' : part[0]!.toUpperCase() + part.slice(1)).join(' ');
}

function TierChip({ tier, monthly = false }: { tier: Tier; monthly?: boolean }) {
  const Icon = tier === 'locked' ? LockKeyhole : Diamond;
  return (
    <span className={cx('inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold capitalize', TIER_FILL[tier])}>
      <Icon size={12} aria-hidden />{monthly && tier === 'locked' ? 'Bronze target' : tier}
    </span>
  );
}

function EvolutionRoadmap({ mascot, level }: { mascot: MascotStateDto; level: number }) {
  return (
    <section className="band" aria-label="Tide Evolution Roadmap">
      <SectionHead title="Tide Evolution Roadmap" sub={mascot.next_stage && mascot.levels_to_next_stage !== null ? (
        <>Reach <span className="font-semibold capitalize text-ink">{mascot.next_stage}</span> in {mascot.levels_to_next_stage} more {mascot.levels_to_next_stage === 1 ? 'level' : 'levels'}.</>
      ) : 'All six stages unlocked.'} />
      <ol className="grid grid-cols-3 gap-x-2 gap-y-4 @min-[34rem]/awards:grid-cols-6">
        {MASCOT_STAGES.map(({ stage, min_level }) => {
          const current = stage === mascot.stage;
          const earned = level >= min_level;
          const Icon = current ? Sparkles : earned ? Check : LockKeyhole;
          return (
            <li key={stage} aria-current={current ? 'step' : undefined}
              className={cx('flex min-w-0 flex-col items-center border-b-2 px-1 py-3', current ? 'border-accent bg-accent-soft' : 'border-line', stage === 'vanguard' && '[&>img]:-scale-x-100')}>
              <TideMascot stage={stage} mood={STAGE_MOOD[stage]} size={68}
                className={!earned && !current ? 'opacity-55 saturate-50' : undefined} ariaLabel={`Tide at the ${stage} stage`} />
              <span className="mt-2 text-sm font-semibold capitalize text-ink">{stage}</span>
              <span className="num mt-1 inline-flex items-center gap-1 text-xs text-ink-2">
                <Icon size={13} aria-label={current ? 'Current stage' : earned ? 'Unlocked' : 'Locked'} role="img" />Lv {min_level}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function MonthlyChallenge({ challenge }: { challenge: MonthlyChallengeDto }) {
  const { tier, value, threshold, progress_fraction, times_earned, months_earned } = challenge;
  const name = MONTHLY_TITLES[challenge.id];
  return (
    <article className="flex min-w-0 flex-col border-t border-line pt-4">
      <div className="flex flex-1 items-center gap-3">
        <MedalArt id={challenge.id} tier={tier} size={60} className="shrink-0" />
        <div className="min-w-0">
          <h3 className="mb-1 text-[15px] font-semibold leading-tight text-ink">{name}</h3>
          <TierChip tier={tier} monthly />
        </div>
      </div>
      <p className="mb-2 mt-4 text-[13px] leading-snug text-ink-2"><span className="num font-semibold text-ink">{value} / {threshold}</span> {CHALLENGE_UNITS[challenge.unit]}</p>
      <Meter label={name + ' monthly qualification'} value={progress_fraction} max={1} tone={tier === 'locked' ? 'accent' : 'gold'} height={6} />
      <div className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-2">
        <span className="inline-flex items-center gap-1 font-medium">
          <Repeat2 size={13} aria-hidden />×{times_earned} {times_earned === 1 ? 'month' : 'months'} earned
        </span>
        {months_earned.slice(-3).reverse().map((month) => <time key={month} dateTime={month} className="num">{month}</time>)}
      </div>
    </article>
  );
}

function MedalTile({ medal, onSelect }: { medal: MedalProgressDto; onSelect: () => void }) {
  const title = medalTitle(medal.id);
  return (
    <div className="group relative flex min-w-0 flex-col items-center rounded-xl bg-elevated px-3 pb-4 pt-6 text-center hover:bg-accent-soft focus-within:bg-accent-soft motion-safe:transition-[background-color,transform] motion-safe:active:scale-[.98]">
      {medal.repeatable && <span aria-label={medal.repeat_count + ' times earned'} className="num absolute right-2 top-2 inline-flex items-center gap-1 text-xs text-ink-2"><Repeat2 size={12} aria-hidden />×{medal.repeat_count}</span>}
      <MedalArt id={medal.id} tier={medal.tier} size={80} className="motion-safe:transition-transform motion-safe:group-hover:-translate-y-1" />
      <span className="my-2 flex flex-1 items-center text-sm font-semibold leading-tight text-ink">{title}</span>
      <TierChip tier={medal.tier} />
      <div className="mt-3 w-full max-w-36"><Meter label={title + ' tier progress'} value={medal.progress_fraction} max={1} tone={medal.tier === 'locked' ? 'accent' : 'gold'} height={5} /></div>
      <button type="button" onClick={onSelect} aria-haspopup="dialog" aria-label={`View ${title}, ${medal.tier}`}
        className="absolute inset-0 cursor-pointer rounded-xl focus-visible:outline-2 focus-visible:outline-accent" />
    </div>
  );
}

function MedalDetails({ medal }: { medal: MedalProgressDto }) {
  const units = useUnits();
  const unlocked = medal.tier !== 'locked';
  const title = medalTitle(medal.id);
  const art = <MedalArt id={medal.id} tier={medal.tier} size={148} />;
  const unit = MEDAL_UNITS[medal.id];
  function display(value: number) {
    if (unit !== 'volume') return <>{value.toLocaleString('en-US')} {value === 1 ? unit.replace(/s$/, '') : unit}</>;
    if (!units.ready) return <Skeleton className="inline-block h-4 w-16" />;
    return formatVolume(value, units, { decimals: Number.isInteger(value) && units.load_unit === 'kg' ? 0 : 2 });
  }

  return (
    <div>
      <div className="flex flex-col items-center py-4">
        {unlocked ? (
          <button type="button" aria-label={'Make ' + title + ' glint'} className="group relative rounded-2xl focus-visible:outline-2 focus-visible:outline-accent"
            onClick={(event) => {
              playSound('medal');
              if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
              const glint = event.currentTarget.querySelector('[data-glint]');
              glint?.animate?.([
                { opacity: 0, transform: 'scale(.55) rotate(-12deg)' },
                { opacity: 1, transform: 'scale(1.15) rotate(0deg)', offset: .4 },
                { opacity: 0, transform: 'scale(.85) rotate(12deg)' },
              ], { duration: 480, easing: 'ease-out' });
            }}>
            {art}
            <Sparkles size={38} data-glint aria-hidden className="pointer-events-none absolute right-1 top-2 text-gold opacity-0" />
          </button>
        ) : art}
        <div className="mt-2"><TierChip tier={medal.tier} /></div>
      </div>
      <dl className="mt-4 divide-y divide-line text-sm">
        <div className="flex justify-between gap-4 py-3"><dt className="text-ink-2">Current value</dt><dd className="num text-right font-medium">{display(medal.value)}</dd></div>
        <div className="flex justify-between gap-4 py-3"><dt className="text-ink-2">{NEXT_MEDAL_TIER[medal.tier] ? NEXT_MEDAL_TIER[medal.tier] + ' threshold' : 'Next tier'}</dt><dd className="num text-right font-medium">{medal.next_threshold === null ? 'Highest tier earned' : display(medal.next_threshold)}</dd></div>
        <div className="flex justify-between gap-4 py-3"><dt className="text-ink-2">{medal.repeatable ? 'Times earned' : 'Award type'}</dt><dd className="font-medium">{medal.repeatable ? '×' + medal.repeat_count : 'Lifetime medal'}</dd></div>
      </dl>
      <p className="mt-2 border-l-2 border-accent pl-3 text-sm leading-relaxed text-ink-2">{medal.hint}</p>
    </div>
  );
}

export function AchievementsHub({ summary }: { summary: GamificationSummaryDto }) {
  const [category, setCategory] = useState<Category>('all');
  const [selectedId, setSelectedId] = useState<MedalProgressDto['id'] | null>(null);
  const { mascot, level, medals, monthly_challenges: challenges } = summary;
  const selected = medals.find(({ id }) => id === selectedId);
  const visible = medals.filter((medal) => category === 'all' || medal.category === category);
  const unlocked = medals.filter((medal) => medal.tier !== 'locked').length;
  const month = challenges[0]?.month ?? summary.as_of_date.slice(0, 7);
  return (
    <div className="@container/awards min-w-0 space-y-3">
      <EvolutionRoadmap mascot={mascot} level={level.level} />
      <section className="band" aria-label="Repeatable monthly challenges">
        <SectionHead title="Monthly Challenges" aside={<span className="num flex items-center gap-1.5 text-xs text-ink-2"><CalendarDays size={14} aria-hidden /><time dateTime={month}>{month}</time></span>}
          sub="Earn each medal again when a new month begins." />
        <div className="grid gap-x-6 gap-y-5 @min-[29rem]/awards:grid-cols-2 @min-[44rem]/awards:grid-cols-3 @min-[70rem]/awards:grid-cols-5">
          {challenges.map((challenge) => <MonthlyChallenge key={challenge.id} challenge={challenge} />)}
        </div>
      </section>
      <section className="band" aria-label="Trophy Cabinet">
        <SectionHead title="Trophy Cabinet" aside={<span className="num flex items-center gap-1.5 text-xs text-ink-2"><Award size={15} aria-hidden />{unlocked}/{medals.length} unlocked</span>} />
        <div role="group" aria-label="Filter medals by category" className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto pb-1 sm:flex-wrap">
          {CATEGORIES.map((option) => <button key={option} type="button" aria-pressed={category === option}
            className="pill tactile shrink-0 capitalize" data-tone="accent" data-on={category === option}
            onClick={() => setCategory(option)}>{option}</button>)}
        </div>
        {visible.length ? (
          <div className="grid grid-cols-2 gap-3 @min-[30rem]/awards:grid-cols-3 @min-[45rem]/awards:grid-cols-4 @min-[60rem]/awards:grid-cols-6">
            {visible.map((medal) => <MedalTile key={medal.id} medal={medal} onSelect={() => setSelectedId(medal.id)} />)}
          </div>
        ) : <EmptyState title="No medals in this category" />}
      </section>
      <Sheet open={Boolean(selected)} onClose={() => setSelectedId(null)} title={selected ? medalTitle(selected.id) : 'Medal'} eyebrow="Trophy Cabinet" side="center" width={430}>
        {selected && <MedalDetails medal={selected} />}
      </Sheet>
    </div>
  );
}

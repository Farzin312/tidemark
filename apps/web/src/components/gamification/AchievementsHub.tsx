'use client';

import { MASCOT_STAGES } from '@cadence/domain';
import { Award, CalendarDays, Check, Diamond, LockKeyhole, Repeat2, Sparkles } from 'lucide-react';
import { useState } from 'react';
import type { GamificationSummaryDto, MascotStateDto, MedalProgressDto, MonthlyChallengeDto } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { formatVolume, useUnits } from '../../lib/client/units';
import { TideAvatar } from '../mascot/TideMascot';
import { cx, EmptyState, Meter, SectionHead, Sheet, Skeleton } from '../ui/kit';
import { MedalArt } from './MedalArt';
import { MONTHLY_TITLES } from './TideCompanionCard';

const CATEGORIES = ['all', 'strength', 'nutrition', 'consistency', 'mastery'] as const;
type Category = typeof CATEGORIES[number];
type Tier = MonthlyChallengeDto['tier'] | MedalProgressDto['tier'];
const TIER_FILL: Record<Tier, string> = {
  locked: 'bg-sunken', bronze: 'bg-[var(--coral-soft)]', silver: 'bg-surface',
  gold: 'bg-[var(--gold-soft)]', platinum: 'bg-[var(--cobalt-soft)]', obsidian: 'bg-ink text-bg',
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
    <span className={cx('inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-semibold capitalize', TIER_FILL[tier], tier !== 'obsidian' && 'text-ink')}>
      <Icon size={11} aria-hidden />{monthly && tier === 'locked' ? 'Bronze target' : tier}
    </span>
  );
}

function EvolutionRoadmap({ mascot, level }: { mascot: MascotStateDto; level: number }) {
  return (
    <section aria-label="Tide Evolution Roadmap">
      <SectionHead title="Tide Evolution Roadmap" sub={mascot.next_stage && mascot.levels_to_next_stage !== null ? (
        <>Reach <span className="font-semibold capitalize text-ink">{mascot.next_stage}</span> in {mascot.levels_to_next_stage} more {mascot.levels_to_next_stage === 1 ? 'level' : 'levels'}.</>
      ) : 'All six stages unlocked.'} />
      <ol className="grid grid-cols-3 gap-2 sm:grid-cols-6">
        {MASCOT_STAGES.map(({ stage, min_level }) => {
          const current = stage === mascot.stage;
          const earned = level >= min_level;
          const Icon = current ? Sparkles : earned ? Check : LockKeyhole;
          return (
            <li key={stage} aria-current={current ? 'step' : undefined}
              className={cx('relative flex min-w-0 flex-col items-center rounded-xl border px-1 py-3', current ? 'border-accent bg-accent-soft' : 'border-line bg-elevated')}>
              <Icon size={12} aria-label={current ? 'Current stage' : earned ? 'Unlocked' : 'Locked'} role="img" className="absolute right-2 top-2 text-ink-2" />
              <TideAvatar stage={stage} size={54} mood={current ? mascot.mood : 'idle'} />
              <span className="mt-1 text-xs font-semibold capitalize text-ink">{stage}</span>
              <span className="num mt-1 text-[11px] text-ink-2">Lv {min_level}</span>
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
  // The cabinet's top artwork finish is obsidian. Monthly awards name this tier platinum.
  const finish = tier === 'platinum' ? 'obsidian' : tier;
  return (
    <article className="flex min-w-0 flex-col rounded-2xl border border-line bg-elevated p-4">
      <div className="flex items-center gap-2.5">
        <MedalArt id={challenge.id} tier={finish} size={54} />
        <div className="min-w-0">
          <h3 className="mb-1 text-[15px] font-semibold leading-tight text-ink">{name}</h3>
          <TierChip tier={tier} monthly />
        </div>
      </div>
      <p className="mb-2 mt-4 text-xs leading-snug text-ink-2"><span className="num font-semibold text-ink">{value} / {threshold}</span> {CHALLENGE_UNITS[challenge.unit]}</p>
      <Meter label={name + ' monthly qualification'} value={progress_fraction} max={1} tone="gold" height={5} />
      <div className="mt-3 flex flex-wrap items-center gap-1.5">
        <span className="inline-flex items-center gap-1 rounded-md bg-surface px-2 py-1 text-[11px] font-medium text-ink-2">
          <Repeat2 size={12} aria-hidden />×{times_earned} {times_earned === 1 ? 'month' : 'months'} earned
        </span>
        {months_earned.slice(-3).reverse().map((month) => <time key={month} dateTime={month} className="num rounded border border-line px-1 text-[10px] text-ink-2">{month}</time>)}
      </div>
    </article>
  );
}

function MedalTile({ medal, onSelect }: { medal: MedalProgressDto; onSelect: () => void }) {
  const title = medalTitle(medal.id);
  return (
    <div className="group relative flex min-w-0 flex-col items-center rounded-2xl border border-line bg-elevated px-3 pb-4 pt-5 text-center hover:border-line-strong motion-safe:transition-transform motion-safe:active:scale-[.98]">
      {medal.repeatable && <span aria-label={medal.repeat_count + ' times earned'} className="num absolute right-2 top-2 inline-flex items-center gap-1 rounded bg-surface px-1.5 py-0.5 text-[10px] text-ink-2"><Repeat2 size={11} aria-hidden />×{medal.repeat_count}</span>}
      <MedalArt id={medal.id} tier={medal.tier} size={78} className="motion-safe:transition-transform motion-safe:group-hover:-translate-y-1" />
      <span className="my-2 flex flex-1 items-center text-sm font-semibold leading-tight text-ink">{title}</span>
      <TierChip tier={medal.tier} />
      <div className="mt-3 w-full"><Meter label={title + ' tier progress'} value={medal.progress_fraction} max={1} tone={medal.tier === 'locked' ? 'muted' : 'gold'} /></div>
      <button type="button" onClick={onSelect} aria-haspopup="dialog" aria-label={`View ${title}, ${medal.tier}`}
        className="absolute inset-0 rounded-2xl focus-visible:outline-2 focus-visible:outline-accent" />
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
      <div className="flex flex-col items-center rounded-2xl bg-surface px-4 py-5">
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
    <div className="min-w-0 space-y-7">
      <EvolutionRoadmap mascot={mascot} level={level.level} />
      <section className="band" aria-label="Repeatable monthly challenges">
        <SectionHead title="Monthly Challenges" aside={<span className="num flex items-center gap-1.5 text-xs text-ink-2"><CalendarDays size={14} aria-hidden /><time dateTime={month}>{month}</time></span>}
          sub="Earn each medal again when a new month begins." />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {challenges.map((challenge) => <MonthlyChallenge key={challenge.id} challenge={challenge} />)}
        </div>
      </section>
      <section className="band" aria-label="Trophy Cabinet">
        <SectionHead title="Trophy Cabinet" aside={<span className="num flex items-center gap-1.5 text-xs text-ink-2"><Award size={15} aria-hidden />{unlocked}/{medals.length} unlocked</span>} />
        <div role="group" aria-label="Filter medals by category" className="no-scrollbar -mx-1 mb-3 flex flex-nowrap gap-1 overflow-x-auto px-1">
          {CATEGORIES.map((option) => <button key={option} type="button" aria-pressed={category === option}
            className={cx('min-h-11 min-w-11 shrink-0 whitespace-nowrap rounded-lg px-2.5 text-xs font-semibold capitalize focus-visible:outline-2 focus-visible:outline-accent', category === option ? 'bg-ink text-bg' : 'text-ink-2 hover:bg-surface')}
            onClick={() => setCategory(option)}>{option}</button>)}
        </div>
        {visible.length ? (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5">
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

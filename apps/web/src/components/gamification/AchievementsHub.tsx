'use client';

import { DAILY_COMBO_MIN_QUESTS, MASCOT_STAGES, MASCOT_UNLOCKS, XP_AWARDS } from '@cadence/domain';
import { Award, CalendarDays, Check, Diamond, LockKeyhole, Repeat2, Sparkles } from 'lucide-react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useId, useState } from 'react';
import type { GamificationSummaryDto, MascotStateDto, MedalProgressDto, MonthlyChallengeDto } from '../../lib/client/api';
import { playSound } from '../../lib/client/sound';
import { parseLocalDate } from '../../lib/client/format';
import { formatFluid, formatVolume, useUnits } from '../../lib/client/units';
import { TideMascot, type TideMascotProps } from '../mascot/TideMascot';
import { cx, EmptyState, Meter, SectionHead, Sheet, Skeleton } from '../ui/kit';
import { CompanionStudio } from './CompanionStudio';
import { MedalArt } from './MedalArt';
import { MONTHLY_TITLES, QUEST_ACTIONS } from './TideCompanionCard';

const CATEGORIES = ['all', 'strength', 'nutrition', 'consistency', 'mastery'] as const;
type Category = typeof CATEGORIES[number];
type Tier = MonthlyChallengeDto['tier'] | MedalProgressDto['tier'];
const STAGE_APPEARANCE = {
  rookie: { costume: 'training', pose: 'standing', kit: 'cobalt' },
  steady: { costume: 'streetwear', pose: 'standing', kit: 'cobalt' },
  forged: { costume: 'iron_knight', pose: 'standing', kit: 'cobalt' },
  vanguard: { costume: 'dojo_master', pose: 'standing', kit: 'cobalt' },
  titan: { costume: 'training', pose: 'flex', kit: 'crimson' },
  apex: { costume: 'apex_champion', pose: 'standing', kit: 'cobalt' },
} satisfies Record<MascotStateDto['stage'], Required<Pick<TideMascotProps, 'costume' | 'pose' | 'kit'>>>;
const TIER_FILL: Record<Tier, string> = {
  locked: 'bg-sunken text-ink-2', bronze: 'bg-coral-soft text-coral-ink', silver: 'bg-sunken text-ink',
  gold: 'border border-gold/30 bg-gold-soft text-gold-ink', platinum: 'bg-accent-soft text-accent-ink', obsidian: 'bg-[#131828] text-[#FBBF24]',
};
const CHALLENGE_UNITS: Record<MonthlyChallengeDto['unit'], string> = {
  active_days: 'active days', workouts: 'workouts', training_target_weeks: 'weeks on training target',
  protein_days: 'days on protein target', prs: 'personal records', perfect_weeks: 'perfect weeks',
  hydration_days: 'days with water logged', cardio_sessions: 'cardio sessions', volume_kg: 'training volume',
};
const NEXT_MEDAL_TIER = { locked: 'Bronze', bronze: 'Silver', silver: 'Gold', gold: 'Obsidian', obsidian: null } as const;
const MEDAL_UNITS: Record<MedalProgressDto['id'], string> = {
  first_iron: 'workouts', pr_breaker: 'personal records', tonnage_titan: 'volume',
  split_devotee: 'weeks', heavy_volume_day: 'volume', fuel_architect: 'days', protein_anchor: 'days',
  hydration_wave: 'days', macro_maestro: 'days', tide_rising: 'days', scale_clarity: 'weigh-ins',
  cardio_engine: 'sessions', perfect_week: 'weeks', consistent_month: 'months', course_set: 'milestones',
  goal_crusher: 'milestones', monthly_champion: 'monthly awards', all_rounder: 'activity types',
  iron_cadence: 'strength days', meal_architect: 'meals', fuel_rhythm: 'days', perfect_day_club: 'days',
  ring_closer: 'rings', tide_ascendant: 'levels',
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
      <ol className="relative grid gap-2 before:absolute before:inset-y-5 before:left-5 before:w-0.5 before:bg-accent @min-[46rem]/awards:grid-cols-6 @min-[46rem]/awards:before:inset-x-[8%] @min-[46rem]/awards:before:top-5 @min-[46rem]/awards:before:h-0.5 @min-[46rem]/awards:before:w-auto">
        {MASCOT_STAGES.map(({ stage, min_level }) => {
          const current = stage === mascot.stage;
          const earned = level >= min_level;
          const Icon = current ? Sparkles : earned ? Check : LockKeyhole;
          const costume = MASCOT_UNLOCKS.find((item) => item.kind === 'costume' && item.value === STAGE_APPEARANCE[stage].costume);
          return (
            <li key={stage} aria-current={current ? 'step' : undefined}
              className="relative grid min-w-0 grid-cols-[2.5rem_1fr] items-center gap-2 @min-[46rem]/awards:flex @min-[46rem]/awards:flex-col">
              <span className={cx('z-1 mx-auto grid size-8 place-items-center rounded-lg border-2',
                earned ? 'border-accent bg-accent text-on-accent' : 'border-accent bg-elevated text-accent-ink')}>
                <Icon size={16} aria-label={current ? 'Current stage' : earned ? 'Unlocked stage' : 'Upcoming stage'} role="img" />
              </span>
              <div className={cx('grid h-full w-full min-w-0 grid-cols-[auto_1fr] items-center gap-x-3 rounded-xl border p-2 @min-[46rem]/awards:flex @min-[46rem]/awards:flex-col @min-[46rem]/awards:text-center',
                current ? 'border-accent bg-accent-soft' : 'border-accent/25 bg-elevated')}>
                <TideMascot stage={stage} {...STAGE_APPEARANCE[stage]} accessory="none" aura="none" size={64} animated={current} ariaLabel={`Tide at the ${stage} stage`} />
                <div>
                  <p className="text-sm font-semibold capitalize">{stage}</p>
                  <p className="num text-xs font-semibold text-accent-ink">Lv {min_level}</p>
                  <p className="mt-1 text-xs leading-snug text-ink-2">{stage === 'titan' ? 'Crimson Kit' : costume?.label}</p>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function DailyQuests({ summary }: { summary: GamificationSummaryDto }) {
  const units = useUnits();
  const completed = summary.daily_quests.filter((quest) => quest.completed).length;
  return <section className="band" aria-label="Daily Quests">
    <SectionHead title="Daily Quests" aside={<span className="chip bg-gold-soft text-gold-ink">Streak multiplier {summary.streak_multiplier}×</span>} />
    <div className="mb-4 rounded-xl border border-gold/35 bg-gold-soft px-3 py-2.5">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
        <h3 className="font-semibold">Daily Combo Bonus</h3>
        <span className="num text-xs">{Math.min(completed, DAILY_COMBO_MIN_QUESTS)} / {DAILY_COMBO_MIN_QUESTS} quests for +{XP_AWARDS.daily_quests} XP × {summary.streak_multiplier}{summary.daily_combo_completed && ' · Earned'}</span>
      </div>
      <Meter label="Daily Combo Bonus" value={completed} max={DAILY_COMBO_MIN_QUESTS} tone="gold" height={6} />
    </div>
    <ul className="grid gap-x-4 gap-y-3 @min-[30rem]/awards:grid-cols-2 @min-[55rem]/awards:grid-cols-5">
      {summary.daily_quests.map((quest) => {
        const progress = Math.min(quest.progress, quest.target);
        const score = quest.unit === 'ml'
          ? units.ready ? `${formatFluid(progress, units, { unit: false })} / ${formatFluid(quest.target, units)}` : <Skeleton className="h-3 w-16" />
          : `${Math.round(progress)} / ${Math.round(quest.target)}${quest.unit === 'g' ? ' g' : ''}`;
        return <li key={quest.id} className="grid grid-rows-[auto_1fr_auto_auto] gap-2 rounded-xl border border-line bg-elevated p-3">
          <div className="flex items-start justify-between gap-1">
            <h3 className="text-sm font-semibold">{quest.title}</h3>
            {quest.completed && <span className="tide-quest-sparkle inline-flex shrink-0 items-center rounded-md bg-accent-soft px-1 py-0.5 text-accent-ink" aria-label="Completed"><Check size={14} /><Sparkles size={12} className="text-gold-ink" /></span>}
          </div>
          <p className="text-xs text-ink-2">{quest.description}</p>
          <div className="num flex flex-wrap items-center justify-between gap-1 text-xs">
            {quest.target > 0 ? score : 'Set target'}<span className="font-semibold text-gold-ink">+{quest.xp_reward} XP</span>
          </div>
          <Meter label={quest.title} value={progress} max={quest.target} height={5} />
          {!quest.completed && <Link className="text-xs font-semibold text-accent-ink hover:underline" href={QUEST_ACTIONS[quest.id].href}>{QUEST_ACTIONS[quest.id].label} →</Link>}
        </li>;
      })}
    </ul>
  </section>;
}

const MONTHLY_TIERS = ['bronze', 'silver', 'gold', 'platinum'] as const;
const MONTH_LABEL = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' });

function MonthlyChallenge({ challenge }: { challenge: MonthlyChallengeDto }) {
  const units = useUnits();
  const { tier, value, times_earned, months_earned } = challenge;
  const name = MONTHLY_TITLES[challenge.id];
  const rank = MONTHLY_TIERS.findIndex((step) => step === tier);
  const next = MONTHLY_TIERS[rank + 1];
  const target = challenge.next_tier_threshold ?? challenge.threshold;
  const previouslyEarned = tier === 'locked' && times_earned > 0;
  const pastMonths = months_earned.filter((month) => month !== challenge.month).slice(-3).reverse();
  const score = challenge.unit !== 'volume_kg' ? `${value}${next ? ' / ' + target : ''} ${CHALLENGE_UNITS[challenge.unit]}`
    : units.ready ? `${formatVolume(value, units)}${next ? ' / ' + formatVolume(target, units) : ''}` : <Skeleton className="inline-block h-4 w-24" />;
  return (
    <article className="flex min-w-0 flex-col items-center rounded-2xl border border-line bg-elevated p-3 text-center sm:p-4">
      <MedalArt id={challenge.id} tier={previouslyEarned ? 'bronze' : tier} size={56} className="mb-2 min-[420px]:size-[72px]" />
      <h3 className="mb-1.5 text-base font-semibold leading-tight">{name}</h3>
      <TierChip tier={tier} monthly />
      {times_earned > 0 && <div className="mt-2 flex flex-wrap justify-center gap-1 text-xs text-ink-2">
        <span className="num inline-flex items-center gap-1 rounded bg-accent-soft px-1.5 text-accent-ink" aria-label={`${times_earned} months earned`}>
          <Repeat2 size={12} aria-hidden />{previouslyEarned ? `Prev · ×${times_earned}` : `×${times_earned}`}
        </span>
        {pastMonths.map((month) => <time key={month} dateTime={month}>{MONTH_LABEL.format(parseLocalDate(month))}</time>)}
      </div>}
      <p className="num mt-2 flex min-h-[2.4rem] items-center justify-center text-xs font-semibold">
        <span>{score}{next ? <> to <span className="capitalize">{next}</span></> : ' · Platinum earned'}</span>
      </p>
      <ol aria-label="Monthly tiers" className="mb-2 mt-auto grid w-full grid-cols-[1fr_1fr_1fr_auto] gap-0.5 pt-2 min-[420px]:grid-cols-4">
        {MONTHLY_TIERS.map((step, i) => <li key={step} aria-current={tier === step ? 'step' : undefined}
          className={cx('border-t-[3px] pt-1 text-[10px] capitalize', i <= rank ? 'border-accent font-bold text-accent-ink' : 'border-line text-ink-2')}>{step}</li>)}
      </ol>
      <Meter label={name + ' tier progress'} value={value} max={target} tone={tier === 'locked' ? 'accent' : 'gold'} height={6} />
    </article>
  );
}

function MedalTile({ medal, onSelect }: { medal: MedalProgressDto; onSelect: () => void }) {
  const title = medalTitle(medal.id);
  return (
    <div className="group relative flex min-w-0 flex-col items-center rounded-xl bg-elevated px-3 pb-4 pt-6 text-center hover:bg-accent-soft focus-within:bg-accent-soft motion-safe:transition-[background-color,transform] motion-safe:active:scale-[.98]">
      {medal.repeatable && medal.repeat_count > 0 && <span aria-label={medal.repeat_count + ' times earned'} className="num absolute right-2 top-2 inline-flex items-center gap-1 text-xs text-ink-2"><Repeat2 size={12} aria-hidden />×{medal.repeat_count}</span>}
      <MedalArt id={medal.id} tier={medal.tier} size={80} className="motion-safe:transition-transform motion-safe:group-hover:-translate-y-1" />
      <span className="my-2 flex flex-1 items-center text-sm font-semibold leading-tight text-ink">{title}</span>
      <TierChip tier={medal.tier} />
      <div className="mt-3 w-full max-w-36"><Meter label={title + ' tier progress'} value={medal.progress_fraction} max={1} tone={medal.tier === 'obsidian' ? 'gold' : 'accent'} height={5} /></div>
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
  const sections = [
    { id: 'quests', label: 'Quests & Path', count: `${summary.daily_quests.filter((q) => q.completed).length}/${summary.daily_quests.length}` },
    { id: 'wardrobe', label: 'Wardrobe', count: `${summary.unlocks.unlocked_count}/${summary.unlocks.total_count}` },
    { id: 'monthly', label: 'Monthly Challenges', count: challenges.length },
    { id: 'trophies', label: 'Trophy Cabinet', count: `${unlocked}/${medals.length}` },
  ] as const;
  const requested = useSearchParams().get('section');
  const section = sections.find(({ id }) => id === requested)?.id ?? 'quests';
  const groupId = useId();
  function selectSection(id: string) {
    const url = new URL(window.location.href);
    url.searchParams.set('section', id);
    window.history.replaceState(null, '', url);
  }
  return (
    <div className="@container/awards min-w-0 space-y-3">
      <div role="tablist" aria-label="Award sections" className="flex flex-wrap gap-1.5">
        {sections.map(({ id, label, count }, index) => <button key={id} id={`${groupId}-${id}`} type="button" role="tab"
          aria-selected={section === id} aria-controls={`${groupId}-panel`} tabIndex={section === id ? 0 : -1}
          className="pill tactile gap-2" data-tone="accent" data-on={section === id} onClick={() => selectSection(id)}
          onKeyDown={(event) => {
            const target = { ArrowLeft: (index + 3) % 4, ArrowRight: (index + 1) % 4, Home: 0, End: 3 }[event.key];
            if (target === undefined) return;
            event.preventDefault();
            const next = sections[target]!.id;
            document.getElementById(`${groupId}-${next}`)?.focus();
            selectSection(next);
          }}>
          {label}<span className="num rounded bg-sunken px-1.5 text-xs text-ink-2">{count}</span>
        </button>)}
      </div>
      <div role="tabpanel" id={`${groupId}-panel`} aria-labelledby={`${groupId}-${section}`} tabIndex={0}>
      {section === 'quests' && <><DailyQuests summary={summary} /><EvolutionRoadmap mascot={mascot} level={level.level} /></>}
      {section === 'wardrobe' && <CompanionStudio level={level} stage={mascot.stage} unlocks={summary.unlocks} />}
      {section === 'monthly' && <section className="band" aria-label="Repeatable monthly challenges">
        <SectionHead title="Monthly Challenges" aside={<span className="num flex items-center gap-1.5 text-xs text-ink-2"><CalendarDays size={14} aria-hidden /><time dateTime={month}>{MONTH_LABEL.format(parseLocalDate(month))}</time></span>}
          sub="Earn each medal again when a new month begins." />
        <div className="grid grid-cols-2 gap-2.5 @min-[56rem]/awards:grid-cols-4">
          {challenges.map((challenge) => <MonthlyChallenge key={challenge.id} challenge={challenge} />)}
        </div>
      </section>}
      {section === 'trophies' && <section className="band" aria-label="Trophy Cabinet">
        <SectionHead title="Trophy Cabinet" aside={<span className="num flex items-center gap-1.5 text-xs text-ink-2"><Award size={15} aria-hidden />{unlocked}/{medals.length} unlocked</span>} />
        <div role="group" aria-label="Filter medals by category" className="no-scrollbar mb-4 flex gap-1.5 overflow-x-auto pb-1 sm:flex-wrap">
          {CATEGORIES.map((option) => <button key={option} type="button" aria-pressed={category === option}
            className="pill tactile shrink-0 capitalize" data-tone="accent" data-on={category === option}
            onClick={() => setCategory(option)}>{option[0]!.toUpperCase() + option.slice(1)} ({option === 'all' ? medals.length : medals.filter((medal) => medal.category === option).length})</button>)}
        </div>
        {visible.length ? (
          <div className={cx('grid grid-cols-2 gap-3 @min-[30rem]/awards:grid-cols-3 @min-[60rem]/awards:grid-cols-6',
            category === 'all' && '@min-[45rem]/awards:grid-cols-4')}>
            {visible.map((medal) => <MedalTile key={medal.id} medal={medal} onSelect={() => setSelectedId(medal.id)} />)}
          </div>
        ) : <EmptyState title="No medals in this category" />}
      </section>}
      </div>
      <Sheet open={section === 'trophies' && Boolean(selected)} onClose={() => setSelectedId(null)} title={selected ? medalTitle(selected.id) : 'Medal'} eyebrow="Trophy Cabinet" side="center" width={430}>
        {selected && <MedalDetails medal={selected} />}
      </Sheet>
    </div>
  );
}

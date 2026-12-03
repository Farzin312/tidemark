import { describe, expect, it } from 'vitest';
import {
  calendarDate, computeGamificationSummary, computeLevelFromXp, computeMascotState, computeMascotUnlocks, computeMedals,
  computeMonthlyChallenges, computeTideRings, computeXpBreakdown, dayNumber,
  MASCOT_STAGES, MASCOT_UNLOCKS, MEDAL_IDS, MONTHLY_CHALLENGE_IDS,
  type GamificationDaySummary, type GamificationGoalMilestone, type GamificationInput, type MedalTier,
} from '../../index';

const targets = { energy_kcal: 2000, protein_g: 100, carbs_g: 250, fat_g: 70, move_sessions: 1, hydration_ml: 2000 };

function datesFrom(first: string, length: number) {
  const start = dayNumber(first);
  return Array.from({ length }, (_, i) => calendarDate(start + i));
}

function perfectRow(date: string): GamificationDaySummary {
  return {
    date, meals_logged: 3, energy_kcal: 1800, protein_g: 90, carbs_g: 250, fat_g: 70,
    hydration_ml: 2000, completed_workouts: 1, weigh_ins: 1,
  };
}

describe('Tide gamification summary', () => {
  const today = '2026-08-10';

  it('starts at Level 1 with honest missing targets and locked achievements', () => {
    const summary = computeGamificationSummary({ today });
    expect(summary.level).toEqual({ level: 1, xp: 0, xp_in_level: 0, xp_for_next_level: 100, rank_title: 'Tide Rookie' });
    expect(Object.values(summary.xp_breakdown)).toEqual(Array(10).fill(0));
    expect(summary.mascot).toMatchObject({
      stage: 'rookie', mood: 'idle', training_stance: 'balanced', strength_score: 0, vitality_score: 0,
      goal_momentum: 0, next_stage: 'steady', levels_to_next_stage: 2,
    });
    expect(summary.rings).toMatchObject({ rings_closed: 0, perfect_day: false, perfect_weeks_count: 0 });
    expect(summary.rings.fuel).toEqual({ value: null, target: null, progress: null, closed: false });
    expect(summary.rings.protein).toEqual(summary.rings.fuel);
    expect(summary.rings.hydrate).toEqual(summary.rings.fuel);
    expect(summary.rings.move).toEqual({ value: 0, target: null, progress: null, closed: false });
    expect(summary.medals.every(({ tier }) => tier === 'locked')).toBe(true);
    expect(summary.medals.find(({ id }) => id === 'tide_ascendant')).toMatchObject({ value: 1, next_threshold: 3 });
    expect(summary.monthly_challenges.every(({ tier, times_earned }) => tier === 'locked' && times_earned === 0)).toBe(true);
    expect(summary.daily_quests).toHaveLength(5);
    expect(summary.daily_quests.every(({ completed }) => !completed)).toBe(true);
    expect(summary.unlocks).toMatchObject({ unlocked_count: 7, total_count: 23, next_unlock: { required_level: 3 }, earned_titles: ['Tide Rookie'] });
    expect(summary.unlocks.unlocked_ids).toContain('costume_training');
  });

  it('unlocks a costume at its medal threshold or its required level and awards an earned title', () => {
    const medals = computeMedals({ today });
    const firstIron = medals.find(({ id }) => id === 'first_iron')!;
    expect(computeMascotUnlocks(1, [{ ...firstIron, tier: 'bronze' }]).unlocked_ids).not.toContain('costume_iron_knight');
    const fastTrack = computeMascotUnlocks(1, [{ ...firstIron, tier: 'silver' }]);
    expect(fastTrack.unlocked_ids).toContain('costume_iron_knight');
    expect(fastTrack.earned_titles).toContain('Iron Starter');
    expect(computeMascotUnlocks(10).unlocked_ids).toContain('costume_iron_knight');
  });
  it('awards each activity and unlocked medal tier once when lifetime totals overlap daily rows', () => {
    const input: GamificationInput = {
      today, days: [{ date: today, meals_logged: 2, completed_workouts: 1, cardio_sessions: 1, prs: 1, weigh_ins: 2 }],
      hydration: { target_ml: 2000, today_total_ml: 2000 },
      total_meals_logged: 2, total_completed_workouts: 1, total_cardio_sessions: 1, total_prs: 1,
      body: { weigh_in_days: 1 }, total_hydration_target_days: 1,
    };
    const summary = computeGamificationSummary(input);
    expect(summary.xp_breakdown).toEqual({
      meals_logged: 20, completed_workouts: 80, prs: 50, cardio_sessions: 40,
      weigh_ins: 10, streak_days: 15, hydration_target_days: 15, medal_tiers: 950,
      monthly_challenges: 0, daily_quests: 175,
    });
    expect(summary.level.xp).toBe(1355);
    expect(summary.level.xp).toBe(Object.values(summary.xp_breakdown).reduce((sum, xp) => sum + xp, 0));
    expect(summary.xp_breakdown).toEqual(computeXpBreakdown(input));
    expect(summary.mascot).toEqual(computeMascotState(input, summary.level));
    expect(summary.rings).toEqual(computeTideRings(input));
    expect(summary.monthly_challenges).toEqual(computeMonthlyChallenges(input));
    expect(summary.medals).toEqual(computeMedals(input));
  });

  it('is independent of input order and excludes entries after today', () => {
    const past = Object.freeze({ date: '2026-08-09', meals_logged: 1, completed_workouts: 1 });
    const current = Object.freeze({ date: today, meals_logged: 1 });
    const future = Object.freeze({ date: '2026-08-11', completed_workouts: 5000, prs: 1000 });
    const input = Object.freeze({ today, days: Object.freeze([future, current, past]) });
    expect(computeGamificationSummary(input)).toEqual(computeGamificationSummary({ today, days: [past, current] }));
  });

  it('keeps an unlogged day in grace until tomorrow and preserves earned streak XP after expiration', () => {
    const days = datesFrom('2026-08-06', 4).map((date) => ({ date, meals_logged: 1 }));
    const inGrace = computeGamificationSummary({ today, days });
    expect(inGrace.streak).toEqual({ current_days: 4, longest_days: 4, at_risk: true, last_active_date: '2026-08-09' });
    expect(inGrace.mascot).toMatchObject({ mood: 'encouraging', training_stance: 'consistency' });

    const resumed = computeGamificationSummary({ today, days: [...days, { date: today, meals_logged: 1 }] });
    expect(resumed.streak).toMatchObject({ current_days: 5, longest_days: 5, at_risk: false });

    const expired = computeGamificationSummary({ today: '2026-08-11', days });
    expect(expired.streak).toEqual({ current_days: 0, longest_days: 4, at_risk: false, last_active_date: '2026-08-09' });
    expect(expired.level).toEqual(inGrace.level);
    expect(expired.xp_breakdown.streak_days).toBe(60);
  });

  it('keeps historically multiplied quest and combo XP after midnight and streak expiration', () => {
    const days = datesFrom('2026-08-08', 3).map(perfectRow);
    const input = { today, days, goals: { targets } };
    const completed = computeGamificationSummary(input);
    expect(completed.daily_quests.every(({ completed }) => completed)).toBe(true);
    expect(completed.daily_quests.find(({ id }) => id === 'quest_protein')).toMatchObject({ progress: 90, target: 90, unit: 'g' });
    expect(completed).toMatchObject({ daily_combo_completed: true, streak_multiplier: 1.1, xp_breakdown: { daily_quests: 651 } });
    for (const date of ['2026-08-11', '2026-08-12']) {
      const reset = computeGamificationSummary({ ...input, today: date });
      expect(reset.daily_quests.every(({ completed }) => !completed)).toBe(true);
      expect(reset.daily_combo_completed).toBe(false);
      expect(reset.level).toEqual(completed.level);
      expect(reset.xp_breakdown).toEqual(completed.xp_breakdown);
      expect(reset.streak_multiplier).toBe(date === '2026-08-11' ? 1.1 : 1);
    }
  });

  it.each([[2, 1], [3, 1.1], [6, 1.1], [7, 1.25], [20, 1.25], [21, 1.5], [59, 1.5], [60, 2]])(
    'reports the multiplier for a %s-day streak',
    (current_days, multiplier) => {
      const summary = computeGamificationSummary({ today, streak: { current_days, last_active_date: today } });
      expect(summary.streak_multiplier).toBe(multiplier);
    },
  );

  it('awards Tide Ascendant only once the level is independently reachable', () => {
    const before = computeGamificationSummary({ today, total_meals_logged: 19 });
    expect(before.level).toMatchObject({ xp: 290, level: 2 });
    expect(before.medals.find(({ id }) => id === 'tide_ascendant')).toMatchObject({ tier: 'locked', value: 2 });
    const after = computeGamificationSummary({ today, total_meals_logged: 20 });
    expect(after.level).toMatchObject({ xp: 350, level: 3 });
    expect(after.medals.find(({ id }) => id === 'tide_ascendant')).toMatchObject({ tier: 'bronze', value: 3, next_threshold: 8 });
    expect(after.unlocks).toMatchObject({ unlocked_count: 12, next_unlock: { required_level: 6 } });
    expect(new Set(MASCOT_UNLOCKS.map(({ id }) => id)).size).toBe(MASCOT_UNLOCKS.length);
  });

  it('extends a reported streak from before the provided activity history', () => {
    const summary = computeGamificationSummary({
      today, days: [{ date: today, active: true }],
      streak: { current_days: 12, last_active_date: '2026-08-09', longest_days: 20 },
    });
    expect(summary.streak).toEqual({ current_days: 13, longest_days: 20, at_risk: false, last_active_date: today });
  });
});

describe('Tide rings', () => {
  const today = '2026-08-10';

  it('distinguishes unknown nutrition, explicit zero, and a missing target', () => {
    const rings = computeTideRings({
      today, goals: { targets },
      days: [{ date: today, meals_logged: 1, energy_kcal: null, protein_g: 0, targets: { energy_kcal: null } }],
    });
    expect(rings.fuel).toEqual({ value: null, target: null, progress: null, closed: false });
    expect(rings.protein).toEqual({ value: 0, target: 100, progress: 0, closed: false });
    const unknown = computeTideRings({ today, goals: { targets }, days: [{ date: today, energy_kcal: NaN, protein_g: null }] });
    expect(unknown.fuel).toEqual({ value: null, target: 2000, progress: null, closed: false });
    expect(unknown.protein).toEqual({ value: null, target: 100, progress: null, closed: false });

    const noProteinTarget = computeTideRings({ today, goals: { targets: { ...targets, protein_g: null } }, days: [perfectRow(today)] });
    expect(noProteinTarget.protein).toEqual({ value: 90, target: null, progress: null, closed: false });
  });

  it('closes nutrition rings at 90% and move and hydration rings at their full targets', () => {
    const row = perfectRow(today);
    const input = { today, days: [row], goals: { targets } };
    expect(computeTideRings(input)).toMatchObject({
      fuel: { closed: true, progress: 0.9 }, protein: { closed: true, progress: 0.9 },
      move: { closed: true, progress: 1 }, hydrate: { closed: true, progress: 1 }, rings_closed: 4, perfect_day: true,
    });
    const below = computeTideRings({
      ...input, days: [{ ...row, energy_kcal: 1799, protein_g: 89.999, completed_workouts: 0, cardio_sessions: 1 }],
      hydration: { target_ml: 2000, today_total_ml: 1999 },
    });
    expect(below).toMatchObject({ rings_closed: 1, perfect_day: false, move: { closed: true } });
  });

  it('counts a partially configured perfect day with meals and hydration, and requires at least one configured ring', () => {
    const goals = { targets: { energy_kcal: null, protein_g: null, move_sessions: 1 } };
    const row = perfectRow(today);
    expect(computeTideRings({ today, goals, days: [row] })).toMatchObject({ rings_closed: 1, perfect_day: true });
    expect(computeTideRings({ today, days: [row] })).toMatchObject({ rings_closed: 0, perfect_day: false });
    expect(computeTideRings({ today, goals, days: [{ ...row, meals_logged: 0 }] }).perfect_day).toBe(false);
    expect(computeTideRings({ today, goals, days: [row], hydration: { target_ml: null, today_total_ml: null } }).perfect_day).toBe(false);
  });

  it('counts seven distinct perfect dates per Monday–Sunday week across month boundaries', () => {
    const days = datesFrom('2026-07-27', 14).map(perfectRow);
    const input = { today: '2026-08-09', days, goals: { targets } };
    expect(computeTideRings(input).perfect_weeks_count).toBe(2);
    expect(computeMonthlyChallenges(input).find(({ id }) => id === 'monthly_perfect_weeks')).toMatchObject({
      tier: 'bronze', month: '2026-08', value: 2, months_earned: ['2026-08'],
    });
    expect(computeTideRings({ ...input, days: days.filter(({ date }) => date !== '2026-08-03') }).perfect_weeks_count).toBe(1);
  });
});

describe('Tide monthly challenges', () => {
  it('tracks repeat earnings across months and reports the current month separately', () => {
    const days = datesFrom('2026-07-01', 62).map((date, i) => ({
      ...perfectRow(date), prs: Number(i % 3 === 0), cardio_sessions: 1, volume_kg: 1500,
    }));
    const input = { today: '2026-08-31', days, goals: { targets } };
    const august = computeMonthlyChallenges(input);
    expect(august.map(({ id }) => id)).toEqual(MONTHLY_CHALLENGE_IDS);
    for (const challenge of august) {
      expect(challenge).toMatchObject({ tier: 'platinum', times_earned: 2, next_tier_threshold: null, progress_fraction: 1 });
    }
    expect(computeXpBreakdown(input).monthly_challenges).toBe(8 * 2 * 75);
    const september = computeMonthlyChallenges({ today: '2026-09-01', days, goals: { targets } });
    for (const challenge of september) {
      expect(challenge).toMatchObject({
        month: '2026-09', tier: 'locked', progress_fraction: 0, times_earned: 2, months_earned: ['2026-07', '2026-08'],
      });
    }
  });

  it('earns Monthly Iron through four weekly targets or twelve strength workouts', () => {
    const weeklyDays = ['01', '02', '06', '07', '13', '14', '20', '21']
      .map((day) => ({ date: `2026-07-${day}`, completed_workouts: 1, weekly_training_target: 2 }));
    const weekly = computeMonthlyChallenges({ today: '2026-07-22', days: weeklyDays });
    expect(weekly.find(({ id }) => id === 'monthly_iron')).toMatchObject({
      tier: 'bronze', unit: 'workouts', next_tier_threshold: 16, value: 8, progress_fraction: 1, times_earned: 1,
    });
    const short = computeMonthlyChallenges({ today: '2026-07-14', days: weeklyDays });
    expect(short.find(({ id }) => id === 'monthly_iron')).toMatchObject({
      tier: 'locked', unit: 'training_target_weeks', next_tier_threshold: 4, value: 3, progress_fraction: 0.75,
    });
    const workouts = computeMonthlyChallenges({ today: '2026-07-31', days: [{ date: '2026-07-10', completed_workouts: 12 }] });
    expect(workouts.find(({ id }) => id === 'monthly_iron')).toMatchObject({ tier: 'bronze', unit: 'workouts', threshold: 12, value: 12 });
  });

  it('shows progress short of the protein threshold and applies each date’s target snapshot', () => {
    const days = datesFrom('2026-08-01', 20).map((date, index) => ({
      date, protein_g: index === 17 ? 89 : 90, targets: { protein_g: index === 18 ? null : 100 },
    }));
    const input = { today: '2026-08-19', days, goals: { targets: { protein_g: 150 } } };
    expect(computeMonthlyChallenges(input).find(({ id }) => id === 'monthly_protein')).toMatchObject({
      tier: 'locked', value: 17, progress_fraction: 17 / 18, threshold: 18, times_earned: 0,
    });
    expect(computeMonthlyChallenges({ ...input, today: '2026-08-20' }).find(({ id }) => id === 'monthly_protein')).toMatchObject({
      tier: 'bronze', value: 18, times_earned: 1, months_earned: ['2026-08'],
    });
  });
});

describe('Tide medals', () => {
  it('advances all 24 medals through their four unlock tiers', () => {
    const dates = datesFrom('2025-01-01', 400);
    const days = dates.map((date, i): GamificationDaySummary => ({
      ...perfectRow(date),
      meals_logged: i >= 1 ? 3 : 0,
      hydration_ml: i >= 2 ? 2000 : null,
      cardio_sessions: i >= 3 ? 1 : 0,
      prs: 1,
      volume_kg: ({ 0: 5000, 45: 10000, 95: 20000, 180: 40000 } as Record<number, number>)[i] ?? 1000,
    }));
    const observed: Set<MedalTier>[] = MEDAL_IDS.map(() => new Set(['locked']));
    let medals = computeMedals({ today: '2024-12-31' });
    for (const [i, today] of dates.entries()) {
      const milestones = Array.from({ length: Math.min(12, Math.floor((i + 1) / 8)) }, (_, index): GamificationGoalMilestone => ({
        id: `goal-${index}`, status: 'achieved',
      }));
      medals = computeMedals({ today, days, goals: { targets, weekly_training_target: 2 }, milestones });
      medals.forEach((medal, j) => observed[j]!.add(medal.tier));
    }
    expect(medals.map(({ id }) => id)).toEqual(MEDAL_IDS);
    expect([...new Set(medals.map(({ category }) => category))]).toEqual(['strength', 'nutrition', 'consistency', 'mastery']);
    for (const category of ['strength', 'nutrition', 'consistency', 'mastery']) {
      expect(medals.filter((medal) => medal.category === category)).toHaveLength(6);
    }
    for (const [i, medal] of medals.entries()) {
      expect([...observed[i]!], medal.id).toEqual(['locked', 'bronze', 'silver', 'gold', 'obsidian']);
      expect(medal).toMatchObject({ next_threshold: null, progress_fraction: 1 });
      expect(medal.hint.length, medal.id).toBeGreaterThan(0);
    }
    expect(medals.find(({ id }) => id === 'heavy_volume_day')).toMatchObject({ value: 40000, repeat_count: 4, repeatable: true });
    expect(medals.find(({ id }) => id === 'first_iron')).toMatchObject({ value: 400, repeat_count: 0, repeatable: false });
    expect(medals.find(({ id }) => id === 'goal_crusher')).toMatchObject({ value: 12, repeat_count: 12, repeatable: true });
  });

  it('reports the next threshold and counts a milestone ID only once', () => {
    const medals = computeMedals({
      today: '2026-08-25', total_completed_workouts: 9,
      milestones: [{ id: 'first', status: 'active', progress_fraction: 0.5 }, { id: 'first', status: 'achieved' }],
    });
    expect(medals.find(({ id }) => id === 'first_iron')).toMatchObject({
      tier: 'bronze', value: 9, next_threshold: 10, progress_fraction: 0.9,
    });
    expect(medals.find(({ id }) => id === 'course_set')?.value).toBe(1);
    expect(medals.find(({ id }) => id === 'goal_crusher')?.value).toBe(1);
  });
});

describe('Tide mascot evolution', () => {
  const today = '2026-08-10';

  it('progresses through all six stages at the exact level boundaries and continues beyond Level 99', () => {
    const xpFor = (level: number) => 50 * level * (level - 1);
    for (const [index, { min_level, stage, rank_title }] of MASCOT_STAGES.entries()) {
      const next = MASCOT_STAGES[index + 1];
      const xp = xpFor(min_level);
      const level = computeLevelFromXp(xp);
      expect(level).toEqual({ level: min_level, xp, xp_in_level: 0, xp_for_next_level: min_level * 100, rank_title });
      expect(computeMascotState({ today }, level)).toMatchObject({
        stage, next_stage: next?.stage ?? null, levels_to_next_stage: next ? next.min_level - min_level : null,
      });
      if (index > 0) {
        const previous = computeLevelFromXp(xp - 1);
        expect(previous.level).toBe(min_level - 1);
        expect(previous.xp_in_level).toBe(previous.xp_for_next_level - 1);
        expect(computeMascotState({ today }, previous).stage).toBe(MASCOT_STAGES[index - 1]!.stage);
      }
    }
    expect(computeLevelFromXp(xpFor(100))).toMatchObject({ level: 100, xp_in_level: 0, rank_title: 'Apex Tide' });
    expect(computeLevelFromXp(NaN)).toMatchObject({ level: 1, xp: 0 });
    expect(computeLevelFromXp(-20)).toMatchObject({ level: 1, xp: 0 });
    const highest = computeLevelFromXp(Number.MAX_SAFE_INTEGER);
    expect(highest.xp_in_level).toBeGreaterThanOrEqual(0);
    expect(highest.xp_in_level).toBeLessThan(highest.xp_for_next_level);
  });

  it('reaches bounded scores and Apex with a long record of strength and nutrition activity', () => {
    const days = datesFrom('2026-05-01', 102).map((date) => ({ ...perfectRow(date), prs: 1, cardio_sessions: 1 }));
    const summary = computeGamificationSummary({
      today, days, goals: { targets }, total_completed_workouts: 3000, total_volume_kg: 250000,
      milestones: [{ id: 'done', status: 'achieved' }, { id: 'next', status: 'active', progress_fraction: 0.5 }],
    });
    expect(summary.mascot).toMatchObject({
      stage: 'apex', strength_score: 100, vitality_score: 100, goal_momentum: 75, next_stage: null, levels_to_next_stage: null,
    });
  });

  it.each(['surplus', 'recomp', 'cut', null] as const)('celebrates strength with rising weight for goal %s while preserving scores', (body_goal) => {
    const input: GamificationInput = {
      today, goals: { body_goal, targets }, body: { weigh_in_days: 17, weekly_weight_change_kg: -0.3 },
      days: [{ ...perfectRow(today), completed_workouts: 0, completed_strength_sets: 3 }],
      total_completed_workouts: 50, total_volume_kg: 50000, total_prs: 12,
    };
    const before = computeGamificationSummary(input);
    const after = computeGamificationSummary({ ...input, body: { ...input.body, weekly_weight_change_kg: 0.4 } });
    expect(after.level).toEqual(before.level);
    expect(after.mascot).toMatchObject({
      stage: before.mascot.stage, strength_score: before.mascot.strength_score, vitality_score: before.mascot.vitality_score,
      mood: 'strong_bulk', training_stance: 'lean_mass',
    });
    expect(after.mascot.caption).toMatch(/muscles.*grow/i);
    expect(after.mascot.caption).not.toMatch(/\b(fat|fatter|lazy|shame|bad|punishment)\b/i);
  });

  it('keeps the entire mascot state steady with a rising trend alone', () => {
    const input: GamificationInput = { today, total_completed_workouts: 40, goals: { body_goal: 'cut' } };
    const baseline = computeGamificationSummary(input);
    const rising = computeGamificationSummary({ ...input, body: { weekly_weight_change_kg: 0.7 } });
    expect(rising.mascot).toEqual(baseline.mascot);
  });

  it('uses lean-mass encouragement for a gain goal paired with strength work or a rising trend', () => {
    const goals = { body_goal: 'gain' } as const;
    const training = computeGamificationSummary({ today, goals, days: [{ date: '2026-08-08', completed_workouts: 1 }] });
    const rising = computeGamificationSummary({ today, goals, body: { weekly_weight_change_kg: 0.3 } });
    expect(training.mascot).toMatchObject({ mood: 'strong_bulk', training_stance: 'lean_mass' });
    expect(rising.mascot).toMatchObject({ mood: 'strong_bulk', training_stance: 'lean_mass' });
  });
});

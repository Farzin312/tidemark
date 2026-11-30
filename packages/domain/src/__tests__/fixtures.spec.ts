import { describe, expect, it } from 'vitest';
import N1 from '../../../../fixtures/domain/N1.json';
import N2 from '../../../../fixtures/domain/N2.json';
import N3 from '../../../../fixtures/domain/N3.json';
import T1 from '../../../../fixtures/domain/T1.json';
import B1 from '../../../../fixtures/domain/B1.json';
import * as d from '../index';

type ProfileValue = string | number;
const profile = (fields: string[], values: ProfileValue[]) =>
  Object.fromEntries(fields.map((key, i) => [key, values[i]!]));
const fixed = (fields: string[], values: Record<string, number | null>) =>
  fields.map((key) => d.roundHalfUp(values[key]!, 4).toFixed(4));
const day = (i: number) => d.calendarDate(d.dayNumber('2026-03-01') + i);
const measures = B1.obs_kg.flatMap((z, i) =>
  z === null ? [] : [{ id: 'w' + i, local_date: day(i), timestamp: day(i) + 'T07:00:00Z', weightKg: z }],
);
const trends = d.calculateBodyTrends(measures, day(13) + 'T23:00:00Z', day(13));
const days = B1.kcal.map((kcal, i) => ({
  date: day(i),
  kcal,
  coverage: B1.diary_coverage[i]!,
  reviewed: true,
}));
const sets = T1.sets.map((s) => ({
  load_mode: s.mode as d.LoadMode,
  inputLoad: s.input_load,
  inputUnit: s.input_unit as 'kg' | 'lb',
  reps: s.reps,
  rir: s.rir,
  bodyweightKg: T1.bw_ref_kg,
}));

describe('pinned worked examples', () => {
  it('N1 recomputes both revisions and their delta from the pinned foods', () => {
    const fields = N1.fields,
      rice = profile(fields, N1.per100.rice_cooked),
      chicken = profile(fields, N1.per100.chicken_skinless_breast_cooked);
    const [creation, revision] = N1.commands;
    const riceG = Number(creation!.items![0]![2]),
      chickenG = Number(creation!.items![1]![2]);
    for (const [grams, oracle] of [
      [riceG, N1.expected.rev1],
      [revision!.grams!, N1.expected.rev2],
    ] as const) {
      const meal = d.computeRecipeProfile({
        ingredients: [
          { grams, per100g: rice },
          { grams: chickenG, per100g: chicken },
        ],
        cookedTotalWeightG: grams + chickenG,
        yieldBasis: 'plated',
      });
      expect(fixed(fields, meal.batch)).toEqual(oracle.sum);
      expect(fixed(fields, meal.per100g)).toEqual(oracle.meal_per100);
    }
    expect(fixed(fields, d.scaleNutrients(rice, revision!.grams! - riceG))).toEqual(N1.expected.delta);
    expect(d.roundForDisplay('energy_kcal', 572.5)).toBe(573);
  });
  it('N2 separates raw inputs, cooked yield and serving weight', () => {
    const recipe = d.computeRecipeProfile({
      ingredients: N2.ingredients.map((i) => ({ grams: i.g, per100g: profile(N2.fields, i.per100) })),
      cookedTotalWeightG: N2.cooked_g,
      yieldBasis: 'measured',
      retention: N2.retention,
    });
    expect([recipe.rawWeightG, recipe.lostWeightG, recipe.lossPct]).toEqual([
      N2.expected.raw_g,
      N2.expected.lost_g,
      N2.expected.loss_pct,
    ]);
    expect(N2.fields.map((code) => recipe.batch[code])).toEqual(N2.expected.batch);
    expect(fixed(N2.fields, recipe.per100g)).toEqual(N2.expected.cooked_per100);
    const published = recipe.publishedProfile(N2.serving_g);
    expect(N2.fields.map((code) => published[code])).toEqual(N2.expected.serving);
    expect(fixed(N2.fields, recipe.serving(N2.serving_g))).toEqual(N2.expected.serving);
  });
  it('N3 preserves zero, measured subtotal, and estimated evidence separately', () => {
    const items = N3.items.map((i) => ({
      value: i.potassium_mg,
      state: i.state as d.NutrientItem['state'],
      kcal: i.kcal,
    }));
    expect(d.aggregateNutrients(items)).toMatchObject({
      knownSum: 420,
      estimatedSum: null,
      knownCount: 2,
      totalCount: 3,
      estimatedCount: 0,
      unknownCount: 1,
      knownKcalShare: 2 / 3,
      itemCoverage: 2 / 3,
      completenessStatus: 'partial',
    });
    expect(
      d.aggregateNutrients([
        ...items.slice(0, 2),
        { value: N3.variant.change.potassium_mg, state: 'estimated', kcal: 200 },
      ]),
    ).toMatchObject({
      knownSum: 420,
      estimatedSum: 110,
      knownCount: 2,
      totalCount: 3,
      estimatedCount: 1,
      unknownCount: 0,
      knownKcalShare: 2 / 3,
      completenessStatus: 'partial',
    });
  });
  it('T1 compares assistance and weighted movement in their original units', () => {
    const metrics = sets.map(d.calculateSet);
    for (const [key, want] of [
      ['canonicalInputKg', T1.expected.canonical_input_kg],
      ['effectiveKg', T1.expected.effective_kg],
      ['volumeKgRep', T1.expected.volume_kg_rep],
      ['epleyKg', T1.expected.epley_kg],
    ] as const)
      expect(metrics.map((m) => m[key])).toEqual(want.map(Number));
    expect(metrics[2]!.display).toBe(T1.expected.bench_display);
    expect(d.sessionVolume(sets)).toMatchObject({
      volumeKgRep: Number(T1.expected.total_volume_kg_rep),
      hardSets: T1.expected.hard_sets,
    });
  });
  it('B1 matches 56 daily filter values, final band, coverage, prior, candidate and expenditure', () => {
    const compare = (actual: number, expected: number) =>
      expect(Math.abs(actual - expected)).toBeLessThanOrEqual(B1.abs_tolerance);
    expect(trends).toHaveLength(B1.expected.daily.length);
    trends.forEach((point, i) =>
      [point.ewmaKg, point.filteredKg, point.velocityKgPerDay, point.bandHalfWidthKg].forEach((v, j) =>
        compare(v, B1.expected.daily[i]![j]!),
      ),
    );
    const end = trends.at(-1)!;
    end.bandKg.forEach((v, j) => compare(v, B1.expected.final_band_kg[j]!));
    compare(end.weeklyRateKg, B1.expected.final_weekly_rate_kg);
    const prior = d.mifflinStJeorPrior({
      weightKg: B1.prior.weight_kg,
      heightCm: B1.prior.height_cm,
      ageYears: B1.prior.age_years,
      equationVariant: 'male',
      activityFactor: B1.prior.activity_factor,
    });
    compare(prior.priorKcal, B1.expected.prior_kcal_day);
    const result = d.adaptiveTdee({
      endDate: day(13),
      firstClosedDate: day(0),
      previousKcal: prior.priorKcal,
      intakeDays: days,
      trends,
    });
    expect(result.held).toBe(false);
    expect(result.excludedDates).toEqual(B1.expected.excluded_intake_days.map(day));
    expect([result.eligibleIntakeDays, result.actualWeighIns]).toEqual([
      B1.expected.eligible_intake_days,
      B1.expected.actual_weigh_ins,
    ]);
    compare(result.weightedKcalSum, B1.expected.weighted_kcal_sum);
    compare(result.weightSum, B1.expected.weight_sum);
    compare(result.intakeKcal!, B1.expected.intake_kcal_day);
    compare(result.candidateKcal!, B1.expected.candidate_kcal_day);
    compare(result.updatedKcal, B1.expected.updated_kcal_day);
    expect(result.mathSteps.join(' ')).toContain('7700');
  });
});

describe('domain boundaries and derived metrics', () => {
  it('Nutrient registry, half-up rounding and NULL survive conversion', () => {
    expect(Object.values(d.NUTRIENT_REGISTRY).filter((n) => n.group === 'core')).toHaveLength(8);
    expect(
      Object.values(d.NUTRIENT_REGISTRY).filter((n) => n.group === 'micronutrient').length,
    ).toBeGreaterThanOrEqual(20);
    expect(d.roundHalfUp(1.005, 2)).toBe(1.01);
    expect(d.roundHalfUp('-1.005', 2)).toBe(-1.01);
    expect(d.roundForDisplay('vit_d', 2.25)).toBe(2.3);
    expect(d.scaleNutrients({ iron: null, protein_g: 0 }, 80)).toEqual({ iron: null, protein_g: 0 });
    expect(() => d.scaleNutrients({ iron: 1e8 }, 100)).toThrow();
    expect(() => d.scaleNutrients({ iron: NaN }, 100)).toThrow();
  });
  it('mass, volume, food portions and sourced yield conversions', () => {
    expect(d.resolvePortion(1, 'oz', [], 'raw')).toBe(28.349523125);
    expect(d.resolvePortion(1, 'cup', [], 'cooked', 1)).toBe(236.5882365);
    expect(() => d.resolvePortion(1, 'ml', [], 'dry')).toThrow();
    expect(
      d.resolvePortion('0.5', 'scoop', [{ unit: 'scoop', gram_weight: 32, preparation_state: 'dry' }], 'dry'),
    ).toBe(16);
    expect(() =>
      d.resolvePortion(200, 'g', [], { preparation_state: 'dry', measured_state: 'cooked' }),
    ).toThrow();
    expect(
      d.resolvePortion(200, 'g', [], {
        preparation_state: 'dry',
        measured_state: 'cooked',
        yieldConversion: { source: 'batch', profileBatchG: 100, measuredBatchG: 300 },
      }),
    ).toBe(200 / 3);
  });
  it('partial recipe sums count once at the diary level', () => {
    const recipe = d.computeRecipeProfile({
      ingredients: [
        { grams: 100, per100g: { iron: 2, energy_kcal: 50 } },
        { grams: 100, per100g: { energy_kcal: 100 } },
      ],
      cookedTotalWeightG: 180,
      yieldBasis: 'weighed',
    });
    const serving = recipe.servingCoverage(90).iron!;
    expect(recipe.serving(90).iron).toBeNull();
    expect(serving).toMatchObject({ knownSum: 1, knownCount: 1, totalCount: 2 });
    expect(
      d.aggregateNutrients([{ state: 'unknown', value: null, partialKnownSum: serving.knownSum, kcal: 75 }]),
    ).toMatchObject({
      knownCount: 0,
      knownSum: 1,
      totalCount: 1,
      unknownCount: 1,
      completenessStatus: 'partial',
    });
    expect(d.aggregateNutrients([])).toMatchObject({
      knownSum: null,
      completenessStatus: 'unavailable',
      itemCoverage: null,
    });
  });
  it('E22 distinguishes missing components, zero denominators and the strict >10% badge', () => {
    const base = { energyKcal: 200, proteinG: 10, carbohydrateG: 20, fatG: 5, alcoholG: 0 };
    expect(d.energyCrossCheck(base)).toMatchObject({
      atwaterKcal: 165,
      energy_discrepancy_pct: 17.5,
      infoBadge: true,
      energyKcal: 200,
    });
    expect(d.energyCrossCheck({ ...base, energyKcal: 150 }).infoBadge).toBe(false);
    expect(d.energyCrossCheck({ ...base, alcoholG: null }).energy_discrepancy_pct).toBeNull();
    expect(d.energyCrossCheck({ ...base, energyKcal: 0 }).zeroDenominatorMismatch).toBe(true);
    expect(
      d.energyCrossCheck({ energyKcal: 0, proteinG: 0, carbohydrateG: 0, fatG: 0, alcoholG: 0 })
        .energy_discrepancy_pct,
    ).toBe(0);
  });
  it('earliest timestamp and ID win per local date, excluding future and invalid values', () => {
    const seed = measures[0]!;
    const candidates = [
      { ...seed, id: 'b' },
      { ...seed, id: 'a' },
      { ...seed, id: 'earlier', timestamp: day(0) + 'T05:55:00-02:00' },
      { ...seed, id: 'future', local_date: day(1), timestamp: day(1) + 'T00:01:00Z' },
      { ...seed, id: 'bad', weightKg: 0 },
    ];
    expect(d.representativeWeighIns(candidates, day(0) + 'T23:00:00Z').map((x) => x.id)).toEqual(['a']);
  });
  it('insufficient recent data holds TDEE and signed goals yield a calendar date', () => {
    const result = d.adaptiveTdee({
      endDate: day(13),
      firstClosedDate: day(0),
      intakeDays: days,
      trends: trends.slice(0, 10),
      previousKcal: 2500,
    });
    expect(result).toMatchObject({ held: true, updatedKcal: 2500 });
    expect(
      d.projectGoalTrajectory({
        currentWeightKg: 80,
        targetWeightKg: 79,
        targetRateKgPerWeek: -0.5,
        tdeeKcal: 2500,
        startDate: day(0),
      }),
    ).toEqual({
      dailySurplusDeficitKcal: -550,
      impliedDailyCalorieTarget: 1950,
      projectedTargetDate: day(14),
      days: 14,
    });
  });
  it('E14 pounds and PR comparability, working sets and unavailable loads', () => {
    expect(d.kilograms(225, 'lb')).toBe(102.05828325);
    expect(d.estimatedOneRepMax(50, 13)).toEqual({
      epleyKg: null,
      brzyckiKg: null,
      confidence: 'low_confidence',
    });
    expect(d.estimatedOneRepMax(50, 1)).toMatchObject({ epleyKg: 50, brzyckiKg: 50 });
    const set = {
      ...sets[0]!,
      userId: 'a',
      variantId: 'pullup',
      equipmentConfig: 'bar',
      implementConvention: 'total',
    };
    expect(d.detectPersonalRecords(set, [{ ...set, userId: 'b' }]).e1rm).toBe('baseline');
    expect(d.detectPersonalRecords(set, [set]).e1rm).toBe('tie');
    expect(d.detectPersonalRecords({ ...set, inputLoad: 20 }, [set]).sameRepLoad).toBe('pr');
    expect(d.sessionVolume([{ ...set, bodyweightKg: null }, set, { ...set, working: false }])).toMatchObject({
      status: 'partial',
      volumeKgRep: 570,
      hardSets: 2,
    });
    expect(
      d.weeklyMuscleGroupSets(
        [
          { ...set, localDate: day(0), muscleGroups: ['back', 'back'] },
          { ...set, localDate: day(7), muscleGroups: ['back'] },
        ],
        day(0),
      ),
    ).toEqual({ back: 1 });
  });
  it('E15 sequence wraps at six and calendar grace follows the anchor', () => {
    const dayIds = ['a', 'b', 'c', 'd', 'e', 'f'];
    expect(d.nextScheduledSession({ policy: 'sequence_preserving', dayIds, lastCompleted: 3 }).dayId).toBe(
      'd',
    );
    expect(d.nextCyclePosition(6, 6)).toBe(1);
    expect(d.nextCyclePosition(null, 6)).toBe(1);
    const cursor: d.CycleCursor = {
      ownerId: 'a',
      cycleId: 'six',
      cycleVersion: 1,
      count: 6,
      lastCompleted: 6,
      processedSessionIds: ['previous'],
    };
    const event: d.CycleCompletion = {
      ownerId: 'a',
      cycleId: 'six',
      cycleVersion: 1,
      status: 'completed',
      position: 1,
      sessionId: 'new',
    };
    for (const ignored of [
      { ...event, sessionId: 'previous' },
      { ...event, status: 'started' as const },
      { ...event, position: 6 },
      { ...event, ownerId: 'b' },
    ])
      expect(d.recordCycleCompletion(cursor, ignored)).toEqual(cursor);
    const advanced = d.recordCycleCompletion(cursor, event);
    expect(advanced.lastCompleted).toBe(1);
    expect(d.recordCycleCompletion(advanced, event)).toEqual(advanced);
    const calendar = { anchorDate: day(0), today: day(3), spanDays: 14, dayOffsets: [0, 2, 4, 7, 9, 11] };
    expect(
      d.nextScheduledSession({ policy: 'calendar_locked', dayIds, lastCompleted: null, calendar }).position,
    ).toBe(3);
    expect(
      d.nextScheduledSession({ policy: 'catch_up_window', dayIds, lastCompleted: null, calendar }).position,
    ).toBe(2);
  });
  it('cardio pace sums matched segments; zone percentages use covered seconds', () => {
    expect(d.distanceMeters(1, 'yd')).toBe(0.9144);
    expect(d.distanceMeters(1, 'mi')).toBe(1609.344);
    expect(
      d.cardioPace([
        { distanceM: 5000, movingSeconds: 1470 },
        { distanceM: null, movingSeconds: 60 },
      ]),
    ).toMatchObject({ secondsPerKm: 294, missingSegments: 1 });
    const hr = d.heartRateSummary(
      [
        { bpm: 100, seconds: 20 },
        { bpm: 180, seconds: 40 },
        { bpm: null, seconds: 30 },
      ],
      200,
    );
    expect(hr).toMatchObject({
      coveredSeconds: 60,
      uncoveredSeconds: 30,
      averageBpm: 9200 / 60,
      maxBpm: 180,
    });
    expect(hr.zones.map((z) => z.seconds)).toEqual([20, 0, 0, 0, 40]);
    expect(hr.zones[4]).toMatchObject({ isEstimate: true, percentage: (100 * 40) / 60 });
  });
});
describe('offline grammar', () => {
  it.each([
    ['Log 180g cooked rice and 150g chicken, then change rice to 250g', 'compound_meal_with_revision'],
    ['oats 80g', 'meal_log'],
    ['log 250g cooked jasmine rice', 'meal_log'],
    ['change rice to 250g', 'quantity_revision'],
    ['w 78.4 kg', 'weight_log'],
    ['weight 172.5 lb', 'weight_log'],
    ['3x8 weighted pullups +10kg rir 2', 'set_log'],
    ['bench 135 lb x 5', 'set_log'],
    ['assisted dip -20kg x 10', 'set_log'],
    ['run 5km 24:30 hr 152', 'cardio_log'],
    ['cycle 45 min 18 km', 'cardio_log'],
    ['repeat breakfast', 'meal_repeat'],
    ['repeat usual oats', 'meal_repeat'],
    ['mark today partial', 'day_completeness'],
    ['mark today complete', 'day_completeness'],
  ])('%s', (input, kind) => expect(d.parseOfflineCommand(input!)).toMatchObject({ kind, confidence: 1 }));
  it('verifies payloads and rejects ambiguous or invalid inputs', () => {
    expect(d.parseOfflineCommand('3x8 weighted pullups +10kg rir 2')?.parsed).toEqual({
      exercise: 'pullups',
      sets: 3,
      reps: 8,
      loadMode: 'weighted_bodyweight',
      load: 10,
      unit: 'kg',
      rir: 2,
    });
    expect(d.parseOfflineCommand('assisted dip -20kg x 10')?.parsed).toMatchObject({
      loadMode: 'assisted_bodyweight',
      load: 20,
    });
    expect(d.parseOfflineCommand('cycle 45 min 18 km')?.parsed).toEqual({
      activity: 'cycle',
      movingSeconds: 2700,
      distance: 18,
      distanceUnit: 'km',
      averageHr: null,
    });
    for (const s of [
      '-50g chicken',
      'change rice to -23g',
      '3x8 pullups 25lb',
      'a glug of oil',
      'w 0 kg',
      'repeat',
      'log chicken and rice',
    ])
      expect(d.parseOfflineCommand(s)).toBeNull();
  });
});

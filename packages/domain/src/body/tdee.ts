import { calendarDate, dayNumber, type DailyTrend } from './trends';

function positive(value: number, name: string) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError('Invalid ' + name);
  return value;
}
export interface PriorInput {
  weightKg: number;
  heightCm: number;
  ageYears: number;
  equationVariant: 'male' | 'female' | 'neutral';
  activityFactor?: number;
}
export function mifflinStJeorPrior({
  weightKg,
  heightCm,
  ageYears,
  equationVariant,
  activityFactor = 1.4,
}: PriorInput) {
  const constant = { male: 5, female: -161, neutral: -78 }[equationVariant];
  const restingKcal =
    10 * positive(weightKg, 'weight') +
    6.25 * positive(heightCm, 'height') -
    5 * positive(ageYears, 'age') +
    constant;
  const priorKcal =
    positive(restingKcal, 'resting requirement') * positive(activityFactor, 'activity factor');
  return {
    restingKcal,
    priorKcal,
    mathSteps: [
      'Resting kcal/day = 10 × ' +
        weightKg +
        ' + 6.25 × ' +
        heightCm +
        ' − 5 × ' +
        ageYears +
        ' + (' +
        constant +
        ') = ' +
        restingKcal,
      'Prior kcal/day = ' + restingKcal + ' × ' + activityFactor + ' = ' + priorKcal,
    ],
  };
}
export interface IntakeDay {
  date: string;
  kcal: number | null;
  coverage: number;
  reviewed: boolean;
}
export interface TdeeWindow {
  endDate: string;
  firstClosedDate: string;
  previousKcal: number;
  intakeDays: readonly IntakeDay[];
  trends: readonly DailyTrend[];
}
// One pure transition per scheduled weekly close. Call with the previous window's output for replay.
export function adaptiveTdee({ endDate, firstClosedDate, previousKcal, intakeDays, trends }: TdeeWindow) {
  positive(previousKcal, 'previous estimate');
  const end = dayNumber(endDate),
    start = end - 13;
  const first = dayNumber(firstClosedDate);
  const days = new Map<string, IntakeDay>();
  for (const day of intakeDays) {
    const index = dayNumber(day.date);
    if (index < Math.max(first, start) || index > end) continue;
    if (days.has(day.date)) throw new RangeError('Duplicate intake day');
    if (
      !Number.isFinite(day.coverage) ||
      day.coverage < 0 ||
      day.coverage > 1 ||
      (day.kcal !== null && (!Number.isFinite(day.kcal) || day.kcal < 0))
    )
      throw new RangeError('Invalid intake or coverage');
    days.set(day.date, day);
  }
  let weightedKcalSum = 0,
    weightSum = 0,
    eligibleIntakeDays = 0;
  const excludedDates: string[] = [];
  for (let i = start; i <= end; i++) {
    const date = calendarDate(i),
      day = days.get(date);
    if (day?.reviewed && day.kcal !== null && day.coverage >= 0.7) {
      weightSum += day.coverage;
      weightedKcalSum += day.coverage * day.kcal;
      eligibleIntakeDays++;
    } else excludedDates.push(date);
  }
  const points = trends.filter((point) => dayNumber(point.date) >= start && dayNumber(point.date) <= end);
  if (new Set(points.map((p) => p.date)).size !== points.length) throw new RangeError('Duplicate trend date');
  const observed = points.filter((p) => p.observationKg !== null);
  const final = points.find((p) => p.date === endDate);
  const reasons: string[] = [];
  if (first > start) reasons.push('Fewer than 14 closed days');
  if (eligibleIntakeDays < 7) reasons.push('Fewer than seven eligible intake days');
  if (observed.length < 3) reasons.push('Fewer than three weigh-ins');
  if (!observed.some((point) => dayNumber(point.date) >= end - 2))
    reasons.push('No weigh-in within the final three days');
  if (!final || !Number.isFinite(final.velocityKgPerDay)) reasons.push('Final trend unavailable');
  const intakeKcal = weightSum ? weightedKcalSum / weightSum : null;
  const candidateKcal =
    reasons.length || intakeKcal === null || !final ? null : intakeKcal - 7700 * final.velocityKgPerDay;
  if (candidateKcal !== null && (!Number.isFinite(candidateKcal) || candidateKcal <= 0))
    reasons.push('Nonpositive or invalid expenditure fit');
  const updatedKcal =
    reasons.length || candidateKcal === null
      ? previousKcal
      : previousKcal + 0.2 * (candidateKcal - previousKcal);
  const mathSteps = [
    'Window ' +
      calendarDate(start) +
      ' through ' +
      endDate +
      ' includes ' +
      eligibleIntakeDays +
      ' eligible intake days and ' +
      observed.length +
      ' weigh-ins.',
    'Excluded dates: ' + (excludedDates.join(', ') || 'none') + '.',
    'Weighted intake = ' +
      weightedKcalSum +
      ' kcal / ' +
      weightSum +
      ' coverage weight = ' +
      (intakeKcal ?? 'unavailable') +
      '.',
  ];
  if (final) mathSteps.push('Filtered weekly rate = ' + final.weeklyRateKg + ' kg/week.');
  if (candidateKcal !== null)
    mathSteps.push(
      'Candidate = ' +
        intakeKcal +
        ' − 7700 × ' +
        final!.velocityKgPerDay +
        ' = ' +
        candidateKcal +
        ' kcal/day.',
    );
  mathSteps.push(
    reasons.length
      ? 'Hold ' + previousKcal + ' kcal/day. ' + reasons.join('. ')
      : 'Update = ' +
          previousKcal +
          ' + 0.20 × (' +
          candidateKcal +
          ' − ' +
          previousKcal +
          ') = ' +
          updatedKcal +
          ' kcal/day.',
  );
  return {
    eligibleIntakeDays,
    excludedDates,
    actualWeighIns: observed.length,
    weightedKcalSum,
    weightSum,
    intakeKcal,
    candidateKcal,
    updatedKcal,
    held: reasons.length > 0,
    reasons,
    mathSteps,
  };
}
export interface GoalTrajectoryInput {
  currentWeightKg: number;
  targetWeightKg: number;
  targetRateKgPerWeek: number;
  tdeeKcal: number;
  startDate: string;
}
export function projectGoalTrajectory({
  currentWeightKg,
  targetWeightKg,
  targetRateKgPerWeek,
  tdeeKcal,
  startDate,
}: GoalTrajectoryInput) {
  const delta = positive(targetWeightKg, 'target weight') - positive(currentWeightKg, 'current weight');
  const start = dayNumber(startDate);
  positive(tdeeKcal, 'expenditure');
  if (
    !Number.isFinite(targetRateKgPerWeek) ||
    (delta !== 0 && Math.sign(delta) !== Math.sign(targetRateKgPerWeek))
  )
    throw new RangeError('Signed target rate must point toward the target weight');
  const dailySurplusDeficitKcal = delta === 0 ? 0 : (7700 * targetRateKgPerWeek) / 7;
  const days = delta === 0 ? 0 : Math.ceil((7 * delta) / targetRateKgPerWeek);
  return {
    dailySurplusDeficitKcal,
    impliedDailyCalorieTarget: tdeeKcal + dailySurplusDeficitKcal,
    projectedTargetDate: calendarDate(start + days),
    days,
  };
}

import { amount, decimal, storageAmount, type DecimalInput, type Rational } from '../decimal';
import { NUTRIENT_REGISTRY, type NutrientCode } from './registry';

export type NutrientProfile = Readonly<Record<string, DecimalInput | null>>;
type NumericProfile = Record<string, number | null>;
const hundred = decimal(100);
export function roundHalfUp(val: DecimalInput, decimals: number) {
  return Number(decimal(val).fixed(decimals));
}
export function roundForDisplay(code: NutrientCode, val: DecimalInput | null) {
  return val === null ? null : roundHalfUp(val, NUTRIENT_REGISTRY[code].displayDecimals);
}

export function scaleNutrients(per100g: NutrientProfile, grams: DecimalInput): NumericProfile {
  const factor = storageAmount(grams).over(hundred);
  return Object.fromEntries(
    Object.entries(per100g).map(([code, value]) => [
      code,
      value === null ? null : storageAmount(value).times(factor).number(),
    ]),
  );
}

export interface FoodPortion {
  unit: string;
  gram_weight: DecimalInput;
  preparation_state: string;
}
export interface PortionState {
  preparation_state: string; // Food profile basis
  measured_state: string;
  yieldConversion?: { profileBatchG: DecimalInput; measuredBatchG: DecimalInput; source: string };
}
const mass: Record<string, string> = { g: '1', kg: '1000', oz: '28.349523125', lb: '453.59237' };
// US customary volume definitions.
const volume: Record<string, string> = {
  ml: '1',
  cup: '236.5882365',
  tbsp: '14.78676478125',
  tsp: '4.92892159375',
};

export function resolvePortion(
  quantity: DecimalInput,
  unit: string,
  portions: readonly FoodPortion[],
  foodState: string | PortionState,
  densityGPerMl?: DecimalInput,
) {
  const state =
    typeof foodState === 'string' ? { preparation_state: foodState, measured_state: foodState } : foodState;
  const key = unit.trim().toLowerCase();
  const matching = portions.filter(
    (p) => p.unit.trim().toLowerCase() === key && p.preparation_state === state.measured_state,
  );
  let factor: Rational;
  if (Object.hasOwn(mass, key)) factor = decimal(mass[key]!);
  else if (matching.length === 1) factor = storageAmount(matching[0]!.gram_weight, true);
  else if (matching.length > 1) throw new RangeError('Ambiguous portion');
  else if (Object.hasOwn(volume, key) && densityGPerMl !== undefined)
    factor = amount(densityGPerMl, true).times(decimal(volume[key]!));
  else throw new RangeError('A matching portion or measured density is required');

  let grams = amount(quantity, true).times(factor);
  if (state.measured_state !== state.preparation_state) {
    const yieldInfo = state.yieldConversion;
    if (!yieldInfo?.source.trim())
      throw new RangeError('Preparation state mismatch requires a sourced yield');
    grams = grams
      .times(storageAmount(yieldInfo.profileBatchG, true))
      .over(storageAmount(yieldInfo.measuredBatchG, true));
  }
  storageAmount(grams.number(), true);
  return grams.number();
}

export interface NutrientItem {
  state: 'known' | 'estimated' | 'unknown';
  value: DecimalInput | null;
  kcal: DecimalInput | null;
  energyEstimated?: boolean;
  // Partial recipes count as one incomplete item. Subtotals are from their ingredient evidence.
  partialKnownSum?: DecimalInput | null;
  partialEstimatedSum?: DecimalInput | null;
}
type ExactItem = Omit<NutrientItem, 'value' | 'kcal' | 'partialKnownSum' | 'partialEstimatedSum'> & {
  value: Rational | null;
  kcal: Rational | null;
  partialKnownSum?: Rational | null;
  partialEstimatedSum?: Rational | null;
};

export function aggregateNutrients(items: readonly NutrientItem[]) {
  return aggregateExact(
    items.map((item) => ({
      ...item,
      value: item.value == null ? null : amount(item.value),
      kcal: item.kcal == null ? null : amount(item.kcal),
      partialKnownSum: item.partialKnownSum == null ? null : amount(item.partialKnownSum),
      partialEstimatedSum: item.partialEstimatedSum == null ? null : amount(item.partialEstimatedSum),
    })),
  );
}

function aggregateExact(items: readonly ExactItem[]) {
  let known = decimal(0),
    estimated = decimal(0),
    energy = decimal(0),
    knownEnergy = decimal(0);
  let knownCount = 0,
    estimatedCount = 0,
    hasKnown = false,
    hasEstimate = false,
    missingEnergy = false;
  for (const item of items) {
    if (item.kcal == null) missingEnergy = true;
    else energy = energy.plus(item.kcal);
    if (item.state === 'known' || item.state === 'estimated') {
      if (item.value == null) throw new RangeError('Known or estimated nutrient requires a value');
      if (item.state === 'known') {
        known = known.plus(item.value);
        hasKnown = true;
        knownCount++;
        if (item.kcal != null) knownEnergy = knownEnergy.plus(item.kcal);
      } else {
        estimated = estimated.plus(item.value);
        hasEstimate = true;
        estimatedCount++;
      }
    } else {
      if (item.value != null) throw new RangeError('Unknown nutrient requires NULL');
      if (item.partialKnownSum != null) {
        known = known.plus(item.partialKnownSum);
        hasKnown = true;
      }
      if (item.partialEstimatedSum != null) {
        estimated = estimated.plus(item.partialEstimatedSum);
        hasEstimate = true;
      }
    }
  }
  const totalCount = items.length;
  const completenessStatus =
    !hasKnown && !hasEstimate ? 'unavailable' : knownCount === totalCount ? 'complete' : 'partial';
  const shareReason = missingEnergy ? 'missing_energy' : energy.numerator === 0n ? 'zero_denominator' : null;
  return {
    knownSum: hasKnown ? known.number() : null,
    estimatedSum: hasEstimate ? estimated.number() : null,
    knownCount,
    estimatedCount,
    totalCount,
    unknownCount: totalCount - knownCount - estimatedCount,
    knownKcalShare: shareReason ? null : knownEnergy.over(energy).number(),
    shareReason,
    estimatedEnergyWeights: items.some((i) => i.energyEstimated),
    itemCoverage: totalCount ? knownCount / totalCount : null,
    completenessStatus,
  } as const;
}

export interface RecipeIngredient {
  grams: DecimalInput;
  per100g: NutrientProfile;
  retention?: Readonly<Record<string, DecimalInput>>;
  estimatedNutrients?: readonly string[];
}
export interface RecipeInput {
  ingredients: readonly RecipeIngredient[];
  cookedTotalWeightG: DecimalInput;
  yieldBasis: string;
  retention?: DecimalInput | Readonly<Record<string, DecimalInput>>;
}
export function computeRecipeProfile({
  ingredients,
  cookedTotalWeightG,
  yieldBasis,
  retention = 1,
}: RecipeInput) {
  if (!ingredients.length || !yieldBasis.trim())
    throw new RangeError('Ingredients and a yield basis are required');
  const cooked = storageAmount(cookedTotalWeightG, true);
  const raw = ingredients.reduce((sum, i) => sum.plus(storageAmount(i.grams, true)), decimal(0));
  const codes = new Set(ingredients.flatMap((i) => Object.keys(i.per100g)));
  const batch: Record<string, Rational | null> = Object.create(null);
  const leaves: Record<string, { value: Rational | null; estimated: boolean }[]> = Object.create(null);
  for (const code of codes) {
    const contributions = ingredients.map((i) => {
      const v = i.per100g[code];
      const factor = amount(
        i.retention?.[code] ?? (typeof retention === 'object' ? (retention[code] ?? 1) : retention),
      );
      if (factor.numerator > factor.denominator) throw new RangeError('Retention must be within [0,1]');
      return {
        value: v == null ? null : storageAmount(v).times(amount(i.grams)).times(factor).over(hundred),
        estimated: i.estimatedNutrients?.includes(code) === true,
      };
    });
    leaves[code] = contributions;
    batch[code] = contributions.some((c) => c.value === null)
      ? null
      : contributions.reduce((s, c) => s.plus(c.value!), decimal(0));
  }
  function profile(weight: Rational): NumericProfile {
    return Object.fromEntries(
      Object.entries(batch).map(([k, v]) => [k, v?.times(weight).over(cooked).number() ?? null]),
    );
  }
  function servingCoverage(grams: DecimalInput) {
    const factor = storageAmount(grams, true).over(cooked);
    return Object.fromEntries(
      Object.entries(leaves).map(([code, values]) => [
        code,
        aggregateExact(
          values.map((leaf, index) => ({
            value: leaf.value?.times(factor) ?? null,
            state: leaf.value === null ? 'unknown' : leaf.estimated ? 'estimated' : 'known',
            kcal: leaves.energy_kcal?.[index]?.value?.times(factor) ?? null,
            energyEstimated: leaves.energy_kcal?.[index]?.estimated,
          })),
        ),
      ]),
    );
  }
  function publishedProfile(grams: DecimalInput, decimals = 4): Record<string, string | null> {
    const fraction = storageAmount(grams, true).over(cooked);
    return Object.fromEntries(
      Object.entries(batch).map(([code, value]) => [code, value?.times(fraction).fixed(decimals) ?? null]),
    );
  }
  const lost = raw.plus(cooked.times(decimal(-1)));
  return {
    yieldBasis,
    rawWeightG: raw.number(),
    cookedTotalWeightG: cooked.number(),
    lostWeightG: lost.number(),
    lossPct: lost.times(hundred).over(raw).number(),
    batch: profile(cooked),
    per100g: profile(hundred),
    serving: (grams: DecimalInput) => profile(storageAmount(grams, true)),
    servingCoverage,
    publishedProfile,
  };
}

export interface EnergyInput {
  energyKcal: DecimalInput | null;
  proteinG: DecimalInput | null;
  carbohydrateG: DecimalInput | null;
  fatG: DecimalInput | null;
  alcoholG: DecimalInput | null;
}
export function energyCrossCheck({ energyKcal, proteinG, carbohydrateG, fatG, alcoholG }: EnergyInput) {
  const label = energyKcal == null ? null : amount(energyKcal);
  const atwater =
    proteinG == null || carbohydrateG == null || fatG == null || alcoholG == null
      ? null
      : amount(proteinG)
          .plus(amount(carbohydrateG))
          .times(decimal(4))
          .plus(amount(fatG).times(decimal(9)))
          .plus(amount(alcoholG).times(decimal(7)));
  const mismatch = label?.numerator === 0n && atwater !== null && atwater.numerator > 0n;
  const delta =
    !label || !atwater || mismatch
      ? null
      : label.numerator === 0n
        ? decimal(0)
        : atwater
            .plus(label.times(decimal(-1)))
            .times(hundred)
            .over(label);
  const pct = delta === null ? null : Math.abs(delta.number());
  return {
    energyKcal: label?.number() ?? null,
    atwaterKcal: atwater?.number() ?? null,
    energy_discrepancy_pct: pct,
    infoBadge:
      delta !== null &&
      (delta.numerator > 10n * delta.denominator || delta.numerator < -10n * delta.denominator),
    zeroDenominatorMismatch: mismatch,
  };
}

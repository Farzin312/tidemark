export const NUTRIENT_REGISTRY_VERSION = 1;
export type NutrientUnit = 'kcal' | 'g' | 'mg' | 'µg';
type Group = 'core' | 'extended' | 'micronutrient';

// Informational US FDA Daily Values (adults and children age 4+, 2,000 kcal).
// null means no established Daily Value. Vitamin A, niacin and folate use RAE, NE and DFE respectively.
const rows = [
  ['energy_kcal', 'kcal', 0, 2000, 'core'],
  ['protein_g', 'g', 1, 50, 'core'],
  ['fat_g', 'g', 1, 78, 'core'],
  ['saturated_fat_g', 'g', 1, 20, 'core'],
  ['carbohydrate_g', 'g', 1, 275, 'core'],
  ['fiber_g', 'g', 1, 28, 'core'],
  ['sugars_g', 'g', 1, null, 'core'],
  ['sodium_mg', 'mg', 0, 2300, 'core'],
  ['trans_fat_g', 'g', 1, null, 'extended'],
  ['added_sugars_g', 'g', 1, 50, 'extended'],
  ['cholesterol_mg', 'mg', 0, 300, 'extended'],
  ['potassium_mg', 'mg', 0, 4700, 'extended'],
  ['alcohol_g', 'g', 1, null, 'extended'],
  ['vit_a', 'µg', 0, 900, 'micronutrient'],
  ['vit_c', 'mg', 1, 90, 'micronutrient'],
  ['vit_d', 'µg', 1, 20, 'micronutrient'],
  ['vit_e', 'mg', 1, 15, 'micronutrient'],
  ['vit_k', 'µg', 0, 120, 'micronutrient'],
  ['thiamin', 'mg', 2, 1.2, 'micronutrient'],
  ['riboflavin', 'mg', 2, 1.3, 'micronutrient'],
  ['niacin', 'mg', 1, 16, 'micronutrient'],
  ['vit_b6', 'mg', 2, 1.7, 'micronutrient'],
  ['folate', 'µg', 0, 400, 'micronutrient'],
  ['vit_b12', 'µg', 1, 2.4, 'micronutrient'],
  ['biotin', 'µg', 1, 30, 'micronutrient'],
  ['pantothenic_acid', 'mg', 1, 5, 'micronutrient'],
  ['choline', 'mg', 0, 550, 'micronutrient'],
  ['calcium', 'mg', 0, 1300, 'micronutrient'],
  ['iron', 'mg', 1, 18, 'micronutrient'],
  ['phosphorus', 'mg', 0, 1250, 'micronutrient'],
  ['magnesium', 'mg', 0, 420, 'micronutrient'],
  ['iodine', 'µg', 0, 150, 'micronutrient'],
  ['zinc', 'mg', 1, 11, 'micronutrient'],
  ['selenium', 'µg', 0, 55, 'micronutrient'],
  ['copper', 'mg', 2, 0.9, 'micronutrient'],
  ['manganese', 'mg', 2, 2.3, 'micronutrient'],
  ['chromium', 'µg', 0, 35, 'micronutrient'],
  ['molybdenum', 'µg', 0, 45, 'micronutrient'],
  ['chloride', 'mg', 0, 2300, 'micronutrient'],
] as const satisfies readonly (readonly [string, NutrientUnit, number, number | null, Group])[];

export type NutrientCode = (typeof rows)[number][0];
export interface NutrientDefinition {
  code: NutrientCode;
  unit: NutrientUnit;
  displayDecimals: number;
  referenceDailyIntake: number | null;
  group: Group;
}
export const NUTRIENT_REGISTRY = Object.freeze(
  Object.fromEntries(
    rows.map(([code, unit, displayDecimals, referenceDailyIntake, group]) => [
      code,
      Object.freeze({ code, unit, displayDecimals, referenceDailyIntake, group }),
    ]),
  ) as Record<NutrientCode, NutrientDefinition>,
);

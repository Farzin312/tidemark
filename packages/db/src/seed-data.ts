/**
 * Static demo catalogue for `seed.ts`.
 *
 * Foods: USDA FoodData Central — SR Legacy (public domain / CC0 1.0). Values are per 100 g, transcribed for the
 * demo dataset; `ndb` is the SR Legacy NDB number used as `external_id` (`ndb:<n>`). They are NOT a substitute
 * for a live FDC ingest — `npm run ingest:usda` (Milestone 2) re-fetches and supersedes these rows by
 * (source_type, external_id, source_version). `null` = explicitly not reported (unknown, never zero).
 *
 * Exercises: authored for Cadence and released under CC0-1.0 (names are generic movement names; no third-party
 * text, media or database content).
 */

export type PrepState = 'raw' | 'cooked' | 'dry' | 'as_packaged' | 'prepared' | 'unspecified';

export interface MicroValue {
  amount: number | null;
  unit: 'mg' | 'ug' | 'g';
  state?: 'not_reported';
}

export interface CoreNutrients {
  energy_kcal: number | null;
  protein_g: number | null;
  fat_g: number | null;
  saturated_fat_g: number | null;
  trans_fat_g: number | null;
  carbohydrate_g: number | null;
  fiber_g: number | null;
  sugars_g: number | null;
  added_sugars_g: number | null;
  sodium_mg: number | null;
  cholesterol_mg: number | null;
  potassium_mg: number | null;
  alcohol_g: number | null;
}

export const CORE_CODES = [
  'energy_kcal', 'protein_g', 'fat_g', 'saturated_fat_g', 'trans_fat_g', 'carbohydrate_g', 'fiber_g', 'sugars_g',
  'added_sugars_g', 'sodium_mg', 'cholesterol_mg', 'potassium_mg', 'alcohol_g',
] as const satisfies readonly (keyof CoreNutrients)[];

export interface PortionSeed {
  label: string;
  unit: string;
  qty: number;
  grams: number;
}

export interface UsdaFoodSeed {
  key: string;
  name: string;
  ndb: string;
  state: PrepState;
  cookingMethod?: string;
  /** [kcal, protein, fat, satFat, carbs, fiber, sugars, sodium mg, cholesterol mg, potassium mg] — null = not reported */
  n: [number, number, number, number | null, number, number | null, number | null, number | null, number | null, number | null];
  micros?: Record<string, MicroValue>;
  portions: PortionSeed[];
  /** Extra provenance caveat recorded in raw_payload (e.g. approximate transcription). */
  caveat?: string;
}

const mg = (amount: number | null): MicroValue => (amount === null ? { amount: null, unit: 'mg', state: 'not_reported' } : { amount, unit: 'mg' });
const ug = (amount: number | null): MicroValue => (amount === null ? { amount: null, unit: 'ug', state: 'not_reported' } : { amount, unit: 'ug' });

export const USDA_FOODS: UsdaFoodSeed[] = [
  { key: 'chicken_breast_roasted', name: 'Chicken, broiler, breast, meat only, roasted', ndb: '05064', state: 'cooked', cookingMethod: 'roasted',
    n: [165, 31.02, 3.57, 1.01, 0, 0, 0, 74, 85, 256], micros: { calcium: mg(15), iron: mg(1.04), magnesium: mg(29), vitamin_b6: mg(0.6) },
    portions: [{ label: '1 cup, chopped', unit: 'cup', qty: 1, grams: 140 }, { label: '1/2 breast', unit: 'piece', qty: 1, grams: 172 }] },
  { key: 'chicken_breast_raw', name: 'Chicken, broiler, breast, meat only, raw', ndb: '05062', state: 'raw',
    n: [120, 22.5, 2.62, 0.56, 0, 0, 0, 45, 73, 334], micros: { calcium: mg(5), iron: mg(0.37), magnesium: mg(28) },
    portions: [{ label: '1/2 breast', unit: 'piece', qty: 1, grams: 220 }] },
  { key: 'ground_turkey_93_raw', name: 'Turkey, ground, 93% lean, 7% fat, raw', ndb: '05305', state: 'raw',
    n: [150, 18.73, 8.34, 2.17, 0, 0, 0, 69, 74, 213], micros: { iron: mg(1.17), zinc: mg(2.47) },
    portions: [{ label: '1 lb package', unit: 'lb', qty: 1, grams: 453.6 }], caveat: 'external id to be re-verified at FDC ingest' },
  { key: 'rice_white_long_cooked', name: 'Rice, white, long-grain, regular, enriched, cooked', ndb: '20045', state: 'cooked', cookingMethod: 'boiled',
    n: [130, 2.69, 0.28, 0.077, 28.17, 0.4, 0.05, 1, 0, 35], micros: { iron: mg(1.2), magnesium: mg(12), folate_dfe: ug(97) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 158 }] },
  { key: 'rice_white_long_raw', name: 'Rice, white, long-grain, regular, raw, enriched', ndb: '20444', state: 'dry',
    n: [365, 7.13, 0.66, 0.18, 79.95, 1.3, 0.12, 5, 0, 115], micros: { iron: mg(4.31), magnesium: mg(25) },
    portions: [{ label: '1/4 cup dry', unit: 'cup', qty: 0.25, grams: 46 }] },
  { key: 'rice_jasmine_cooked', name: 'Rice, white, jasmine, cooked', ndb: '20045J', state: 'cooked', cookingMethod: 'steamed',
    n: [129, 2.7, 0.3, 0.08, 28.0, 0.4, null, 1, 0, 30], micros: {},
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 158 }], caveat: 'approximate values; replace via FDC ingest' },
  { key: 'rice_brown_cooked', name: 'Rice, brown, long-grain, cooked', ndb: '20037', state: 'cooked', cookingMethod: 'boiled',
    n: [111, 2.58, 0.9, 0.18, 22.96, 1.8, 0.35, 5, 0, 43], micros: { magnesium: mg(43), iron: mg(0.42) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 195 }] },
  { key: 'oats_rolled_dry', name: 'Cereals, oats, regular and quick, not fortified, dry', ndb: '08120', state: 'dry',
    n: [379, 13.15, 6.52, 1.11, 67.7, 10.1, 0.99, 6, 0, 362], micros: { iron: mg(4.25), magnesium: mg(138), zinc: mg(3.64) },
    portions: [{ label: '1/2 cup', unit: 'cup', qty: 0.5, grams: 40 }, { label: '1 cup', unit: 'cup', qty: 1, grams: 81 }] },
  { key: 'egg_whole_raw', name: 'Egg, whole, raw, fresh', ndb: '01123', state: 'raw',
    n: [143, 12.56, 9.51, 3.13, 0.72, 0, 0.37, 142, 372, 138], micros: { vitamin_d: ug(2.0), choline: mg(293.8), iron: mg(1.75) },
    portions: [{ label: '1 large', unit: 'egg', qty: 1, grams: 50 }] },
  { key: 'egg_whole_hardboiled', name: 'Egg, whole, cooked, hard-boiled', ndb: '01129', state: 'cooked', cookingMethod: 'boiled',
    n: [155, 12.58, 10.61, 3.27, 1.12, 0, 1.12, 124, 373, 126], micros: { vitamin_d: ug(2.2) },
    portions: [{ label: '1 large', unit: 'egg', qty: 1, grams: 50 }] },
  { key: 'egg_white_raw', name: 'Egg, white, raw, fresh', ndb: '01124', state: 'raw',
    n: [52, 10.9, 0.17, 0, 0.73, 0, 0.71, 166, 0, 163], micros: {},
    portions: [{ label: '1 large white', unit: 'egg', qty: 1, grams: 33 }, { label: '1 cup', unit: 'cup', qty: 1, grams: 243 }] },
  { key: 'milk_2pct', name: 'Milk, reduced fat, fluid, 2% milkfat, with added vitamin A and vitamin D', ndb: '01079', state: 'as_packaged',
    n: [50, 3.3, 1.98, 1.26, 4.8, 0, 5.06, 47, 8, 140], micros: { calcium: mg(120), vitamin_d: ug(1.2) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 244 }] },
  { key: 'greek_yogurt_nonfat', name: 'Yogurt, Greek, plain, nonfat', ndb: '01256', state: 'as_packaged',
    n: [59, 10.19, 0.39, 0.117, 3.6, 0, 3.24, 36, 5, 141], micros: { calcium: mg(110) },
    portions: [{ label: '1 container (170 g)', unit: 'container', qty: 1, grams: 170 }, { label: '1 cup', unit: 'cup', qty: 1, grams: 227 }] },
  { key: 'cottage_cheese_2pct', name: 'Cheese, cottage, lowfat, 2% milkfat', ndb: '01016', state: 'as_packaged',
    n: [84, 11.04, 2.27, 1.235, 4.31, 0, 4.0, 308, 12, 104], micros: { calcium: mg(111) },
    portions: [{ label: '1/2 cup', unit: 'cup', qty: 0.5, grams: 113 }], caveat: 'external id to be re-verified at FDC ingest' },
  { key: 'cheddar', name: 'Cheese, cheddar', ndb: '01009', state: 'as_packaged',
    n: [403, 24.9, 33.14, 21.09, 1.28, 0, 0.52, 621, 105, 98], micros: { calcium: mg(721) },
    portions: [{ label: '1 slice', unit: 'slice', qty: 1, grams: 28 }, { label: '1 oz', unit: 'oz', qty: 1, grams: 28.35 }] },
  { key: 'banana', name: 'Bananas, raw', ndb: '09040', state: 'raw',
    n: [89, 1.09, 0.33, 0.112, 22.84, 2.6, 12.23, 1, 0, 358], micros: { vitamin_c: mg(8.7), magnesium: mg(27) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 118 }] },
  { key: 'apple', name: 'Apples, raw, with skin', ndb: '09003', state: 'raw',
    n: [52, 0.26, 0.17, 0.028, 13.81, 2.4, 10.39, 1, 0, 107], micros: { vitamin_c: mg(4.6) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 182 }] },
  { key: 'blueberries', name: 'Blueberries, raw', ndb: '09050', state: 'raw',
    n: [57, 0.74, 0.33, 0.028, 14.49, 2.4, 9.96, 1, 0, 77], micros: { vitamin_c: mg(9.7), vitamin_k: ug(19.3) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 148 }] },
  { key: 'strawberries', name: 'Strawberries, raw', ndb: '09316', state: 'raw',
    n: [32, 0.67, 0.3, 0.015, 7.68, 2.0, 4.89, 1, 0, 153], micros: { vitamin_c: mg(58.8) },
    portions: [{ label: '1 cup, halves', unit: 'cup', qty: 1, grams: 152 }] },
  { key: 'orange', name: 'Oranges, raw, all commercial varieties', ndb: '09200', state: 'raw',
    n: [47, 0.94, 0.12, 0.015, 11.75, 2.4, 9.35, 0, 0, 181], micros: { vitamin_c: mg(53.2) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 131 }] },
  { key: 'broccoli_raw', name: 'Broccoli, raw', ndb: '11090', state: 'raw',
    n: [34, 2.82, 0.37, 0.039, 6.64, 2.6, 1.7, 33, 0, 316], micros: { vitamin_c: mg(89.2), vitamin_k: ug(101.6) },
    portions: [{ label: '1 cup, chopped', unit: 'cup', qty: 1, grams: 91 }] },
  { key: 'broccoli_cooked', name: 'Broccoli, cooked, boiled, drained, without salt', ndb: '11091', state: 'cooked', cookingMethod: 'boiled',
    n: [35, 2.38, 0.41, 0.079, 7.18, 3.3, 1.39, 41, 0, 293], micros: { vitamin_c: mg(64.9) },
    portions: [{ label: '1 cup, chopped', unit: 'cup', qty: 1, grams: 156 }] },
  { key: 'spinach_raw', name: 'Spinach, raw', ndb: '11457', state: 'raw',
    n: [23, 2.86, 0.39, 0.063, 3.63, 2.2, 0.42, 79, 0, 558], micros: { iron: mg(2.71), vitamin_c: mg(28.1), vitamin_k: ug(482.9) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 30 }] },
  { key: 'sweet_potato_baked', name: 'Sweet potato, cooked, baked in skin, flesh, without salt', ndb: '11508', state: 'cooked', cookingMethod: 'baked',
    n: [90, 2.01, 0.15, 0.052, 20.71, 3.3, 6.48, 36, 0, 475], micros: { vitamin_a_rae: ug(961), vitamin_c: mg(19.6) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 114 }] },
  { key: 'potato_baked', name: 'Potatoes, baked, flesh and skin, without salt', ndb: '11674', state: 'cooked', cookingMethod: 'baked',
    n: [93, 2.5, 0.13, 0.034, 21.15, 2.2, 1.18, 10, 0, 535], micros: { vitamin_c: mg(9.6) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 173 }] },
  { key: 'black_beans_cooked', name: 'Beans, black, mature seeds, cooked, boiled, without salt', ndb: '16015', state: 'cooked', cookingMethod: 'boiled',
    n: [132, 8.86, 0.54, 0.139, 23.71, 8.7, 0.32, 1, 0, 355], micros: { iron: mg(2.1), magnesium: mg(70), folate_dfe: ug(149) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 172 }] },
  { key: 'kidney_beans_cooked', name: 'Beans, kidney, red, mature seeds, cooked, boiled, without salt', ndb: '16033', state: 'cooked', cookingMethod: 'boiled',
    n: [127, 8.67, 0.5, 0.07, 22.8, 6.4, 0.32, 2, 0, 405], micros: { iron: mg(2.94) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 177 }] },
  { key: 'lentils_cooked', name: 'Lentils, mature seeds, cooked, boiled, without salt', ndb: '16070', state: 'cooked', cookingMethod: 'boiled',
    n: [116, 9.02, 0.38, 0.053, 20.13, 7.9, 1.8, 2, 0, 369], micros: { iron: mg(3.33), folate_dfe: ug(181) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 198 }] },
  { key: 'tomatoes_crushed', name: 'Tomatoes, crushed, canned', ndb: '11693', state: 'as_packaged',
    n: [32, 1.64, 0.28, 0.04, 7.29, 1.9, 4.4, 132, 0, 293], micros: { vitamin_c: mg(9.2) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 242 }] },
  { key: 'onion', name: 'Onions, raw', ndb: '11282', state: 'raw',
    n: [40, 1.1, 0.1, 0.042, 9.34, 1.7, 4.24, 4, 0, 146], micros: { vitamin_c: mg(7.4) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 110 }] },
  { key: 'bell_pepper_red', name: 'Peppers, sweet, red, raw', ndb: '11821', state: 'raw',
    n: [31, 0.99, 0.3, 0.027, 6.03, 2.1, 4.2, 4, 0, 211], micros: { vitamin_c: mg(127.7) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 119 }] },
  { key: 'garlic', name: 'Garlic, raw', ndb: '11215', state: 'raw',
    n: [149, 6.36, 0.5, 0.089, 33.06, 2.1, 1.0, 17, 0, 401], micros: {},
    portions: [{ label: '1 clove', unit: 'clove', qty: 1, grams: 3 }] },
  { key: 'carrots', name: 'Carrots, raw', ndb: '11124', state: 'raw',
    n: [41, 0.93, 0.24, 0.037, 9.58, 2.8, 4.74, 69, 0, 320], micros: { vitamin_a_rae: ug(835) },
    portions: [{ label: '1 medium', unit: 'medium', qty: 1, grams: 61 }] },
  { key: 'cucumber', name: 'Cucumber, with peel, raw', ndb: '11205', state: 'raw',
    n: [15, 0.65, 0.11, 0.037, 3.63, 0.5, 1.67, 2, 0, 147], micros: {},
    portions: [{ label: '1 cup, sliced', unit: 'cup', qty: 1, grams: 104 }] },
  { key: 'romaine', name: 'Lettuce, cos or romaine, raw', ndb: '11251', state: 'raw',
    n: [17, 1.23, 0.3, 0.039, 3.29, 2.1, 1.19, 8, 0, 247], micros: { vitamin_k: ug(102.5) },
    portions: [{ label: '1 cup, shredded', unit: 'cup', qty: 1, grams: 47 }] },
  { key: 'avocado', name: 'Avocados, raw, all commercial varieties', ndb: '09037', state: 'raw',
    n: [160, 2.0, 14.66, 2.126, 8.53, 6.7, 0.66, 7, 0, 485], micros: { magnesium: mg(29) },
    portions: [{ label: '1/2 fruit (flesh)', unit: 'half', qty: 1, grams: 68 }] },
  { key: 'olive_oil', name: 'Oil, olive, salad or cooking', ndb: '04053', state: 'as_packaged',
    n: [884, 0, 100, 13.81, 0, 0, 0, 2, 0, 1], micros: { vitamin_e: mg(14.35) },
    portions: [{ label: '1 tbsp', unit: 'tbsp', qty: 1, grams: 13.5 }, { label: '1 tsp', unit: 'tsp', qty: 1, grams: 4.5 }] },
  { key: 'butter', name: 'Butter, salted', ndb: '01001', state: 'as_packaged',
    n: [717, 0.85, 81.11, 51.37, 0.06, 0, 0.06, 643, 215, 24], micros: {},
    portions: [{ label: '1 tbsp', unit: 'tbsp', qty: 1, grams: 14.2 }, { label: '1 pat', unit: 'pat', qty: 1, grams: 5 }] },
  { key: 'peanut_butter', name: 'Peanut butter, smooth style, without salt', ndb: '16397', state: 'as_packaged',
    n: [588, 25.09, 50.39, 10.29, 19.56, 6.0, 9.22, 17, 0, 649], micros: { magnesium: mg(154) },
    portions: [{ label: '1 tbsp', unit: 'tbsp', qty: 1, grams: 16 }, { label: '2 tbsp', unit: 'serving', qty: 1, grams: 32 }],
    caveat: 'external id to be re-verified at FDC ingest' },
  { key: 'almonds', name: 'Nuts, almonds', ndb: '12061', state: 'raw',
    n: [579, 21.15, 49.93, 3.8, 21.55, 12.5, 4.35, 1, 0, 733], micros: { calcium: mg(269), magnesium: mg(270), vitamin_e: mg(25.63) },
    portions: [{ label: '1 oz (23 kernels)', unit: 'oz', qty: 1, grams: 28.35 }] },
  { key: 'walnuts', name: 'Nuts, walnuts, english', ndb: '12155', state: 'raw',
    n: [654, 15.23, 65.21, 6.13, 13.71, 6.7, 2.61, 2, 0, 441], micros: { magnesium: mg(158) },
    portions: [{ label: '1 oz (14 halves)', unit: 'oz', qty: 1, grams: 28.35 }] },
  { key: 'chia_seeds', name: 'Seeds, chia seeds, dried', ndb: '12006', state: 'dry',
    n: [486, 16.54, 30.74, 3.33, 42.12, 34.4, null, 16, 0, 407], micros: { calcium: mg(631), magnesium: mg(335) },
    portions: [{ label: '1 tbsp', unit: 'tbsp', qty: 1, grams: 10 }] },
  { key: 'salmon_farmed_cooked', name: 'Fish, salmon, Atlantic, farmed, cooked, dry heat', ndb: '15237', state: 'cooked', cookingMethod: 'baked',
    n: [206, 22.1, 12.35, 2.506, 0, 0, 0, 61, 63, 384], micros: { vitamin_d: ug(null), vitamin_b12: ug(2.8) },
    portions: [{ label: '1 fillet', unit: 'fillet', qty: 1, grams: 154 }, { label: '3 oz', unit: 'oz', qty: 3, grams: 85 }] },
  { key: 'tuna_canned_water', name: 'Fish, tuna, light, canned in water, drained solids', ndb: '15121', state: 'as_packaged',
    n: [116, 25.51, 0.82, 0.234, 0, 0, 0, 338, 30, 237], micros: { vitamin_b12: ug(2.99) },
    portions: [{ label: '1 can, drained', unit: 'can', qty: 1, grams: 165 }] },
  { key: 'beef_ground_90_cooked', name: 'Beef, ground, 90% lean meat / 10% fat, crumbles, cooked, pan-browned', ndb: '23566', state: 'cooked', cookingMethod: 'pan_browned',
    n: [217, 26.11, 11.73, 4.6, 0, 0, 0, 79, 84, 365], micros: { iron: mg(2.88), zinc: mg(6.31) },
    portions: [{ label: '3 oz', unit: 'oz', qty: 3, grams: 85 }], caveat: 'external id to be re-verified at FDC ingest' },
  { key: 'pork_tenderloin_roasted', name: 'Pork, fresh, loin, tenderloin, separable lean only, roasted', ndb: '10061', state: 'cooked', cookingMethod: 'roasted',
    n: [143, 26.17, 3.51, 1.2, 0, 0, 0, 57, 73, 421], micros: {},
    portions: [{ label: '3 oz', unit: 'oz', qty: 3, grams: 85 }], caveat: 'external id to be re-verified at FDC ingest' },
  { key: 'tofu_firm', name: 'Tofu, raw, firm, prepared with calcium sulfate', ndb: '16427', state: 'as_packaged',
    n: [144, 17.27, 8.72, 1.261, 2.78, 2.3, null, 14, 0, 237], micros: { calcium: mg(683), iron: mg(2.66) },
    portions: [{ label: '1/2 cup', unit: 'cup', qty: 0.5, grams: 126 }] },
  { key: 'bread_whole_wheat', name: 'Bread, whole-wheat, commercially prepared', ndb: '18075', state: 'as_packaged',
    n: [252, 12.45, 3.5, 0.722, 42.71, 6.0, 4.41, 450, 0, 254], micros: { iron: mg(2.47) },
    portions: [{ label: '1 slice', unit: 'slice', qty: 1, grams: 32 }] },
  { key: 'bread_white', name: 'Bread, white, commercially prepared', ndb: '18069', state: 'as_packaged',
    n: [266, 7.64, 3.29, 0.719, 50.61, 2.4, 5.34, 491, 0, 115], micros: {},
    portions: [{ label: '1 slice', unit: 'slice', qty: 1, grams: 25 }] },
  { key: 'pasta_cooked', name: 'Pasta, cooked, enriched, without added salt', ndb: '20121', state: 'cooked', cookingMethod: 'boiled',
    n: [158, 5.8, 0.93, 0.176, 30.86, 1.8, 0.56, 1, 0, 44], micros: { iron: mg(1.28) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 140 }] },
  { key: 'quinoa_cooked', name: 'Quinoa, cooked', ndb: '20137', state: 'cooked', cookingMethod: 'boiled',
    n: [120, 4.4, 1.92, 0.231, 21.3, 2.8, 0.87, 7, 0, 172], micros: { magnesium: mg(64), iron: mg(1.49) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 185 }] },
  { key: 'tortilla_flour', name: 'Tortillas, ready-to-bake or -fry, flour, refrigerated', ndb: '18364', state: 'as_packaged',
    n: [304, 8.2, 7.99, 1.96, 49.4, 3.5, null, 618, 0, null], micros: {},
    portions: [{ label: '1 medium tortilla', unit: 'piece', qty: 1, grams: 45 }], caveat: 'external id to be re-verified at FDC ingest' },
  { key: 'hummus', name: 'Hummus, commercial', ndb: '16158', state: 'as_packaged',
    n: [166, 7.9, 9.6, 1.437, 14.29, 6.0, null, 379, 0, 228], micros: {},
    portions: [{ label: '2 tbsp', unit: 'tbsp', qty: 2, grams: 30 }] },
  { key: 'honey', name: 'Honey', ndb: '19296', state: 'as_packaged',
    n: [304, 0.3, 0, 0, 82.4, 0.2, 82.12, 4, 0, 52], micros: {},
    portions: [{ label: '1 tbsp', unit: 'tbsp', qty: 1, grams: 21 }] },
  { key: 'dark_chocolate', name: 'Chocolate, dark, 70-85% cacao solids', ndb: '19904', state: 'as_packaged',
    n: [598, 7.79, 42.63, 24.49, 45.9, 10.9, 23.99, 20, 3, 715], micros: { iron: mg(11.9), magnesium: mg(228) },
    portions: [{ label: '1 oz', unit: 'oz', qty: 1, grams: 28.35 }] },
  { key: 'coffee_brewed', name: 'Beverages, coffee, brewed from grounds, prepared with tap water', ndb: '14209', state: 'prepared',
    n: [1, 0.12, 0.02, 0.002, 0, 0, 0, 2, 0, 49], micros: {},
    portions: [{ label: '1 cup (8 fl oz)', unit: 'cup', qty: 1, grams: 237 }] },
  { key: 'orange_juice', name: 'Orange juice, raw', ndb: '09206', state: 'raw',
    n: [45, 0.7, 0.2, 0.024, 10.4, 0.2, 8.4, 1, 0, 200], micros: { vitamin_c: mg(50) },
    portions: [{ label: '1 cup', unit: 'cup', qty: 1, grams: 248 }] },
  { key: 'chili_powder', name: 'Spices, chili powder', ndb: '02009', state: 'dry',
    n: [282, 13.46, 14.28, 2.462, 49.7, 34.8, 7.19, null, 0, 1950], micros: { iron: mg(17.3) },
    portions: [{ label: '1 tsp', unit: 'tsp', qty: 1, grams: 2.7 }, { label: '1 tbsp', unit: 'tbsp', qty: 1, grams: 8 }],
    caveat: 'sodium intentionally left unreported (varies by blend)' },
  { key: 'salt', name: 'Salt, table', ndb: '02047', state: 'as_packaged',
    n: [0, 0, 0, 0, 0, 0, 0, 38758, 0, 8], micros: {},
    portions: [{ label: '1 tsp', unit: 'tsp', qty: 1, grams: 6 }] },
];

/** User-entered label foods (license 'user'); values are per serving as printed on the label. */
export interface LabelFoodSeed {
  key: string;
  name: string;
  brand: string | null;
  state: PrepState;
  sourceType: 'label_ocr' | 'user_entry';
  servingGrams: number;
  servingLabel: string;
  servingUnit: string;
  /** per serving: [kcal, protein, fat, satFat, carbs, fiber, sugars, sodium mg, cholesterol mg, potassium mg] */
  perServing: [number, number, number, number | null, number, number | null, number | null, number | null, number | null, number | null];
  microsPerServing?: Record<string, MicroValue>;
}

export const LABEL_FOODS: LabelFoodSeed[] = [
  { key: 'whey_isolate', name: 'Whey protein isolate, unflavored', brand: 'Generic', state: 'dry', sourceType: 'label_ocr',
    servingGrams: 31, servingLabel: '1 scoop (31 g)', servingUnit: 'scoop', perServing: [110, 25, 0.5, 0, 1, 0, 1, 50, 15, 160],
    microsPerServing: { calcium: mg(120) } },
  { key: 'skyr_plain', name: 'Skyr, plain, nonfat', brand: 'Generic', state: 'as_packaged', sourceType: 'label_ocr',
    servingGrams: 150, servingLabel: '1 cup (150 g)', servingUnit: 'container', perServing: [90, 16, 0, 0, 6, 0, 4, 70, 5, 220],
    microsPerServing: { calcium: mg(180) } },
  { key: 'creatine', name: 'Creatine monohydrate', brand: null, state: 'dry', sourceType: 'user_entry',
    servingGrams: 5, servingLabel: '1 scoop (5 g)', servingUnit: 'scoop', perServing: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { key: 'multivitamin', name: 'Multivitamin tablet', brand: null, state: 'as_packaged', sourceType: 'user_entry',
    servingGrams: 1.5, servingLabel: '1 tablet', servingUnit: 'tablet', perServing: [0, 0, 0, 0, 0, 0, 0, null, null, null],
    microsPerServing: { vitamin_d: ug(25), vitamin_c: mg(90), zinc: mg(11) } },
  // M-02: label-derived energy above the analytical 902 kcal ceiling (130 kcal / 14 g → 928.57 kcal / 100 g) is valid.
  { key: 'olive_oil_label', name: 'Extra virgin olive oil', brand: 'Store brand', state: 'as_packaged', sourceType: 'label_ocr',
    servingGrams: 14, servingLabel: '1 tbsp (14 g)', servingUnit: 'tbsp', perServing: [130, 0, 14, 2, 0, 0, 0, 0, 0, 0] },
];

// ─────────────────────────────────────────── exercises

export type LoadMode = 'external' | 'bodyweight_only' | 'weighted_bodyweight' | 'assisted_bodyweight';
export type Tracking = 'load_reps' | 'reps_only' | 'duration' | 'distance_duration' | 'load_duration';

export interface ExerciseSeed {
  slug: string;
  name: string;
  pattern: string;
  tracking: Tracking;
  mode: LoadMode;
  bwf?: number;
  primary: string[];
  secondary?: string[];
  equipment: string[];
  unilateral?: boolean;
  aliases?: string[];
}

export const EXERCISES: ExerciseSeed[] = [
  { slug: 'reverse-nordic-curl', name: 'Reverse Nordic Curl', pattern: 'squat', tracking: 'reps_only', mode: 'bodyweight_only', bwf: 0.5, primary: ['quadriceps'], equipment: ['bodyweight'], aliases: ['reverse nordic', 'reverse nordics'] },
  { slug: 'stiff-legged-deadlift', name: 'Stiff-Legged Deadlift', pattern: 'hinge', tracking: 'load_reps', mode: 'external', primary: ['hamstrings', 'glutes', 'lower_back'], equipment: ['barbell'], aliases: ['sldl', 'stiff leg deadlift', 'straight leg deadlift'] },
  { slug: 'seated-leg-curl', name: 'Seated Leg Curl', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['hamstrings'], secondary: ['calves'], equipment: ['machine'] },
  { slug: 'sumo-deadlift', name: 'Sumo Deadlift', pattern: 'hinge', tracking: 'load_reps', mode: 'external', primary: ['glutes', 'quadriceps', 'adductors', 'hamstrings'], equipment: ['barbell'] },
  { slug: 'sissy-squat', name: 'Sissy Squat', pattern: 'squat', tracking: 'reps_only', mode: 'bodyweight_only', bwf: 0.5, primary: ['quadriceps'], equipment: ['bodyweight'] },
  { slug: 'incline-barbell-bench-press', name: 'Incline Barbell Bench Press', pattern: 'horizontal_push', tracking: 'load_reps', mode: 'external', primary: ['upper_chest', 'front_delts', 'triceps'], equipment: ['barbell', 'bench'] },
  { slug: 'barbell-back-squat', name: 'Barbell Back Squat', pattern: 'squat', tracking: 'load_reps', mode: 'external', primary: ['quadriceps', 'glutes'], secondary: ['adductors', 'lower_back'], equipment: ['barbell', 'rack'], aliases: ['squat', 'back squat'] },
  { slug: 'barbell-front-squat', name: 'Barbell Front Squat', pattern: 'squat', tracking: 'load_reps', mode: 'external', primary: ['quadriceps'], secondary: ['glutes', 'upper_back'], equipment: ['barbell', 'rack'], aliases: ['front squat'] },
  { slug: 'goblet-squat', name: 'Goblet Squat', pattern: 'squat', tracking: 'load_reps', mode: 'external', primary: ['quadriceps', 'glutes'], equipment: ['dumbbell'] },
  { slug: 'leg-press', name: 'Leg Press', pattern: 'squat', tracking: 'load_reps', mode: 'external', primary: ['quadriceps', 'glutes'], equipment: ['machine'] },
  { slug: 'hack-squat', name: 'Hack Squat', pattern: 'squat', tracking: 'load_reps', mode: 'external', primary: ['quadriceps'], equipment: ['machine'] },
  { slug: 'conventional-deadlift', name: 'Conventional Deadlift', pattern: 'hinge', tracking: 'load_reps', mode: 'external', primary: ['glutes', 'hamstrings', 'lower_back'], secondary: ['upper_back', 'forearms'], equipment: ['barbell'], aliases: ['deadlift'] },
  { slug: 'romanian-deadlift', name: 'Romanian Deadlift', pattern: 'hinge', tracking: 'load_reps', mode: 'external', primary: ['hamstrings', 'glutes'], equipment: ['barbell'], aliases: ['rdl'] },
  { slug: 'hip-thrust', name: 'Barbell Hip Thrust', pattern: 'hinge', tracking: 'load_reps', mode: 'external', primary: ['glutes'], equipment: ['barbell', 'bench'] },
  { slug: 'kettlebell-swing', name: 'Kettlebell Swing', pattern: 'hinge', tracking: 'load_reps', mode: 'external', primary: ['glutes', 'hamstrings'], equipment: ['kettlebell'] },
  { slug: 'back-extension', name: 'Back Extension', pattern: 'hinge', tracking: 'load_reps', mode: 'bodyweight_only', bwf: 0.5, primary: ['lower_back', 'glutes'], equipment: ['hyperextension_bench'] },
  { slug: 'nordic-curl', name: 'Nordic Hamstring Curl', pattern: 'hinge', tracking: 'reps_only', mode: 'bodyweight_only', bwf: 0.5, primary: ['hamstrings'], equipment: ['bodyweight'] },
  { slug: 'walking-lunge', name: 'Dumbbell Walking Lunge', pattern: 'lunge', tracking: 'load_reps', mode: 'external', primary: ['quadriceps', 'glutes'], equipment: ['dumbbell'], unilateral: true },
  { slug: 'bulgarian-split-squat', name: 'Bulgarian Split Squat', pattern: 'lunge', tracking: 'load_reps', mode: 'external', primary: ['quadriceps', 'glutes'], equipment: ['dumbbell', 'bench'], unilateral: true, aliases: ['bss', 'rear foot elevated split squat'] },
  { slug: 'split-squat', name: 'Split Squat', pattern: 'lunge', tracking: 'reps_only', mode: 'bodyweight_only', primary: ['quadriceps', 'glutes'], secondary: ['adductors'], equipment: ['bodyweight'], unilateral: true },
  { slug: 'dumbbell-split-squat', name: 'Dumbbell Split Squat', pattern: 'lunge', tracking: 'load_reps', mode: 'external', primary: ['quadriceps', 'glutes'], secondary: ['adductors'], equipment: ['dumbbell'], unilateral: true },
  { slug: 'step-up', name: 'Dumbbell Step-Up', pattern: 'lunge', tracking: 'load_reps', mode: 'external', primary: ['quadriceps', 'glutes'], equipment: ['dumbbell', 'box'], unilateral: true },
  { slug: 'leg-extension', name: 'Leg Extension', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['quadriceps'], equipment: ['machine'] },
  { slug: 'lying-leg-curl', name: 'Lying Leg Curl', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['hamstrings'], equipment: ['machine'], aliases: ['prone leg curl'] },
  { slug: 'single-leg-machine-curl', name: 'Single-Leg Machine Leg Curl', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['hamstrings'], equipment: ['machine'], unilateral: true },
  { slug: 'standing-calf-raise', name: 'Standing Calf Raise', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['calves'], equipment: ['machine'] },
  { slug: 'seated-calf-raise', name: 'Seated Calf Raise', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['calves'], equipment: ['machine'] },
  { slug: 'barbell-bench-press', name: 'Barbell Bench Press', pattern: 'horizontal_push', tracking: 'load_reps', mode: 'external', primary: ['chest', 'triceps'], secondary: ['front_delts'], equipment: ['barbell', 'bench'], aliases: ['bench', 'bench press'] },
  { slug: 'dumbbell-bench-press', name: 'Dumbbell Bench Press', pattern: 'horizontal_push', tracking: 'load_reps', mode: 'external', primary: ['chest', 'triceps'], equipment: ['dumbbell', 'bench'] },
  { slug: 'incline-dumbbell-press', name: 'Incline Dumbbell Press', pattern: 'horizontal_push', tracking: 'load_reps', mode: 'external', primary: ['upper_chest', 'front_delts'], equipment: ['dumbbell', 'bench'], aliases: ['incline press'] },
  { slug: 'machine-chest-press', name: 'Machine Chest Press', pattern: 'horizontal_push', tracking: 'load_reps', mode: 'external', primary: ['chest'], equipment: ['machine'] },
  { slug: 'push-up', name: 'Push-Up', pattern: 'horizontal_push', tracking: 'reps_only', mode: 'bodyweight_only', bwf: 0.64, primary: ['chest', 'triceps'], equipment: ['bodyweight'], aliases: ['pushup', 'press-up'] },
  { slug: 'dip', name: 'Parallel Bar Dip', pattern: 'vertical_push', tracking: 'load_reps', mode: 'bodyweight_only', bwf: 0.95, primary: ['chest', 'triceps'], equipment: ['dip_bars'], aliases: ['dips'] },
  { slug: 'assisted-dip', name: 'Assisted Dip (Machine)', pattern: 'vertical_push', tracking: 'load_reps', mode: 'assisted_bodyweight', bwf: 0.95, primary: ['chest', 'triceps'], secondary: ['front_delts'], equipment: ['machine'], aliases: ['assisted dip'] },
  { slug: 'overhead-press', name: 'Standing Overhead Press', pattern: 'vertical_push', tracking: 'load_reps', mode: 'external', primary: ['front_delts', 'triceps'], equipment: ['barbell'], aliases: ['ohp', 'military press'] },
  { slug: 'seated-dumbbell-shoulder-press', name: 'Seated Dumbbell Shoulder Press', pattern: 'vertical_push', tracking: 'load_reps', mode: 'external', primary: ['front_delts'], equipment: ['dumbbell', 'bench'] },
  { slug: 'cable-fly', name: 'Cable Fly', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['chest'], equipment: ['cable'] },
  { slug: 'lateral-raise', name: 'Dumbbell Lateral Raise', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['side_delts'], equipment: ['dumbbell'], aliases: ['side raise'] },
  { slug: 'cable-lateral-raise', name: 'Cable Lateral Raise', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['side_delts'], equipment: ['cable'], unilateral: true, aliases: ['one arm cable lateral raise'] },
  { slug: 'rear-delt-fly', name: 'Rear Delt Fly', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['rear_delts'], equipment: ['dumbbell'] },
  { slug: 'barbell-row', name: 'Barbell Bent-Over Row', pattern: 'horizontal_pull', tracking: 'load_reps', mode: 'external', primary: ['upper_back', 'lats'], equipment: ['barbell'], aliases: ['bent over row'] },
  { slug: 'one-arm-dumbbell-row', name: 'One-Arm Dumbbell Row', pattern: 'horizontal_pull', tracking: 'load_reps', mode: 'external', primary: ['lats', 'upper_back'], equipment: ['dumbbell', 'bench'], unilateral: true, aliases: ['db row'] },
  { slug: 'one-arm-cable-row', name: 'One-Arm Cable Row', pattern: 'horizontal_pull', tracking: 'load_reps', mode: 'external', primary: ['lats', 'upper_back'], secondary: ['biceps'], equipment: ['cable'], unilateral: true },
  { slug: 'seated-cable-row', name: 'Seated Cable Row', pattern: 'horizontal_pull', tracking: 'load_reps', mode: 'external', primary: ['upper_back', 'lats'], equipment: ['cable'] },
  { slug: 'inverted-row', name: 'Inverted Row', pattern: 'horizontal_pull', tracking: 'reps_only', mode: 'bodyweight_only', bwf: 0.6, primary: ['upper_back'], equipment: ['bar'] },
  { slug: 'face-pull', name: 'Face Pull', pattern: 'horizontal_pull', tracking: 'load_reps', mode: 'external', primary: ['rear_delts', 'upper_back'], equipment: ['cable'] },
  { slug: 'lat-pulldown', name: 'Lat Pulldown', pattern: 'vertical_pull', tracking: 'load_reps', mode: 'external', primary: ['lats'], secondary: ['biceps'], equipment: ['cable'], aliases: ['pulldown'] },
  { slug: 'pull-up', name: 'Pull-Up', pattern: 'vertical_pull', tracking: 'load_reps', mode: 'bodyweight_only', bwf: 1.0, primary: ['lats'], secondary: ['biceps'], equipment: ['pull_up_bar'], aliases: ['pullup'] },
  { slug: 'chin-up', name: 'Chin-Up', pattern: 'vertical_pull', tracking: 'load_reps', mode: 'bodyweight_only', bwf: 1.0, primary: ['lats', 'biceps'], equipment: ['pull_up_bar'], aliases: ['chinup'] },
  { slug: 'assisted-pull-up', name: 'Assisted Pull-Up (Machine)', pattern: 'vertical_pull', tracking: 'load_reps', mode: 'assisted_bodyweight', bwf: 1.0, primary: ['lats'], equipment: ['machine'], aliases: ['assisted pull-up'] },
  { slug: 'band-assisted-pull-up', name: 'Band-Assisted Pull-Up', pattern: 'vertical_pull', tracking: 'load_reps', mode: 'assisted_bodyweight', bwf: 1.0, primary: ['lats'], secondary: ['biceps'], equipment: ['pull_up_bar', 'band'] },
  { slug: 'barbell-shrug', name: 'Barbell Shrug', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['traps'], equipment: ['barbell'] },
  { slug: 'barbell-curl', name: 'Barbell Curl', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['biceps'], equipment: ['barbell'] },
  { slug: 'dumbbell-hammer-curl', name: 'Dumbbell Hammer Curl', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['biceps', 'forearms'], equipment: ['dumbbell'] },
  { slug: 'cable-triceps-pushdown', name: 'Cable Triceps Pushdown', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['triceps'], equipment: ['cable'], aliases: ['pushdown'] },
  { slug: 'overhead-triceps-extension', name: 'Overhead Triceps Extension', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['triceps'], equipment: ['dumbbell'] },
  { slug: 'skull-crusher', name: 'EZ-Bar Skull Crusher', pattern: 'isolation', tracking: 'load_reps', mode: 'external', primary: ['triceps'], equipment: ['ez_bar', 'bench'] },
  { slug: 'plank', name: 'Plank', pattern: 'core', tracking: 'duration', mode: 'bodyweight_only', primary: ['abs'], equipment: ['bodyweight'] },
  { slug: 'hanging-leg-raise', name: 'Hanging Leg Raise', pattern: 'core', tracking: 'reps_only', mode: 'bodyweight_only', bwf: 0.35, primary: ['abs', 'hip_flexors'], equipment: ['pull_up_bar'] },
  { slug: 'ab-wheel-rollout', name: 'Ab Wheel Rollout', pattern: 'core', tracking: 'reps_only', mode: 'bodyweight_only', bwf: 0.5, primary: ['abs'], equipment: ['ab_wheel'] },
  { slug: 'cable-crunch', name: 'Cable Crunch', pattern: 'core', tracking: 'load_reps', mode: 'external', primary: ['abs'], equipment: ['cable'] },
  { slug: 'farmers-carry', name: "Farmer's Carry", pattern: 'carry', tracking: 'load_duration', mode: 'external', primary: ['forearms', 'traps'], equipment: ['dumbbell'] },
  { slug: 'rowing-machine', name: 'Rowing Machine', pattern: 'cardio', tracking: 'distance_duration', mode: 'external', primary: ['full_body'], equipment: ['rower'], aliases: ['erg', 'rower'] },
  { slug: 'hip-mobility-flow', name: 'Hip Mobility Flow', pattern: 'mobility', tracking: 'duration', mode: 'bodyweight_only', primary: ['hips'], equipment: ['bodyweight'] },
];

export interface VariantSeed {
  exercise: string;
  slug: string;
  name: string;
  grip?: 'pronated' | 'supinated' | 'neutral' | 'mixed' | 'none';
  stance?: string;
  angle?: number;
  equipment?: string[];
  mode?: LoadMode;
  bwf?: number;
  attrs?: Record<string, unknown>;
}

export const VARIANTS: VariantSeed[] = [
  { exercise: 'barbell-back-squat', slug: 'high-bar', name: 'High-Bar' },
  { exercise: 'barbell-back-squat', slug: 'low-bar', name: 'Low-Bar' },
  { exercise: 'barbell-back-squat', slug: 'paused', name: 'Paused (2 s)', attrs: { pause_s: 2 } },
  { exercise: 'conventional-deadlift', slug: 'sumo', name: 'Sumo', stance: 'wide' },
  { exercise: 'conventional-deadlift', slug: 'trap-bar', name: 'Trap Bar', equipment: ['trap_bar'], grip: 'neutral' },
  { exercise: 'barbell-bench-press', slug: 'close-grip', name: 'Close-Grip', grip: 'pronated', attrs: { grip_width: 'narrow' } },
  { exercise: 'barbell-bench-press', slug: 'paused', name: 'Paused (1 s)', attrs: { pause_s: 1 } },
  { exercise: 'incline-dumbbell-press', slug: 'incline-30', name: '30° Incline', angle: 30 },
  { exercise: 'incline-dumbbell-press', slug: 'incline-45', name: '45° Incline', angle: 45 },
  { exercise: 'barbell-row', slug: 'pendlay', name: 'Pendlay Row', attrs: { dead_stop: true } },
  { exercise: 'pull-up', slug: 'weighted', name: 'Weighted Pull-Up', mode: 'weighted_bodyweight', equipment: ['pull_up_bar', 'dip_belt'] },
  { exercise: 'pull-up', slug: 'weighted-neutral-grip', name: 'Weighted Neutral-Grip Pull-Up', grip: 'neutral', mode: 'weighted_bodyweight', equipment: ['pull_up_bar', 'dip_belt'] },
  { exercise: 'pull-up', slug: 'standard-grip', name: 'Standard-Grip Pull-Up', grip: 'pronated' },
  { exercise: 'pull-up', slug: 'wide-grip', name: 'Wide-Grip Pull-Up', grip: 'pronated', attrs: { grip_width: 'wide' } },
  { exercise: 'pull-up', slug: 'neutral-grip', name: 'Neutral-Grip Pull-Up', grip: 'neutral' },
  { exercise: 'pull-up', slug: 'close-grip', name: 'Close-Grip Pull-Up', grip: 'pronated', attrs: { grip_width: 'narrow' } },
  { exercise: 'dip', slug: 'weighted', name: 'Weighted Dip', mode: 'weighted_bodyweight', equipment: ['dip_bars', 'dip_belt'] },
  { exercise: 'push-up', slug: 'deficit', name: 'Deficit Push-Up', bwf: 0.7 },
  { exercise: 'push-up', slug: 'incline', name: 'Incline Push-Up', bwf: 0.45 },
  { exercise: 'barbell-curl', slug: 'ez-bar', name: 'EZ-Bar Curl', equipment: ['ez_bar'], grip: 'supinated' },
  { exercise: 'lat-pulldown', slug: 'close-neutral', name: 'Close Neutral-Grip', grip: 'neutral' },
  { exercise: 'lat-pulldown', slug: 'standard-grip', name: 'Standard-Grip Lat Pulldown', grip: 'pronated' },
  { exercise: 'lat-pulldown', slug: 'wide-grip', name: 'Wide-Grip Lat Pulldown', grip: 'pronated', attrs: { grip_width: 'wide' } },
  { exercise: 'lat-pulldown', slug: 'neutral-grip', name: 'Neutral-Grip Lat Pulldown', grip: 'neutral' },
  { exercise: 'lat-pulldown', slug: 'underhand-grip', name: 'Underhand-Grip Lat Pulldown', grip: 'supinated' },
  { exercise: 'overhead-press', slug: 'seated', name: 'Seated', attrs: { seated: true } },
];

// ─────────────────────────────────────────── training plan (6 sessions / 14-day rotating cycle)

export interface PlannedExercise {
  slug: string;
  variant?: string;
  sets: number;
  reps: number | null;
  durationS?: number;
  /** Starting load in lb (per dumbbell for DB work; added load for weighted BW; assistance for assisted). */
  loadLb: number | null;
  stepLb: number;
  rir: number;
  mode?: LoadMode;
  setType?: 'working' | 'top';
}

export interface TemplateDaySeed {
  position: number;
  offset: number;
  name: string;
  focus: string;
  durationMin: number;
  exercises: PlannedExercise[];
}

export const TEMPLATE_DAYS: TemplateDaySeed[] = [
  { position: 1, offset: 0, name: 'Upper A', focus: 'Horizontal push/pull strength', durationMin: 65, exercises: [
    { slug: 'barbell-bench-press', sets: 3, reps: 5, loadLb: 185, stepLb: 5, rir: 2, setType: 'top' },
    { slug: 'barbell-row', sets: 3, reps: 8, loadLb: 155, stepLb: 5, rir: 2 },
    { slug: 'overhead-press', sets: 3, reps: 8, loadLb: 95, stepLb: 5, rir: 2 },
    { slug: 'pull-up', sets: 3, reps: 8, loadLb: null, stepLb: 0, rir: 2, mode: 'bodyweight_only' },
    { slug: 'barbell-curl', sets: 2, reps: 12, loadLb: 60, stepLb: 5, rir: 1 },
  ] },
  { position: 2, offset: 2, name: 'Lower A', focus: 'Squat strength', durationMin: 70, exercises: [
    { slug: 'barbell-back-squat', variant: 'high-bar', sets: 3, reps: 5, loadLb: 225, stepLb: 10, rir: 2, setType: 'top' },
    { slug: 'romanian-deadlift', sets: 3, reps: 8, loadLb: 185, stepLb: 10, rir: 2 },
    { slug: 'leg-press', sets: 2, reps: 12, loadLb: 360, stepLb: 20, rir: 2 },
    { slug: 'standing-calf-raise', sets: 3, reps: 12, loadLb: 140, stepLb: 10, rir: 1 },
    { slug: 'plank', sets: 3, reps: null, durationS: 45, loadLb: null, stepLb: 0, rir: 2, mode: 'bodyweight_only' },
  ] },
  { position: 3, offset: 4, name: 'Push', focus: 'Chest, shoulders, triceps volume', durationMin: 60, exercises: [
    { slug: 'incline-dumbbell-press', variant: 'incline-30', sets: 3, reps: 10, loadLb: 55, stepLb: 5, rir: 2 },
    { slug: 'dip', variant: 'weighted', sets: 3, reps: 8, loadLb: 25, stepLb: 5, rir: 2, mode: 'weighted_bodyweight' },
    { slug: 'lateral-raise', sets: 3, reps: 15, loadLb: 20, stepLb: 2.5, rir: 1 },
    { slug: 'cable-triceps-pushdown', sets: 3, reps: 12, loadLb: 50, stepLb: 5, rir: 1 },
  ] },
  { position: 4, offset: 7, name: 'Pull', focus: 'Back and biceps volume', durationMin: 60, exercises: [
    { slug: 'lat-pulldown', sets: 3, reps: 10, loadLb: 140, stepLb: 5, rir: 2 },
    { slug: 'one-arm-dumbbell-row', sets: 3, reps: 10, loadLb: 70, stepLb: 5, rir: 2 },
    { slug: 'face-pull', sets: 3, reps: 15, loadLb: 40, stepLb: 5, rir: 1 },
    { slug: 'dumbbell-hammer-curl', sets: 3, reps: 12, loadLb: 30, stepLb: 2.5, rir: 1 },
    { slug: 'chin-up', sets: 2, reps: 10, loadLb: null, stepLb: 0, rir: 1, mode: 'bodyweight_only' },
  ] },
  { position: 5, offset: 9, name: 'Lower B', focus: 'Hinge strength', durationMin: 65, exercises: [
    { slug: 'conventional-deadlift', sets: 3, reps: 5, loadLb: 275, stepLb: 10, rir: 2, setType: 'top' },
    { slug: 'bulgarian-split-squat', sets: 3, reps: 10, loadLb: 40, stepLb: 5, rir: 2 },
    { slug: 'lying-leg-curl', sets: 3, reps: 12, loadLb: 90, stepLb: 5, rir: 1 },
    { slug: 'seated-calf-raise', sets: 3, reps: 15, loadLb: 90, stepLb: 10, rir: 1 },
    { slug: 'hanging-leg-raise', sets: 3, reps: 12, loadLb: null, stepLb: 0, rir: 2, mode: 'bodyweight_only' },
  ] },
  { position: 6, offset: 11, name: 'Upper B', focus: 'Vertical push/pull', durationMin: 60, exercises: [
    { slug: 'overhead-press', sets: 4, reps: 6, loadLb: 105, stepLb: 5, rir: 2, setType: 'top' },
    { slug: 'incline-dumbbell-press', variant: 'incline-45', sets: 3, reps: 10, loadLb: 50, stepLb: 5, rir: 2 },
    { slug: 'seated-cable-row', sets: 3, reps: 10, loadLb: 150, stepLb: 5, rir: 2 },
    { slug: 'assisted-pull-up', sets: 3, reps: 8, loadLb: 40, stepLb: -5, rir: 2, mode: 'assisted_bodyweight' },
    { slug: 'skull-crusher', sets: 3, reps: 12, loadLb: 60, stepLb: 5, rir: 1 },
  ] },
];

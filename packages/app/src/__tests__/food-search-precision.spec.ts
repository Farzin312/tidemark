/**
 * Food search precision (no database): Unicode normalisation, head-noun vs qualifier separation, match-quality
 * levels, honest empty/partial totals and fail-soft external catalogue candidates.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { OpenFoodFactsClient, UsdaFdcClient, type HttpFetcher } from '@cadence/food-sources';
import type { AppDeps } from '../core';
import { aggregateTotals, markUnresolved, normalizeFoodText } from '../services/food-core';
import {
  analyzeFoodQuery,
  classifyAliasMatch,
  classifyFoodMatch,
  clearExternalFoodCache,
  computePersonalHistoryBoost,
  damerauLevenshtein,
  scoreFoodCandidate,
  searchFoods,
  stem,
  tokenMatchStrength,
  type PersonalHistoryStats,
} from '../services/foods';
import { remainingMacros } from '../services/nutrition';

const food = (name: string, brand: string | null = null) => ({ name, brand });
const classify = (query: string, name: string, brand: string | null = null) => classifyFoodMatch(analyzeFoodQuery(query), food(name, brand));

describe('Unicode-safe normalizeFoodText', () => {
  it.each([
    ['Café au lait', 'cafe au lait'],
    ['Crème Brûlée', 'creme brulee'],
    ['Yaourt nature 0%', 'yaourt nature 0 pct'],
    ['Jalapeño-Poppers', 'jalapeno poppers'],
    ['Smörgås', 'smorgas'],
    // NFKD folds the breve like any other diacritic (й → и); stored text and queries fold identically.
    ['Йогурт греческий', 'иогурт греческии'],
    ['豆腐 (firm)', '豆腐 firm'],
    ['ﬁt', 'fit'],
  ])('%s → %s', (input, expected) => {
    expect(normalizeFoodText(input)).toBe(expected);
  });

  it('keeps accented queries matchable against their unaccented catalogue names', () => {
    expect(classify('crème brûlée', 'Creme brulee')).toMatchObject({ match_quality: 'exact' });
    expect(classify('café', 'Cafe')).toMatchObject({ match_quality: 'exact' });
  });
});

describe('query analysis', () => {
  it('separates the head noun from retailer, size and flavour qualifiers', () => {
    expect(analyzeFoodQuery('Stop & Shop chocolate mini croissants')).toMatchObject({
      head: ['croissants'], flavor: ['chocolate'], qualifiers: ['stop', 'shop', 'mini'], headNoun: 'croissants',
    });
    expect(analyzeFoodQuery('Dannon Light + Fit Greek yogurt')).toMatchObject({
      head: ['greek', 'yogurt'], flavor: [], qualifiers: ['dannon', 'light', 'fit'], headNoun: 'yogurt',
    });
  });

  it('treats a bare flavour phrase as the food itself and diet phrases as qualifiers', () => {
    expect(analyzeFoodQuery('chocolate')).toMatchObject({ head: ['chocolate'], flavor: [], headNoun: 'chocolate' });
    expect(analyzeFoodQuery('sugar free vanilla syrup')).toMatchObject({ head: ['syrup'], flavor: ['vanilla'], qualifiers: ['sugar', 'free'] });
    expect(analyzeFoodQuery('brown sugar')).toMatchObject({ head: ['brown', 'sugar'], qualifiers: [] });
  });
});

describe('non-substitution (live UI repros)', () => {
  it('never offers dark chocolate for chocolate mini croissants', () => {
    expect(classify('Stop & Shop chocolate mini croissants', 'Chocolate, dark, 70-85% cacao solids')).toBeNull();
    expect(classify('chocolate croissant', 'Chocolate, dark, 70-85% cacao solids')).toBeNull();
  });

  it('never offers light tuna for Light + Fit yogurt', () => {
    expect(classify('Dannon Light + Fit Greek yogurt', 'Fish, tuna, light, canned in water, drained solids')).toBeNull();
    expect(classify('Light + Fit', 'Fish, tuna, light, canned in water, drained solids')).toBeNull();
    expect(classify('Light + Fit yogurt', 'Fish, tuna, light, canned in water, drained solids')).toBeNull();
  });

  it('flags the generic base food as an explicit fallback, never a silent substitute', () => {
    expect(classify('Dannon Light + Fit Greek yogurt', 'Yogurt, Greek, plain, nonfat')).toEqual({
      match_quality: 'generic_fallback',
      missing_brand_or_product: true,
      substitute_reason: expect.stringContaining('dannon light fit'),
    });
    expect(classify('chocolate milk', 'Milk, reduced fat, fluid, 2% milkfat')).toMatchObject({ match_quality: 'generic_fallback', missing_brand_or_product: true });
  });

  it('keeps foods that share a food word but are a different head noun ambiguous', () => {
    expect(classify('chicken salad', 'Chicken, broiler, breast, meat only, roasted')).toMatchObject({ match_quality: 'ambiguous' });
  });
});

describe('match quality levels', () => {
  it.each([
    ['Dannon Light + Fit Greek Yogurt', 'Light + Fit Greek Yogurt', 'Dannon', 'exact'],
    ['Light + Fit', 'Light + Fit Yogurt', null, 'strong'],
    ['greek yogurt', 'Yogurt, Greek, plain, nonfat', null, 'strong'],
    ['chicken breast', 'Chicken, broiler, breast, meat only, roasted', null, 'strong'],
    ['bananas', 'Bananas, raw', null, 'strong'],
    ['chiken breast', 'Chicken, broiler, breast, meat only, raw', null, 'strong'],
    ['Stop & Shop chocolate mini croissants', 'Chocolate Mini Croissants', null, 'generic_fallback'],
    ['honey greek yogurt', 'Yogurt, Greek, plain, nonfat', null, 'generic_fallback'],
  ])('%s vs %s → %s', (query, name, brand, quality) => {
    expect(classify(query, name, brand)?.match_quality).toBe(quality);
  });

  it('rejects candidates that only share a flavour word', () => {
    expect(classify('honey greek yogurt', 'Honey')).toBeNull();
    expect(classify('strawberry yogurt', 'Strawberries, raw')).toBeNull();
    expect(classify('banana bread', 'Bananas, raw')).toBeNull();
  });
});

describe('saved alias hits (fuzzy pg_trgm neighbours)', () => {
  const rice = food('Rice, white, long-grain, cooked');

  it('stamps exact (score 1) only for a true normalised alias match', () => {
    expect(classifyAliasMatch('My Rice', { alias_text: 'my rice', alias_normalized: 'my rice', similarity: 1 }, rice)).toEqual({
      score: 1, match: { match_quality: 'exact', missing_brand_or_product: false },
    });
    expect(classifyAliasMatch('  my   RICE ', { alias_text: 'My rice' }, rice)?.match.match_quality).toBe('exact');
  });

  it('caps a fuzzy alias neighbour at ambiguous below the auto-resolution threshold', () => {
    const m = classifyAliasMatch('my rice bowl', { alias_text: 'my rice', alias_normalized: 'my rice', similarity: 0.62 }, rice);
    expect(m?.match.match_quality).toBe('ambiguous');
    expect(m!.score).toBeLessThanOrEqual(0.4);
    expect(m!.match.substitute_reason).toContain('my rice');
  });

  it('never lets a fuzzy alias pass as exact/strong (so external suggestions stay available)', () => {
    const m = classifyAliasMatch('rice cakes', { alias_text: 'rice', alias_normalized: 'rice', similarity: 0.5 }, rice);
    expect(m === null || m.match.match_quality === 'ambiguous').toBe(true);
    expect(m?.score ?? 0).toBeLessThan(0.5);
  });

  it('drops fuzzy neighbours that only share a flavour/brand qualifier', () => {
    expect(classifyAliasMatch('chocolate croissant', { alias_text: 'dark chocolate', similarity: 0.35 }, food('Chocolate, dark, 70-85% cacao solids'))).toBeNull();
  });
});

describe('honest totals', () => {
  it('reports an empty item set as unavailable, never complete', () => {
    const totals = aggregateTotals([]);
    expect(totals.energy_kcal).toBe(0);
    expect(totals.coverage?.energy_kcal).toMatchObject({ completeness_status: 'unavailable', total_count: 0, known_sum: null });
    expect(Object.values(totals.coverage ?? {}).every((c) => c.completeness_status !== 'complete')).toBe(true);
  });

  it('downgrades partial previews with unresolved items to partial / unavailable', () => {
    const resolved = aggregateTotals([{ values: { energy_kcal: 100, protein_g: 10, carbohydrate_g: 5, fat_g: 2, fiber_g: 1 }, estimated: [] }]);
    expect(resolved.coverage?.energy_kcal?.completeness_status).toBe('complete');
    const partial = markUnresolved(resolved, 1);
    expect(partial.energy_kcal).toBe(100);
    expect(partial.coverage?.energy_kcal).toMatchObject({ completeness_status: 'partial', unknown_count: 1, total_count: 2 });
    expect(partial.unknown).toEqual(expect.arrayContaining(['energy_kcal', 'protein_g']));
    expect(markUnresolved(aggregateTotals([]), 2).coverage?.energy_kcal).toMatchObject({ completeness_status: 'unavailable', unknown_count: 2 });
    expect(markUnresolved(resolved, 0)).toBe(resolved);
  });

  it('subtracts known and estimated amounts, preserving empty, unknown and legacy totals', () => {
    const targets = { goal_id: null, energy_kcal: 2000, protein_g: 100, carbohydrate_g: 200, fat_g: 50, fiber_g: null };
    const totals = aggregateTotals([
      { values: { energy_kcal: 110, carbohydrate_g: 12.34 }, estimated: [] },
      { values: { energy_kcal: 255, protein_g: 15.67, carbohydrate_g: 20.22 }, estimated: ['energy_kcal', 'protein_g', 'carbohydrate_g'] },
    ]);
    expect(totals).toMatchObject({ energy_kcal: 110, protein_g: null, fat_g: null });
    expect(remainingMacros(totals, targets)).toEqual({ energy_kcal: 1635, protein_g: 84.3, carbohydrate_g: 167.4, fat_g: null });
    expect(remainingMacros(aggregateTotals([]), targets)).toMatchObject({ energy_kcal: 2000, fat_g: 50 });
    expect(remainingMacros(markUnresolved(aggregateTotals([]), 1), targets)).toMatchObject({ energy_kcal: null, fat_g: null });
    expect(remainingMacros({ ...totals, coverage: undefined }, targets)).toMatchObject({ energy_kcal: 1890, protein_g: null });
    expect(remainingMacros(totals, null)).toEqual({ energy_kcal: null, protein_g: null, carbohydrate_g: null, fat_g: null });
  });
});

// ─────────────────────────────────────────── external catalogue candidates

const USER = '00000000-0000-4000-8000-000000000001';
const emptyTx = { userId: USER, query: async () => ({ rows: [], rowCount: 0 }) };
const fakeDb = { withUserTransaction: async (_u: string, fn: (tx: unknown) => Promise<unknown>) => fn(emptyTx) } as unknown as AppDeps['db'];
const NOW = new Date('2026-12-01T12:00:00Z');

function deps(over: Partial<AppDeps>): AppDeps {
  return { db: fakeDb, config: {} as AppDeps['config'], keyring: null, off: null, usda: null, now: () => NOW, ...over };
}

function offWith(fetcher: HttpFetcher) {
  return new OpenFoodFactsClient({ userAgent: 'CadenceTest/1.0 (test@cadence.invalid)', fetcher });
}

const offProducts = {
  hits: [
    { code: '0036632070110', product_name: 'Light + Fit Greek Nonfat Yogurt Vanilla', brands: ['xx:Dannon'], nutriments: { 'energy-kcal_100g': 53, proteins_100g: 9.4, carbohydrates_100g: 4.7, fat_100g: 0 } },
    { code: '0048000000019', product_name: 'Chunk Light Tuna in Water', brands: ['xx:StarKist'], nutriments: { 'energy-kcal_100g': 90 } },
    { code: 'not-a-code', product_name: 'Broken' },
  ],
};

afterEach(() => clearExternalFoodCache());

describe('external catalogue fallback', () => {
  it('uses the product phrase for OFF lookup and classification even with a protein annotation', async () => {
    const phrase = 'Dannon Light + Fit Greek yogurt';
    const sent = 'Dannon Light Fit Greek yogurt'; // "+" is a Lucene operator, so the client drops it
    const urls: string[] = [];
    const off = offWith(async (url) => {
      const search = new URL(url).searchParams.get('q')!;
      urls.push(search);
      return { status: 200, json: <T,>() => (search === sent ? offProducts : { hits: [] }) as T };
    });
    const actor = { userId: USER, actor: 'user', channel: 'manual' } as const;
    const res = await searchFoods(deps({ off }), actor, { q: `${phrase} (12g protein)`, limit: 10 });
    expect(res.external_candidates).toEqual([expect.objectContaining({ brand: 'Dannon', match_quality: 'strong' })]);
    await searchFoods(deps({ off }), actor, { q: phrase, limit: 10 });
    expect(urls).toEqual([sent]);
  });
  it('is opt-in: no clients configured → no network, unresolved, no external candidates', async () => {
    const res = await searchFoods(deps({}), { userId: USER, actor: 'user', channel: 'manual' }, { q: 'Dannon Light + Fit Greek yogurt', limit: 10 });
    expect(res).toMatchObject({ results: [], matches: [], match_quality: 'unresolved', offline: false, warnings: [] });
    expect(res.external_candidates).toBeUndefined();
  });

  it('offers OFF products as read-only, quality-flagged candidates and drops qualifier-only matches', async () => {
    const urls: string[] = [];
    const off = offWith(async (url) => {
      urls.push(url);
      return { status: 200, json: <T,>() => offProducts as T };
    });
    const res = await searchFoods(deps({ off }), { userId: USER, actor: 'user', channel: 'manual' }, { q: 'Dannon Light + Fit Greek yogurt', limit: 10 });
    expect(urls).toHaveLength(1);
    expect(urls[0]).toMatch(/^https:\/\/search\.openfoodfacts\.org\/search\?q=Dannon%20Light%20Fit%20Greek%20yogurt&/);
    expect(res.external_candidates).toEqual([
      expect.objectContaining({
        source: 'open_food_facts', external_id: '0036632070110', brand: 'Dannon', license: 'odbl', read_only: true, untrusted_text: true,
        match_quality: 'strong', per_100g: { energy_kcal: 53, protein_g: 9.4, carbohydrate_g: 4.7, fat_g: 0 },
      }),
    ]);
    expect(res.warnings.map((w) => w.code)).toContain('UNTRUSTED_TEXT_PRESENT');
    // Cached: the same query does not hit the network again.
    await searchFoods(deps({ off }), { userId: USER, actor: 'user', channel: 'manual' }, { q: 'Dannon Light + Fit Greek yogurt', limit: 10 });
    expect(urls).toHaveLength(1);
  });

  it('respects the sources filter', async () => {
    let calls = 0;
    const off = offWith(async () => {
      calls++;
      return { status: 200, json: <T,>() => offProducts as T };
    });
    const res = await searchFoods(deps({ off }), { userId: USER, actor: 'user', channel: 'manual' }, { q: 'greek yogurt', limit: 10, sources: ['user'] });
    expect(calls).toBe(0);
    expect(res.external_candidates).toBeUndefined();
  });

  it('degrades to a warning when the external source is offline or rate limited', async () => {
    const off = offWith(async () => {
      throw new Error('getaddrinfo ENOTFOUND search.openfoodfacts.org');
    });
    const usda = new UsdaFdcClient({ apiKey: 'test-key-123456', fetcher: async () => ({ status: 429, json: <T,>() => ({}) as T }) });
    const res = await searchFoods(deps({ off, usda }), { userId: USER, actor: 'user', channel: 'manual' }, { q: 'Stop & Shop chocolate mini croissants', limit: 10 });
    expect(res).toMatchObject({ results: [], match_quality: 'unresolved', offline: true });
    expect(res.external_candidates).toBeUndefined();
    expect(res.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'SOURCE_UNAVAILABLE', message: expect.stringContaining('USDA FoodData Central search is unavailable right now (RATE_LIMITED)') }),
      expect.objectContaining({ code: 'SOURCE_UNAVAILABLE', message: expect.stringContaining('Open Food Facts search is unavailable right now (UPSTREAM_ERROR)') }),
    ]));
    expect(JSON.stringify(res)).not.toContain('test-key-123456');
  });

  it('maps USDA search hits (with inline per-100 g macros) and redacts nothing sensitive into results', async () => {
    const seen: { url: string; body: string | undefined }[] = [];
    const usda = new UsdaFdcClient({
      apiKey: 'test-key-123456',
      fetcher: async (url, init) => {
        seen.push({ url, body: init.body });
        return {
          status: 200,
          json: <T,>() => ({
            foods: [
              { fdcId: 171304, description: 'Yogurt, Greek, plain, nonfat', dataType: 'SR Legacy', foodNutrients: [{ nutrientNumber: '208', value: 59 }, { nutrientNumber: '203', value: 10.2 }, { nutrientNumber: '205', value: 3.6 }, { nutrientNumber: '204', value: 0.4 }] },
              { fdcId: 999, description: 'Fish, tuna, light, canned in water', dataType: 'SR Legacy', foodNutrients: [] },
            ],
          }) as T,
        };
      },
    });
    const res = await searchFoods(deps({ usda }), { userId: USER, actor: 'user', channel: 'manual' }, { q: 'Dannon Light + Fit 150 kcal Greek yogurt, 15.5 g protein', limit: 10 });
    expect(JSON.parse(seen[0]!.body!)).toMatchObject({ query: 'Dannon Light + Fit Greek yogurt', dataType: ['Foundation', 'SR Legacy', 'Branded'], pageSize: 5 });
    expect(res.external_candidates).toEqual([
      expect.objectContaining({
        source: 'usda', external_id: '171304', license: 'cc0', match_quality: 'generic_fallback', missing_brand_or_product: true,
        per_100g: { energy_kcal: 59, protein_g: 10.2, carbohydrate_g: 3.6, fat_g: 0.4 }, untrusted_text: false,
      }),
    ]);
    expect(JSON.stringify(res)).not.toContain('test-key-123456');
  });
});

describe('OpenFoodFactsClient.searchFoods', () => {
  it('fails fast on its own search rate limit instead of sleeping', async () => {
    const off = new OpenFoodFactsClient({
      userAgent: 'CadenceTest/1.0 (test@cadence.invalid)', searchesPerMinute: 1,
      fetcher: async () => ({ status: 200, json: <T,>() => ({ hits: [] }) as T }),
    });
    await expect(off.searchFoods('yogurt')).resolves.toEqual([]);
    await expect(off.searchFoods('yogurt')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
  });

  it('rejects empty queries without network', async () => {
    const off = offWith(async () => {
      throw new Error('should not be called');
    });
    await expect(off.searchFoods('   ')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('damerauLevenshtein (optimal string alignment)', () => {
  it.each([
    ['', '', 0],
    ['', 'abc', 3],
    ['abc', '', 3],
    ['abc', 'abc', 0],
    ['egsg', 'eggs', 1], // one adjacent transposition
    ['yogrt', 'yogurt', 1], // one insertion
    ['chiken', 'chicken', 1],
    ['bananna', 'banana', 1], // one deletion
    ['kitten', 'sitting', 3],
    ['ca', 'abc', 3], // OSA (not unrestricted DL): no edits inside a transposed pair
  ] as const)('%s ↔ %s = %i', (a, b, d) => {
    expect(damerauLevenshtein(a, b)).toBe(d);
  });

  it('is symmetric', () => {
    for (const [a, b] of [['oats', 'oast'], ['protein', 'protien'], ['rice', 'ricotta']] as const) {
      expect(damerauLevenshtein(a, b)).toBe(damerauLevenshtein(b, a));
    }
  });
});

describe('stemming, irregular plurals and spelling synonyms', () => {
  it.each([
    ['eggs', 'egg'],
    ['berries', 'berry'],
    ['tomatoes', 'tomato'],
    ['dishes', 'dish'],
    ['glass', 'glass'], // -ss is not a plural
    ['bus', 'bus'], // too short to strip
    ['loaves', 'loaf'],
    ['leaves', 'leaf'],
    ['halves', 'half'],
    ['yoghurt', 'yogurt'],
    ['yoghurts', 'yogurt'], // plural first, then the spelling synonym
    ['prawns', 'shrimp'],
    ['courgette', 'zucchini'],
    ['oatmeal', 'oat'],
    ['doughnut', 'donut'],
  ] as const)('%s → %s', (token, expected) => {
    expect(stem(token)).toBe(expected);
  });

  it('treats spelling variants as exact token matches', () => {
    expect(tokenMatchStrength('yoghurt', 'yogurt')).toBe(1);
    expect(tokenMatchStrength('aubergine', 'eggplant')).toBe(1);
    // Exactness is literal-token based; a spelling variant is a strong (auto-resolvable) match, never a substitute.
    expect(classifyFoodMatch(analyzeFoodQuery('greek yoghurt'), { name: 'Greek yogurt', brand: null })).toMatchObject({ match_quality: 'strong', missing_brand_or_product: false });
  });
});

describe('tokenMatchStrength (typo tolerance with guard rails)', () => {
  it('scores live-typing prefixes below exact matches', () => {
    const s = tokenMatchStrength('chi', 'chicken');
    expect(s).toBeGreaterThan(0.72);
    expect(s).toBeLessThan(1);
    expect(tokenMatchStrength('croissant', 'croissants')).toBe(1);
  });

  it('accepts single-edit typos on 5+ letter words', () => {
    expect(tokenMatchStrength('yogrt', 'yogurt')).toBeCloseTo(0.74, 5);
    expect(tokenMatchStrength('chiken', 'chicken')).toBeCloseTo(0.74, 5);
    expect(tokenMatchStrength('bananna', 'banana')).toBeCloseTo(0.74, 5);
  });

  it('never swaps distinct 4-letter foods (rice ≠ race, tuna ≠ tofu, oats ≠ oils)', () => {
    expect(tokenMatchStrength('rice', 'race')).toBe(0);
    expect(tokenMatchStrength('tuna', 'tofu')).toBe(0);
    expect(tokenMatchStrength('oats', 'oils')).toBe(0);
    expect(tokenMatchStrength('pear', 'peas')).toBe(0);
  });

  it('allows a 4-letter anagram only for a single adjacent transposition', () => {
    expect(tokenMatchStrength('egsg', 'eggs')).toBe(0); // stems differ in length after plural stripping (egsg vs egg)
    expect(tokenMatchStrength('ocrn', 'corn')).toBe(0.72);
    expect(tokenMatchStrength('lmie', 'lime')).toBe(0.72);
  });

  it('returns 0 for empty tokens', () => {
    expect(tokenMatchStrength('', 'egg')).toBe(0);
  });
});

describe('analyzeFoodQuery: quantities, units and shorthand', () => {
  it.each([
    ['2 cups oats', 'oats', ['oats']],
    ['150g chicken breast', 'chicken breast', ['chicken', 'breast']],
    ['150 grams chicken breast', 'chicken breast', ['chicken', 'breast']],
    ['3 slices of bread', 'bread', ['bread']],
    ['1.5 lbs ground beef', 'ground beef', ['ground', 'beef']],
    ['2 eggs', 'eggs', ['eggs']],
    ['oj 250 ml', 'orange juice', ['juice']],
    ['evoo', 'olive oil', ['olive', 'oil']],
    ['pb sandwich', 'peanut butter sandwich', ['butter', 'sandwich']],
    ['greek yogurt 150 kcal 15g protein', 'greek yogurt', ['greek', 'yogurt']],
  ] as const)('%s → clean %j', (query, clean, head) => {
    const a = analyzeFoodQuery(query);
    expect(a.cleanQuery).toBe(clean);
    expect(a.head).toEqual(head);
  });

  it('preserves fat-percentage specs (2%, 0%) while stripping plain quantities', () => {
    expect(analyzeFoodQuery('2% milk')).toMatchObject({ normalized: '2 pct milk', cleanQuery: '2 pct milk', head: ['milk'] });
    expect(analyzeFoodQuery('0% greek yogurt')).toMatchObject({ cleanQuery: '0 pct greek yogurt', head: ['greek', 'yogurt'], headNoun: 'yogurt' });
    expect(analyzeFoodQuery('milk 2%').cleanQuery).toBe('milk 2 pct');
    expect(analyzeFoodQuery('2 cups 2% milk').cleanQuery).toBe('2 pct milk');
  });

  it('keeps a unit word that is not preceded by a quantity (bar, can, cup are foods/products too)', () => {
    expect(analyzeFoodQuery('protein bar').cleanQuery).toBe('protein bar');
    expect(analyzeFoodQuery('cup noodles').head).toContain('cup');
  });

  it('matches the percentage spec exactly when the catalogue name carries it', () => {
    expect(classifyFoodMatch(analyzeFoodQuery('2% milk'), { name: 'Milk 2%', brand: null })).toMatchObject({ match_quality: 'exact' });
    expect(classifyFoodMatch(analyzeFoodQuery('2% milk'), { name: 'Milk, whole', brand: null })?.match_quality).not.toBe('exact');
    expect(classifyFoodMatch(analyzeFoodQuery('2 cups oats'), { name: 'Oats', brand: null })).toMatchObject({ match_quality: 'exact' });
  });
});

describe('computePersonalHistoryBoost', () => {
  const now = new Date('2026-12-01T12:00:00Z');
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
  const hist = (o: Partial<PersonalHistoryStats> = {}): PersonalHistoryStats => ({
    activeUses: 5, uses7d: 2, uses30d: 5, slotUses: 0, lastLoggedAt: now, lastGrams: 150, typicalGrams: 140, ...o,
  });

  it('is zero without active history', () => {
    expect(computePersonalHistoryBoost(null, { now })).toBe(0);
    expect(computePersonalHistoryBoost(undefined, { now })).toBe(0);
    expect(computePersonalHistoryBoost(hist({ activeUses: 0 }), { now })).toBe(0);
  });

  it('decays with recency (14-day half-life on the recency component)', () => {
    const fresh = computePersonalHistoryBoost(hist(), { now });
    const twoWeeks = computePersonalHistoryBoost(hist({ lastLoggedAt: daysAgo(14) }), { now });
    const twoMonths = computePersonalHistoryBoost(hist({ lastLoggedAt: daysAgo(60) }), { now });
    expect(fresh).toBeGreaterThan(twoWeeks);
    expect(twoWeeks).toBeGreaterThan(twoMonths);
    expect(fresh - twoWeeks).toBeCloseTo(0.05, 3); // 0.1 × (1 − ½)
  });

  it('clamps future timestamps to "now" instead of over-boosting', () => {
    expect(computePersonalHistoryBoost(hist({ lastLoggedAt: new Date(now.getTime() + 5 * 86_400_000) }), { now })).toBe(
      computePersonalHistoryBoost(hist(), { now }),
    );
  });

  it('grows logarithmically with frequency and habit, and is capped at 0.26', () => {
    const once = computePersonalHistoryBoost(hist({ activeUses: 1, uses7d: 1, uses30d: 1 }), { now });
    const often = computePersonalHistoryBoost(hist({ activeUses: 25, uses7d: 7, uses30d: 25 }), { now });
    const always = computePersonalHistoryBoost(hist({ activeUses: 1000, uses7d: 1000, uses30d: 1000, slotUses: 1000 }), { now, mealSlot: 'breakfast' });
    expect(often).toBeGreaterThan(once);
    expect(often - once).toBeLessThan(0.2);
    expect(always).toBe(0.26);
  });

  it('adds meal-slot affinity only when a slot is requested', () => {
    const slotted = hist({ slotUses: 5 });
    expect(computePersonalHistoryBoost(slotted, { now, mealSlot: 'breakfast' })).toBeGreaterThan(computePersonalHistoryBoost(slotted, { now }));
    expect(computePersonalHistoryBoost(hist({ slotUses: 0 }), { now, mealSlot: 'breakfast' })).toBe(computePersonalHistoryBoost(hist(), { now }));
  });
});

describe('scoreFoodCandidate ranking (typos, prep state, history)', () => {
  type ScoredFood = Parameters<typeof scoreFoodCandidate>[0]['food'];
  const now = new Date('2026-12-01T12:00:00Z');
  const F = (name: string, o: Partial<ScoredFood> = {}): ScoredFood => ({
    name, brand: null, kind: 'generic', preparationState: 'unspecified', verification: 'authoritative', completenessPct: 90, ...o,
  });
  const rank = (query: string, foods: ScoredFood[], opts: { prep?: 'cooked' | 'raw' | null; history?: Record<string, PersonalHistoryStats> } = {}) => {
    const analysis = analyzeFoodQuery(query);
    return foods
      .flatMap((food) => {
        const match = classifyFoodMatch(analysis, food);
        if (!match) return [];
        const score = scoreFoodCandidate({ analysis, food, match, wantedPrepState: opts.prep ?? null, history: opts.history?.[food.name] ?? null, now });
        return [{ name: food.name, quality: match.match_quality, score }];
      })
      .sort((a, b) => b.score - a.score);
  };

  it('ranks the typo-corrected food first and keeps unrelated words out', () => {
    const r = rank('chiken breast', [F('Chickpeas'), F('Chicken thigh'), F('Chicken breast, roasted', { preparationState: 'cooked' })]);
    expect(r[0]).toMatchObject({ name: 'Chicken breast, roasted', quality: 'strong' });
    expect(r.find((x) => x.name === 'Chickpeas')?.quality ?? 'rejected').not.toMatch(/exact|strong/);
  });

  it('prefers the cooked/roasted form when the query says cooked or roasted', () => {
    const foods = [F('Rice, white, raw', { preparationState: 'raw' }), F('Rice, white, cooked', { preparationState: 'cooked' })];
    expect(rank('cooked rice', foods, { prep: 'cooked' })[0]!.name).toBe('Rice, white, cooked');
    const chicken = [F('Chicken breast, raw', { preparationState: 'raw' }), F('Chicken breast, roasted', { preparationState: 'cooked' })];
    expect(rank('roasted chicken breast', chicken, { prep: 'cooked' })[0]!.name).toBe('Chicken breast, roasted');
    expect(rank('raw chicken breast', chicken, { prep: 'raw' })[0]!.name).toBe('Chicken breast, raw');
  });

  it('lets personal history break ties between equally good matches', () => {
    const foods = [F('Yogurt, plain'), F('Yoghurt, greek')];
    const history = { 'Yoghurt, greek': { activeUses: 12, uses7d: 4, uses30d: 10, slotUses: 6, lastLoggedAt: now, lastGrams: 170, typicalGrams: 170 } };
    expect(rank('yogrt', foods)[0]!.score).toBe(rank('yogrt', foods)[1]!.score);
    expect(rank('yogrt', foods, { history })[0]!.name).toBe('Yoghurt, greek');
  });

  it('never lifts a non-strong match over the auto-resolution threshold, even with heavy history', () => {
    const analysis = analyzeFoodQuery('chocolate mini croissants');
    const food = F('Croissant, butter');
    const match = classifyFoodMatch(analysis, food)!;
    expect(match.match_quality).toBe('generic_fallback');
    const heavy = { activeUses: 500, uses7d: 50, uses30d: 200, slotUses: 500, lastLoggedAt: now, lastGrams: 60, typicalGrams: 60 };
    expect(scoreFoodCandidate({ analysis, food, match, history: heavy, mealSlot: 'breakfast', now })).toBeLessThanOrEqual(0.44);
  });

  it('floors exact matches at 0.9 and caps token-overlap fallbacks at 0.44', () => {
    const analysis = analyzeFoodQuery('oats');
    const food = F('Oats');
    const match = classifyFoodMatch(analysis, food)!;
    expect(scoreFoodCandidate({ analysis, food, match, now })).toBeGreaterThanOrEqual(0.9);
    expect(scoreFoodCandidate({ analysis, food, match: { match_quality: 'strong', missing_brand_or_product: false }, method: 'token_overlap', pgScore: 1, pgTs: true, now })).toBeLessThanOrEqual(0.44);
  });
});

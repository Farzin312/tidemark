/**
 * Food search precision (no database): Unicode normalisation, head-noun vs qualifier separation, match-quality
 * levels, honest empty/partial totals and fail-soft external catalogue candidates.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { OpenFoodFactsClient, UsdaFdcClient, type HttpFetcher } from '@cadence/food-sources';
import type { AppDeps } from '../core';
import { aggregateTotals, markUnresolved, normalizeFoodText } from '../services/food-core';
import { analyzeFoodQuery, classifyAliasMatch, classifyFoodMatch, clearExternalFoodCache, searchFoods } from '../services/foods';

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
  products: [
    { code: '0036632070110', product_name: 'Light + Fit Greek Nonfat Yogurt Vanilla', brands: 'Dannon', nutriments: { 'energy-kcal_100g': 53, proteins_100g: 9.4, carbohydrates_100g: 4.7, fat_100g: 0 } },
    { code: '0048000000019', product_name: 'Chunk Light Tuna in Water', brands: 'StarKist', nutriments: { 'energy-kcal_100g': 90 } },
    { code: 'not-a-code', product_name: 'Broken' },
  ],
};

afterEach(() => clearExternalFoodCache());

describe('external catalogue fallback', () => {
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
    expect(urls[0]).toMatch(/^https:\/\/world\.openfoodfacts\.org\/cgi\/search\.pl\?search_terms=Dannon%20Light%20%2B%20Fit%20Greek%20yogurt&/);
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
      throw new Error('getaddrinfo ENOTFOUND world.openfoodfacts.org');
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
    const res = await searchFoods(deps({ usda }), { userId: USER, actor: 'user', channel: 'manual' }, { q: 'Dannon Light + Fit Greek yogurt', limit: 10 });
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
      fetcher: async () => ({ status: 200, json: <T,>() => ({ products: [] }) as T }),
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

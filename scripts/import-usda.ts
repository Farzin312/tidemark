import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { parseArgs } from 'node:util';
import { createPool, ScopedDb, type SystemTx } from '@cadence/db';

const usage = 'Usage: npx tsx scripts/import-usda.ts --file <path> [--dry-run] [--limit N]';
type Nutrient = { nutrient: { id?: number; number?: string; unitName?: string }; amount?: number | null };
type Portion = { amount?: number; gramWeight?: number; modifier?: string; portionDescription?: string; measureUnit?: { name?: string } };
type Food = { fdcId: number; description: string; dataType: string; publicationDate?: string; foodNutrients: Nutrient[]; foodPortions?: Portion[] };

// Official SR exports exceed the maximum size of a single JavaScript string.
// Frame just the top-level food objects. JSON.parse validates each complete record.
async function* foods(file: string): AsyncGenerator<Food> {
  let state: 'header' | 'first' | 'food' | 'separator' | 'footer' = 'header';
  let buffer = '', suffix = '', wrapped = false, depth = 0, quoted = false, escaped = false;
  let collectionType: string | undefined;
  const stream = file === '/dev/stdin' || file === '-' ? process.stdin.setEncoding('utf8') : createReadStream(file, { encoding: 'utf8' });
  for await (const chunk of stream) {
    let start = 0;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk[i]!;
      if (state === 'header') {
        buffer += ch;
        if (buffer.length > 1024) throw new Error('Expected a USDA JSON array');
        if (ch !== '[') continue;
        const header = buffer.trim();
        wrapped = header !== '[';
        if (wrapped && !/^\{\s*"(SRLegacyFoods|FoundationFoods)"\s*:\s*\[$/.test(header)) throw new Error('Unsupported USDA export');
        if (wrapped) collectionType = header.includes('FoundationFoods') ? 'Foundation' : 'SR Legacy';
        buffer = '';
        state = 'first';
      } else if (depth) {
        if (escaped) escaped = false;
        else if (quoted && ch === '\\') escaped = true;
        else if (ch === '"') quoted = !quoted;
        else if (!quoted && ch === '{') depth++;
        else if (!quoted && ch === '}') {
          if (--depth === 0) {
            buffer += chunk.slice(start, i + 1);
            const food = JSON.parse(buffer) as Food;
            if (collectionType && food.dataType && food.dataType !== collectionType) throw new Error('Food data type conflicts with export collection');
            if (collectionType && !food.dataType) food.dataType = collectionType;
            yield food;
            buffer = '';
            state = 'separator';
          }
        }
      } else if (/\s/.test(ch)) continue;
      else if (state === 'footer') {
        suffix += ch;
        if (suffix !== '}' || !wrapped) throw new Error('Unexpected data after food array');
      } else if (ch === ']' && (state === 'first' || state === 'separator')) state = 'footer';
      else if (ch === ',' && state === 'separator') state = 'food';
      else if (ch === '{' && (state === 'first' || state === 'food')) {
        depth = 1;
        start = i;
      } else throw new Error('Malformed USDA food array');
    }
    if (depth) {
      buffer += chunk.slice(start);
      if (buffer.length > 32 * 1024 * 1024) throw new Error('Food record exceeds 32 MiB');
    }
  }
  if (state !== 'footer' || suffix !== (wrapped ? '}' : '')) throw new Error('Incomplete USDA export');
}

// Legacy nutrient numbers and modern FDC nutrient IDs both occur in download formats.
const coreFields = [
  ['protein_g', '203', 1003], ['fat_g', '204', 1004], ['saturated_fat_g', '606', 1258],
  ['trans_fat_g', '605', 1257], ['carbohydrate_g', '205', 1005], ['fiber_g', '291', 1079],
  ['sugars_g', '269', 2000], ['added_sugars_g', '539', 1235], ['sodium_mg', '307', 1093],
  ['cholesterol_mg', '601', 1253], ['potassium_mg', '306', 1092], ['alcohol_g', '221', 1018],
] as const;
const energies = [['208', 1008, 'reported'], ['958', 2048, 'atwater_specific'], ['957', 2047, 'atwater_general']] as const;
const microNames: Record<string, string> = {
  '301': 'calcium', '303': 'iron', '304': 'magnesium', '305': 'phosphorus', '309': 'zinc', '401': 'vitamin_c',
  '328': 'vitamin_d', '320': 'vitamin_a_rae', '323': 'vitamin_e', '430': 'vitamin_k', '415': 'vitamin_b6',
  '418': 'vitamin_b12', '435': 'folate_dfe', '421': 'choline',
};
const amount = (n: unknown) => typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n * 10000) / 10000 : null;
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim();

function normalize(raw: Food) {
  const source = raw.dataType === 'SR Legacy' ? 'usda_sr_legacy' : raw.dataType === 'Foundation' ? 'usda_foundation' : null;
  if (!source || !Number.isSafeInteger(raw.fdcId) || raw.fdcId <= 0 || !raw.description?.trim() || !Array.isArray(raw.foodNutrients)) {
    throw new Error('Expected FDC ID, description, nutrients and Foundation or SR Legacy data type');
  }
  const name = clean(raw.description).slice(0, 300);
  const byNumber = new Map(raw.foodNutrients.map(n => [String(n.nutrient.number), n]));
  const byId = new Map(raw.foodNutrients.map(n => [n.nutrient.id, n]));
  const read = (number: string, id: number, unit: string) => {
    const n = byNumber.get(number) ?? byId.get(id);
    if (n?.nutrient.unitName && n.nutrient.unitName.toLowerCase() !== unit) return null;
    return amount(n?.amount);
  };
  const core: Record<string, number | null> = { energy_kcal: null };
  let energyDerivation: string | null = null;
  for (const [number, id, derivation] of energies) {
    core.energy_kcal = read(number, id, 'kcal');
    if (core.energy_kcal !== null && core.energy_kcal <= 902) { energyDerivation = derivation; break; }
    core.energy_kcal = null;
  }
  for (const [key, number, id] of coreFields) core[key] = read(number, id, key.endsWith('_mg') ? 'mg' : 'g');
  const excluded: string[] = [];
  function drop(key: string) {
    if (core[key] != null) { excluded.push(key); core[key] = null; }
  }
  const mass = ['fat_g', 'carbohydrate_g', 'protein_g', 'alcohol_g'];
  if (mass.reduce((sum, k) => sum + (core[k] ?? 0), 0) > 100.5000001) {
    for (const k of [...mass, 'saturated_fat_g', 'trans_fat_g', 'sugars_g', 'added_sugars_g']) drop(k);
  }
  for (const [sub, parent] of [['saturated_fat_g', 'fat_g'], ['sugars_g', 'carbohydrate_g'], ['added_sugars_g', 'sugars_g']] as const) {
    const a = core[sub], b = core[parent];
    if (a != null && b != null && a > b + 0.5) drop(sub);
  }
  const micros: Record<string, unknown> = {};
  for (const n of raw.foodNutrients) {
    const num = String(n.nutrient.number ?? '');
    const key = microNames[num];
    if (key) micros[key] = { amount: amount(n.amount), unit: n.nutrient.unitName?.toLowerCase().replace(/[µμ]/g, 'u'), usda_nutrient_nbr: num };
  }
  const missing = Object.keys(core).filter(k => core[k] === null);
  const total = Object.keys(core).length;
  const pct = Math.round(10000 * (total - missing.length) / total) / 100;
  const completeness = { core_known: total - missing.length, core_total: total, core_pct: pct, missing, excluded };
  const portions = [];
  for (const p of raw.foodPortions ?? []) {
    const grams = amount(p.gramWeight), qty = amount(p.amount);
    if (!grams || grams > 10000 || !qty || qty < 0.001 || qty > 99999.999) continue;
    const unit = clean((p.measureUnit?.name === 'undetermined' ? p.modifier : p.measureUnit?.name) || p.modifier || 'serving');
    const label = clean(p.portionDescription || [qty, unit, p.modifier !== unit ? p.modifier : ''].filter(Boolean).join(' ')).slice(0, 120);
    const key = unit.toLowerCase().replace(/[^a-z]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32) || 'serving';
    portions.push({ label, key, qty, grams });
  }
  let published = raw.publicationDate || null;
  if (published && /^\d{1,2}\/\d{1,2}\/\d{4}$/.test(published)) {
    const [m, d, y] = published.split('/');
    published = [y, m!.padStart(2, '0'), d!.padStart(2, '0')].join('-');
  }
  if (published && (!/^\d{4}-\d{2}-\d{2}$/.test(published) || !Number.isFinite(Date.parse(published)) ||
      new Date(published).toISOString().slice(0, 10) !== published)) throw new Error('Invalid USDA publication date');
  const state = /\b(raw)\b/i.test(name) ? 'raw' : /\b(cooked|roasted|boiled|fried|baked|grilled|steamed)\b/i.test(name) ? 'cooked'
    : /\b(dry|dried|uncooked)\b/i.test(name) ? 'dry' : 'unspecified';
  return { name, source, state, published, core, energyDerivation, completeness, micros, portions };
}

async function insert(tx: SystemTx, raw: Food, f: ReturnType<typeof normalize>) {
  // FDC assigns a new FDC ID when it publishes a new food record. Serialize imports of that ID.
  await tx.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', ['cadence:fdc:' + raw.fdcId]);
  const existing = await tx.query('SELECT 1 FROM food_sources WHERE source_type = $1 AND external_id = $2', [f.source, String(raw.fdcId)]);
  if (existing.rowCount) return false;
  const searchText = f.name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const food = await tx.query(`INSERT INTO foods (kind, name, search_text, preparation_state, verification)
    VALUES ('generic', $1, $2, $3, 'authoritative') RETURNING id`, [f.name, searchText, f.state]);
  const foodId = food.rows[0]!.id;
  const provenance = { fdcId: raw.fdcId, dataType: raw.dataType, description: f.name, publicationDate: f.published };
  const source = await tx.query(`INSERT INTO food_sources (food_id, source_type, license, external_id, source_version, source_published_at,
    fetched_at, source_url, attribution_text, raw_payload, raw_payload_sha256)
    VALUES ($1,$2,'cc0',$3,$4,$5,now(),$6,'USDA Agricultural Research Service, FoodData Central. Public domain (CC0 1.0).',$7,$8)
    RETURNING id`, [foodId, f.source, String(raw.fdcId), ['FDC', raw.dataType, f.published].filter(Boolean).join(' '), f.published,
    `https://fdc.nal.usda.gov/food-details/${raw.fdcId}/nutrients`, provenance, createHash('sha256').update(JSON.stringify(raw)).digest()]);
  const sourceId = source.rows[0]!.id;
  await tx.query('UPDATE foods SET primary_source_id = $2 WHERE id = $1', [foodId, sourceId]);
  const keys = Object.keys(f.core); // Fixed column names from coreFields.
  await tx.query(`INSERT INTO food_nutrients (food_id, food_source_id, energy_derivation, micronutrients, completeness_json,
    completeness_core_pct, derivation, ${keys.join(', ')}) VALUES ($1,$2,$3,$4,$5,$6,'analytical',${keys.map((_, i) => '$' + (i + 7)).join(',')})`,
  [foodId, sourceId, f.energyDerivation, f.micros, f.completeness, f.completeness.core_pct, ...keys.map(k => f.core[k])]);
  for (const [i, p] of f.portions.entries()) {
    await tx.query(`INSERT INTO food_portions (food_id, food_source_id, label, unit_key, unit_quantity, gram_weight,
      preparation_state, source, sort_order, is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,'usda',$8,$9)`,
    [foodId, sourceId, p.label, p.key, p.qty, p.grams, f.state, i, i === 0]);
  }
  return true;
}

async function main() {
  const { values } = parseArgs({ options: { file: { type: 'string' }, 'dry-run': { type: 'boolean' },
    limit: { type: 'string' }, help: { type: 'boolean', short: 'h' } } });
  if (values.help) { console.log(usage); return; }
  if (!values.file) throw new Error(usage);
  const limit = values.limit === undefined ? Infinity : Number(values.limit);
  if (values.limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1)) throw new Error('--limit requires a positive integer');
  const pool = values['dry-run'] ? null : createPool({ max: 1, applicationName: 'cadence-usda-import' });
  const db = pool && new ScopedDb(pool);
  const counts = { dry_run: !db, examined: 0, inserted: 0, already_present: 0 };
  try {
    for await (const raw of foods(values.file)) {
      counts.examined++;
      try {
        const food = normalize(raw);
        if (db) {
          if (await db.withSystemTransaction(tx => insert(tx, raw, food))) counts.inserted++;
          else counts.already_present++;
        }
      } catch (err) { throw new Error(`Record ${counts.examined}, FDC ${raw?.fdcId ?? '?'}: ${(err as Error).message}`); }
      if (counts.examined === limit) break;
    }
    console.log(JSON.stringify(counts));
  } finally { await pool?.end(); }
}
main().catch((err: Error) => { console.error(err.message); process.exitCode = 1; });

import { ApiError, errorMessage } from './api';

const nutrientLabels = new Map([
  ['energy_kcal', 'calories'],
  ['protein_g', 'protein'],
  ['carbohydrate_g', 'carbs'],
  ['fat_g', 'fat'],
  ['fiber_g', 'fiber'],
  ['sugars_g', 'sugar'],
  ['added_sugars_g', 'added sugar'],
  ['saturated_fat_g', 'saturated fat'],
  ['trans_fat_g', 'trans fat'],
  ['sodium_mg', 'sodium'],
  ['potassium_mg', 'potassium'],
  ['cholesterol_mg', 'cholesterol'],
  ['calcium_mg', 'calcium'],
  ['iron_mg', 'iron'],
  ['vitamin_d_ug', 'vitamin D'],
  ['vitamin_c_mg', 'vitamin C'],
  ['vitamin_b12_ug', 'vitamin B12'],
  ['caffeine_mg', 'caffeine'],
]);

const nutrientList = new Intl.ListFormat('en-US');

export function humanizeNutrientKey(code: string): string {
  return nutrientLabels.get(code) ?? code.replace(/_(?:g|mg|ug|kcal)$/, '').replaceAll('_', ' ');
}

export function humanizeWarning(warning: { code?: string | null; message: string } | string): string {
  const { code, message } = typeof warning === 'string' ? { message: warning } : warning;
  const text = message.trim();
  const unknown = /^Some items have unknown (.+?); totals are lower bounds\.?$/i.exec(text)
    ?? /^Unknown for some items:\s*(.+?)\s*\(totals are lower bounds\)\.?$/i.exec(text);
  if (unknown?.[1]) {
    const nutrients = unknown[1].split(/,\s*(?:and\s+)?|\s+and\s+/i).map((key) => humanizeNutrientKey(key.trim()));
    return `Some logged items are missing ${nutrientList.format(nutrients)} info, so totals show confirmed minimums.`;
  }

  // Food search uses the same warning code as the Coach fallback.
  if (code === 'SOURCE_UNAVAILABLE' && !/^(?:USDA FoodData Central|Open Food Facts|Barcode)\b/.test(text)) {
    return "Your AI model didn't respond, so Coach handled this offline instead.";
  }
  if (code === 'ASSUMPTION_APPLIED' && !/^Logged .+ servings but the recipe yields /.test(text)) {
    return "Used standard serving sizes where amounts weren't listed.";
  }

  return text
    .replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)*_(?:g|mg|ug|kcal)\b/gi, (key) => humanizeNutrientKey(key.toLowerCase()))
    .replace(/\blower bounds?\b/gi, (phrase) => phrase.toLowerCase().endsWith('s') ? 'confirmed minimums' : 'confirmed minimum')
    .replace(/\s*—\s*/g, ', ');
}

export function humanizeError(error: unknown): string {
  const message = errorMessage(error)
    .trim()
    .replace(/^(?:(?:\[[A-Z][A-Z0-9_]*\]|Invalid input\s*:|body\.)\s*)+/i, '')
    .trim();

  if (error instanceof ApiError) {
    const { status, code } = error;
    if (error.offline) return "You're offline. Your changes weren't sent yet.";
    if (error.unauthenticated) return 'Your session expired. Sign in again to continue.';
    if (status === 403 || code === 'CONSENT_REQUIRED') {
      return message && !/^(?:forbidden|request failed|access denied|permission denied|consent required|insufficient scope)[.!]?$/i.test(message)
        ? message
        : 'Permission is needed before running this.';
    }
    if (status === 409 || code === 'CONFLICT' || code === 'REVISION_CONFLICT') {
      return 'This was updated elsewhere. Refresh to load the latest version.';
    }
    if (status === 429 || code === 'RATE_LIMITED') return "You're moving fast. Wait a few seconds and try again.";
    if (status >= 500 || error.unavailable) return "The server didn't respond right now. Try again in a moment.";
    if (status === 404 || code === 'NOT_FOUND') return "That item couldn't be found. It may have been removed.";
  }
  return message || 'Something went wrong.';
}

/**
 * Untrusted food text sanitiser (02 §7.6). Applied to every third-party string (USDA branded descriptions, Open
 * Food Facts product names/brands/ingredients, label OCR) before it is stored, shown or placed in a model context.
 *
 * Steps: NFC → strip HTML tags (before *and* after entity decoding, so `&lt;script&gt;` cannot re-form a tag) →
 * remove URLs → drop control, zero-width, bidi-override, soft-hyphen and Unicode tag characters → collapse
 * whitespace → cap length by code point (never splitting a surrogate pair).
 *
 * The output is plain display text. It is still *data*: callers keep `is_untrusted_text = true` and never treat it
 * as instructions.
 */

export const FOOD_TEXT_LIMITS = {
  name: 200,
  brand: 120,
  category: 120,
  ingredients: 2000,
  serving: 64,
  generic: 300,
} as const;
export type FoodTextField = keyof typeof FOOD_TEXT_LIMITS;

export interface SanitizeOptions {
  /** Field preset for the length cap (default 'generic' = 300). */
  field?: FoodTextField;
  /** Explicit cap in code points; overrides `field`. */
  maxLength?: number;
  /** Keep URLs (e.g. a source_url column that is validated separately). Default false. */
  keepUrls?: boolean;
}

const TAG_RE = /<\/?[a-zA-Z!?][^<>]*>/g;
const COMMENT_RE = /<!--[\s\S]*?-->/g;
const SCRIPT_STYLE_RE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
const URL_RE = /\b(?:(?:https?|ftp|file|javascript|data|vbscript):\/\/?\S*|www\.\S+|(?:javascript|data|vbscript):\S+)/gi;
// C0 (except tab/newline/CR, handled as whitespace), DEL, C1.
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Zero-width & invisible formatting: ZWSP, ZWNJ, ZWJ, word joiner, invisible operators, BOM, Mongolian vowel separator, soft hyphen.
const INVISIBLE_RE = /[\u200B-\u200D\u2060-\u2064\uFEFF\u180E\u00AD\u034F\u115F\u1160\u3164\uFFA0]/g;
// Bidi controls (Trojan Source): LRM/RLM, embeddings/overrides, isolates, ALM.
const BIDI_RE = /[\u200E\u200F\u202A-\u202E\u2066-\u2069\u061C]/g;
// Unicode tag characters U+E0000–U+E007F (invisible "ASCII smuggling") and variation selectors supplement.
const TAG_CHARS_RE = /[\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', reg: '®', trade: '™', copy: '©',
  eacute: 'é', egrave: 'è', ecirc: 'ê', agrave: 'à', aacute: 'á', ccedil: 'ç', ntilde: 'ñ', ouml: 'ö', uuml: 'ü', auml: 'ä', szlig: 'ß', deg: '°',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (m, body: string) => {
    if (body[0] === '#') {
      const cp = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isInteger(cp) && cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '';
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? m;
  });
}

function stripMarkup(s: string): string {
  return s.replace(SCRIPT_STYLE_RE, ' ').replace(COMMENT_RE, ' ').replace(TAG_RE, ' ');
}

/** Truncate by code points without splitting surrogate pairs. */
export function truncateCodePoints(s: string, max: number): string {
  if (max <= 0) return '';
  const cps = Array.from(s);
  return cps.length <= max ? s : cps.slice(0, max).join('').trimEnd();
}

export function sanitizeFoodText(input: unknown, opts: SanitizeOptions = {}): string {
  if (input === null || input === undefined) return '';
  let s = typeof input === 'string' ? input : typeof input === 'number' || typeof input === 'boolean' ? String(input) : '';
  if (!s) return '';
  const max = opts.maxLength ?? FOOD_TEXT_LIMITS[opts.field ?? 'generic'];
  // Bound work on hostile input before regex passes.
  if (s.length > max * 8 + 1024) s = s.slice(0, max * 8 + 1024);
  s = s.normalize('NFC');
  s = stripMarkup(s);
  s = decodeEntities(s);
  s = stripMarkup(s);
  s = s.replace(/[<>]/g, ' ');
  if (!opts.keepUrls) s = s.replace(URL_RE, ' ');
  s = s.replace(TAG_CHARS_RE, '').replace(INVISIBLE_RE, '').replace(BIDI_RE, '');
  s = s.replace(/[\t\n\r\u2028\u2029\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/g, ' ').replace(CONTROL_RE, '');
  s = s.normalize('NFC').replace(/\s+/g, ' ').trim();
  return truncateCodePoints(s, max);
}

/** Sanitises and returns null for empty results (for nullable columns such as brand_name). */
export function sanitizeOptionalFoodText(input: unknown, opts: SanitizeOptions = {}): string | null {
  const s = sanitizeFoodText(input, opts);
  return s === '' ? null : s;
}

/** Search normalisation used for `foods.search_text` (lower-case, accents stripped, punctuation folded). */
export function normalizeSearchText(input: unknown): string {
  return sanitizeFoodText(input, { maxLength: 400 })
    .normalize('NFKD')
    .replace(/[\u0300-\u036F]/g, '')
    .toLowerCase()
    .replace(/%/g, ' pct ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

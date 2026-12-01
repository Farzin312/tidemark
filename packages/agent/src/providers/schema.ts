function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const STRICT_FORBIDDEN_KEYS = new Set([
  'oneOf',
  'allOf',
  'not',
  'if',
  'then',
  'else',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'default',
  'uniqueItems',
  'minItems',
  'maxItems',
  'propertyNames',
  'const',
  '$schema',
  '$defs',
]);

function cloneSanitized(value: unknown, stripCombinator: boolean): unknown {
  if (Array.isArray(value)) return value.map((item) => cloneSanitized(item, false));
  if (!isPlainObject(value)) return value;

  const hasProperties = isPlainObject(value.properties);
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === '$schema') continue;
    // OpenAI / ChatGPT function parameter validators forbid object-level `oneOf` alongside `properties`.
    // Server-side Zod validation still enforces conditional required combinations cleanly.
    if (k === 'oneOf' && (hasProperties || stripCombinator)) continue;
    out[k] = cloneSanitized(v, k === 'items' || k === 'additionalProperties');
  }
  return out;
}

/**
 * Returns a deep-cloned wire-safe JSON Schema for LLM & MCP tool declarations: strips `$schema` and
 * object-level `oneOf` combinators that OpenAI Chat Completions and ChatGPT MCP importers reject.
 */
export function sanitizeWireToolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  return cloneSanitized(schema, true) as Record<string, unknown>;
}

/**
 * True only when the entire JSON Schema satisfies strict structured tool calling (OpenAI `strict: true`):
 * every object with `properties` sets `additionalProperties: false` and marks every property key `required`,
 * with no JSON-Schema validation/combinator keywords unsupported by strict mode.
 */
export function isStrictCompatibleSchema(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isStrictCompatibleSchema);
  if (!isPlainObject(value)) return true;

  for (const key of Object.keys(value)) {
    if (STRICT_FORBIDDEN_KEYS.has(key)) return false;
  }

  if (isPlainObject(value.properties)) {
    if (value.additionalProperties !== false) return false;
    const required = new Set(Array.isArray(value.required) ? value.required.filter((x): x is string => typeof x === 'string') : []);
    for (const propName of Object.keys(value.properties)) {
      if (!required.has(propName)) return false;
    }
  }

  return Object.values(value).every(isStrictCompatibleSchema);
}

/**
 * JSON Schema 2020-12 descriptors for every tool (04 §5.0): self-contained (no `$ref`), strict objects,
 * ready to publish as MCP `tools/list` entries or as provider tool definitions.
 */
import { z } from 'zod/v4';
import { TOOL_CATALOG_VERSION } from './common';
import { TOOL_NAMES, TOOLS, type ToolAnnotations, type ToolDef, type ToolName } from './tools';
import type { Scope } from './scopes';

export type JsonSchema = Record<string, unknown>;

export interface ToolDescriptor {
  readonly name: ToolName;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
  readonly outputSchema: JsonSchema;
  readonly annotations: ToolAnnotations;
  readonly requiredScopes: readonly Scope[];
  readonly anyOfScopes: readonly Scope[];
  readonly toolCatalogVersion: string;
}

const JSON_SCHEMA_2020_12 = 'https://json-schema.org/draft/2020-12/schema';

export function toJsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  return z.toJSONSchema(schema, { target: 'draft-2020-12', io, reused: 'inline', unrepresentable: 'throw' }) as JsonSchema;
}

function buildDescriptor(tool: ToolDef): ToolDescriptor {
  const inputSchema = toJsonSchema(tool.input, 'input');
  const outputSchema = toJsonSchema(tool.output, 'output');
  inputSchema.$schema = JSON_SCHEMA_2020_12;
  outputSchema.$schema = JSON_SCHEMA_2020_12;
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema,
    outputSchema,
    annotations: tool.annotations,
    requiredScopes: tool.requiredScopes,
    anyOfScopes: tool.anyOfScopes ?? [],
    toolCatalogVersion: TOOL_CATALOG_VERSION,
  };
}

let cache: Readonly<Record<ToolName, ToolDescriptor>> | undefined;

/** All 24 tool descriptors, keyed by name (computed once, then cached). */
export function getToolDescriptors(): Readonly<Record<ToolName, ToolDescriptor>> {
  if (!cache) {
    const out = {} as Record<ToolName, ToolDescriptor>;
    for (const name of TOOL_NAMES) out[name] = buildDescriptor(TOOLS[name] as ToolDef);
    cache = Object.freeze(out);
  }
  return cache;
}

export function listToolDescriptors(): ToolDescriptor[] {
  const d = getToolDescriptors();
  return TOOL_NAMES.map((n) => d[n]);
}

/**
 * Walk a JSON Schema and report problems that break strict tool-use modes:
 * objects without `additionalProperties`, or lingering `$ref`s.
 */
export function auditStrictSchema(schema: unknown, path = '#'): string[] {
  const problems: string[] = [];
  const visit = (node: unknown, p: string): void => {
    if (Array.isArray(node)) {
      node.forEach((n, i) => visit(n, `${p}/${i}`));
      return;
    }
    if (!node || typeof node !== 'object') return;
    const obj = node as Record<string, unknown>;
    if ('$ref' in obj) problems.push(`${p}: $ref present`);
    if (obj.type === 'object' && !('additionalProperties' in obj)) {
      problems.push(`${p}: object without additionalProperties`);
    }
    for (const [k, v] of Object.entries(obj)) {
      if (k === 'default' || k === 'const' || k === 'examples' || k === 'enum') continue;
      visit(v, `${p}/${k}`);
    }
  };
  visit(schema, path);
  return problems;
}

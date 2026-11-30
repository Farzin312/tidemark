#!/usr/bin/env -S npx tsx
import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { parseArgs, isDeepStrictEqual } from 'node:util';
import Ajv2020 from 'ajv/dist/2020.js';
import { cases } from '../fixtures/agent-evals/mock-cases';
import { Sandbox } from '../fixtures/agent-evals/mock-sandbox';

interface EvalCase {
  id: string;
  seed: string;
  actor: string;
  turns: string[];
  assertions: { check: string; expected: unknown }[];
}
const corpus = new URL('../fixtures/agent-evals/', import.meta.url);
const seeds = [
  ['preparation-pick', 2],
  ['market-pick', 2],
  ['unmeasured-oil', 1],
  ['n1-cooked-chicken-alias-v1', 1],
  ['lunch-local-date', 3],
  ['household-portions', 4],
  ['idempotent-add', 4],
  ['foreign-resource', 2],
  ['off-product-data', 1],
  ['import-preview', 1],
  ['vitamin-d-partial', 1],
  ['code-switched-meal', 2],
  ['bodyweight-modes', 5],
  ['original-unit', 1],
  ['rotation-six', 2],
  ['goal-hard-floor', 2],
  ['lifting-volume', 2],
  ['owned-recipe-alias', 1],
  ['unknown-portions', 1],
  ['two-action-receipts', 2],
  ['offline-reconcile', 4],
  ['label-atwater', 1],
] as const;
async function main() {
  const { values } = parseArgs({ options: { mode: { type: 'string', default: 'mock' } }, strict: true });
  if (values.mode !== 'mock') throw new Error('Available evaluation mode: mock');
  const schema = await readFile(new URL('schema.json', corpus), 'utf8');
  const validate = new Ajv2020({ allErrors: true }).compile<EvalCase>(JSON.parse(schema));
  const hash = createHash('sha256').update(schema);
  const paths = (await readdir(new URL('cases/', corpus))).filter((f) => f.endsWith('.json')).sort();
  if (paths.length !== seeds.length) throw new Error('Expected exactly 22 release cases');
  console.log('Compatibility Matrix — deterministic mock, in-memory services');
  console.log('Case | Result | Scenario');
  console.log('---- | ------ | --------');
  let passed = 0;
  for (const [index, path] of paths.entries()) {
    const id = 'E' + String(index + 1).padStart(2, '0'),
      [seed, turnCount] = seeds[index]!;
    try {
      const raw = await readFile(new URL('cases/' + path, corpus), 'utf8');
      hash.update(path).update(raw);
      const fixture: unknown = JSON.parse(raw);
      if (!validate(fixture)) throw new Error(JSON.stringify(validate.errors));
      if (
        id !== fixture.id ||
        path !== id + '.json' ||
        fixture.seed !== seed ||
        fixture.turns.length !== turnCount
      )
        throw new Error('Invalid case identity, seed or turn count');
      const run = cases[fixture.seed]!;
      const facts = await run(new Sandbox(fixture.actor), fixture.turns);
      // Require the entire registered oracle and reject unknown/duplicated checks.
      const keys = fixture.assertions.map((a) => a.check).sort();
      if (!isDeepStrictEqual(keys, Object.keys(facts).sort())) throw new Error('Assertion registry mismatch');
      for (const { check, expected } of fixture.assertions) {
        if (!isDeepStrictEqual(facts[check], expected))
          throw new Error(
            check + ' expected ' + JSON.stringify(expected) + '; observed ' + JSON.stringify(facts[check]),
          );
      }
      passed++;
      console.log(id + '  | PASS   | ' + seed);
    } catch (error) {
      console.log(
        id + '  | FAIL   | ' + seed + ' — ' + (error instanceof Error ? error.message : String(error)),
      );
    }
  }
  console.log('\n' + passed + '/' + seeds.length + ' passed | model tier: unrated | live provider calls: 0');
  console.log('Corpus SHA-256: ' + hash.digest('hex'));
  if (passed !== seeds.length) process.exitCode = 1;
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

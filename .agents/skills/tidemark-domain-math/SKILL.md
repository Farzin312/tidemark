---
name: tidemark-domain-math
description: >-
  Modify or extend deterministic nutrition, recipe yield, body weight trend,
  adaptive TDEE, strength load, rotating schedule, and cardio math inside Tidemark.
---

# Tidemark Deterministic Domain Math

All calculations in `packages/domain/**` are strictly pure TypeScript and deterministic. Models and SQL queries never perform nutrition, training, or TDEE math independently.

## Core Mathematical Invariants
1. **Explicit `null` for Unknown Nutrients:** Missing micronutrient or macronutrient values are ALWAYS `null`, NEVER coerced to `0`. Totals sum known quantities and surface coverage counts (`known_count / unknown_count`) so the UI renders honest `—` and `≥` markers.
2. **Three-State Conversion & Moisture-Loss Recipe Yield:** Recipes preserve raw ingredient weights against measured cooked yield (`total_cooked_weight_g / sum_raw_g`) when scaling per-100g or per-serving snapshots. Meal item revisions allow cooked↔raw basis switching by recomputing against the resolved food's canonical `per_100g` map.
3. **2-State Kalman Filter + EWMA + Damped Adaptive TDEE (`packages/domain/src/body/`):**
   - Scale weight tracks both a raw daily series and a smoothed 2-state Kalman trend with uncertainty bounds (isolating acute sodium/glycogen spikes).
   - Adaptive TDEE derives slope from the filtered weight trajectory + calorie intake window (`7700 kcal/kg`), applying gating and damping before updating the smoothed estimate.
4. **4 Strength Load Modes & 12-Decimal Conversions (`packages/domain/src/training/`):**
   - Modes match Postgres constraints: `external` / `weighted`, `bodyweight_only`, `weighted_bodyweight`, and `assisted_bodyweight` (strictly checked against user bodyweight reference).
   - Canonical loads store `lb → kg` at 12 decimals (`1 lb = 0.45359237 kg`; e.g., `25 lb = 11.339809250000 kg`) and compute deterministic effective tonnage and e1RM.

## Worked Reference Oracles (`fixtures/domain/`)
- `N1.json` — Meal scaling + Revision #2 (572.5 kcal oracle).
- `N2.json` — Moisture-loss Turkey Chili yield (327.4390 kcal serving oracle).
- `N3.json` — Micronutrient partial coverage (potassium 420 mg across 2/3 items).
- `T1.json` — Multi-mode training volume (`1476.17484975 kg·rep`) & rotating 6/14 schedule.
- `B1.json` — 56-day body weight filter & damped adaptive TDEE (`2487.2538748 kcal/day`).

## Verification Command
```sh
npx vitest run packages/domain/src/__tests__/fixtures.spec.ts
```
Keep any math change covered by both updated fixtures and `fixtures.spec.ts` (30+ deterministic tests).

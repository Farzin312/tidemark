---
name: tidemark-domain-math
description: >-
  Pure deterministic Tidemark math: nutrition, recipe yield, Kalman/TDEE, load modes, schedules,
  cardio, and the gamification engine. Use when editing packages/domain or fixtures/domain oracles.
  Skip when only rendering results in web UI or wiring app services and MCP tools.
---

# Tidemark Deterministic Domain Math

**Use when:** editing `packages/domain/**` (nutrition, yield, body/TDEE, training load, schedule, cardio, gamification math) or `fixtures/domain/**`.

**Skip when:** the change only renders domain results in the UI (`tidemark-ui-design-system`) or wires them through app services and tools (`tidemark-ai-coach-mcp`).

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

5. **Pure Gamification Engine (`packages/domain/src/gamification/`):** `computeGamificationSummary(input)` (`engine.ts`) is a pure function of daily summaries, goals, body, hydration, streak and milestone inputs; the app layer only gathers rows. Same input, same output — no clocks (`today` is an input), no randomness, no I/O. `GET /api/v1/gamification`, Today's optional `gamification` and MCP `progress_summary` section `gamification` all call it.
   - **XP & levels (`mascot.ts`):** `XP_AWARDS` gives 10 per meal, 80 per completed workout, 50 per PR, 40 per cardio session, 10 per weigh-in day, 15 per longest streak day, 15 per hydration-target day, 75 per earned month-challenge, and medal tier awards of 50 / 100 / 200 / 400. Total XP is the sum of the breakdown. Level `n` starts at `50·n·(n−1)` XP.
   - **Daily quests (`activity.ts`):** Earn 25 XP for logging a meal, 35 for reaching 90% of a configured protein target, 50 for completing a workout or cardio session, 25 for meeting the water target, and 25 for a weigh-in. Three or more completed quests add 50 base XP. Each day's quest and combo XP is multiplied by the streak at that date and rounded. Streak breaks and checklist resets preserve past XP. Multipliers reach 1.1×, 1.25×, 1.5× and 2× at 3, 7, 21 and 60 days.
   - **4 Tide Rings (`activity.ts`):** Fuel (energy) and Protein close at **≥ 90 %** of target (`NUTRITION_TARGET_FRACTION`), Move (workouts + cardio vs `move_sessions`) and Hydrate (ml vs target) at 100 %. A ring with no target has `target: null` and `progress: null` (unknown, never 0) and does not count against the day. Perfect day = all four closed, or every configured ring closed with at least one meal and some water logged; perfect weeks are counted from the calendar.
   - **8 repeatable monthly challenges (`medals.ts`):** `monthly_consistency`, `monthly_iron`, `monthly_protein`, `monthly_pr_hunter`, `monthly_perfect_weeks`, `monthly_hydration`, `monthly_cardio`, and `monthly_volume`. Each reports its next tier threshold, times earned and earned months. Meeting four weekly targets earns Monthly Iron Bronze. Higher tiers use workout counts.
   - **24 tiered medals (`MEDAL_IDS`):** Six each in strength, nutrition, consistency and mastery. Medal tiers progress from locked through bronze, silver, gold and obsidian. Tide Ascendant qualifies at Levels 3, 8, 16 and 32. Goal medals use the best progress reached within each goal's effective dates.
   - **Tide gear (`MASCOT_UNLOCKS`):** 17 kits, accessories and auras unlock at Levels 1, 3, 8, 16 and 32. The catalog and summary use stable item IDs and level requirements.
   - **6-stage body-positive Tide mascot (`MASCOT_STAGES`, `resolveMascotState`):** `rookie` L1 · `steady` L3 · `forged` L8 · `vanguard` L16 · `titan` L32 · `apex` L60, driven by **level only**. Body weight may only colour encouragement (`mood`/`training_stance`, e.g. `strong_bulk` / `lean_mass` when weight rises with strength training or a gain goal); it never changes stage, scores or XP. `strength_score`, `vitality_score` and `goal_momentum` (0–100) come from logged actions and goal milestones. Moods: `idle | celebrating | training | fueling | encouraging | strong_bulk`; stances: `balanced | lean_mass | endurance | consistency`. Captions never shame missed days.

## Worked Reference Oracles (`fixtures/domain/`)
- `N1.json` — Meal scaling + Revision #2 (572.5 kcal oracle).
- `N2.json` — Moisture-loss Turkey Chili yield (327.4390 kcal serving oracle).
- `N3.json` — Micronutrient partial coverage (potassium 420 mg across 2/3 items).
- `T1.json` — Multi-mode training volume (`1476.17484975 kg·rep`) & rotating 6/14 schedule.
- `B1.json` — 56-day body weight filter & damped adaptive TDEE (`2487.2538748 kcal/day`).

## Verification Commands
```sh
npx vitest run packages/domain/src/__tests__/fixtures.spec.ts
npx vitest run packages/domain/src/gamification/__tests__/gamification.spec.ts
```
Keep any math change covered by both updated fixtures and `fixtures.spec.ts` (30+ deterministic tests). Gamification changes need a spec case for the boundary they touch (level edges, the 90 % ring threshold, null targets, month rollover, medal tier thresholds, stage minimum levels).

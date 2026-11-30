-- 0003 — diary (03 §3.3): meal_entries, meal_entry_items, meal_entry_revisions, diary_days (M-03).
-- Composite owner FKs (m-01), immutable snapshot guard (INV-6), 'recent' resolution (M-05).

-- ─────────────────────────────────────────── meal_entries
CREATE TABLE meal_entries (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                 uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  logged_date             date NOT NULL,          -- user's LOCAL calendar day (after day_boundary shift)
  logged_at               timestamptz NOT NULL,   -- instant of consumption (defaults to now; editable)
  user_timezone           text NOT NULL,          -- IANA tz captured at log time
  meal_slot               text NOT NULL,
  title                   text,
  status                  text NOT NULL DEFAULT 'active',
  deleted_at              timestamptz,
  current_revision_number integer NOT NULL DEFAULT 1,
  source_channel          text NOT NULL,
  repeat_of_meal_entry_id uuid,
  client_mutation_id      uuid,
  agent_run_id            uuid,                   -- FK added in 0006
  notes                   text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT me_id_user_uq      UNIQUE (id, user_id),
  CONSTRAINT me_repeat_owner_fk FOREIGN KEY (repeat_of_meal_entry_id, user_id)
      REFERENCES meal_entries(id, user_id) ON DELETE SET NULL (repeat_of_meal_entry_id),
  CONSTRAINT me_client_mut_uq   UNIQUE (user_id, client_mutation_id),
  CONSTRAINT me_slot_chk     CHECK (meal_slot IN ('breakfast','lunch','dinner','snack','pre_workout','post_workout','other')),
  CONSTRAINT me_status_chk   CHECK (status IN ('active','deleted') AND ((status = 'deleted') = (deleted_at IS NOT NULL))),
  CONSTRAINT me_rev_chk      CHECK (current_revision_number >= 1),
  CONSTRAINT me_channel_chk  CHECK (source_channel IN ('manual','agent','mcp')),
  CONSTRAINT me_title_chk    CHECK (title IS NULL OR char_length(title) <= 120),
  CONSTRAINT me_notes_chk    CHECK (notes IS NULL OR char_length(notes) <= 2000),
  -- logged_date must equal the local date of logged_at, or the day before (day_boundary_minutes ≤ 6h)
  CONSTRAINT me_local_date_chk CHECK (
      logged_date IN ((logged_at AT TIME ZONE user_timezone)::date,
                      (logged_at AT TIME ZONE user_timezone)::date - 1))
);
CREATE INDEX me_user_day_idx  ON meal_entries (user_id, logged_date) WHERE status = 'active';
CREATE INDEX me_user_time_idx ON meal_entries (user_id, logged_at DESC);
CREATE TRIGGER me_touch BEFORE UPDATE ON meal_entries FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER me_tz BEFORE INSERT OR UPDATE OF user_timezone ON meal_entries
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');

-- ─────────────────────────────────────────── meal_entry_items
CREATE TABLE meal_entry_items (
  id                        uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                   uuid NOT NULL,
  meal_entry_id             uuid NOT NULL,
  position                  smallint NOT NULL,
  item_kind                 text NOT NULL,
  food_id                   uuid REFERENCES foods(id) ON DELETE NO ACTION,
  recipe_id                 uuid,
  grams                     numeric(9,2) NOT NULL,
  quantity_original         numeric(10,3) NOT NULL,
  unit_original             text NOT NULL,
  portion_id                uuid REFERENCES food_portions(id) ON DELETE SET NULL,
  preparation_state         text NOT NULL,
  resolution_method         text NOT NULL,
  resolution_confidence     numeric(4,3),
  -- Immutable snapshot of per-100g nutrients + lineage AT LOG TIME (see §3.3.1).
  nutrient_snapshot_json    jsonb NOT NULL,
  snapshot_food_nutrient_id uuid REFERENCES food_nutrients(id) ON DELETE SET NULL,
  snapshot_schema_version   smallint NOT NULL DEFAULT 1,
  -- Denormalised totals = snapshot.per_100g × grams / 100 (domain engine). NULL = unknown.
  energy_kcal               numeric(9,2),
  protein_g                 numeric(9,3),
  carbohydrate_g            numeric(9,3),
  fat_g                     numeric(9,3),
  fiber_g                   numeric(9,3),
  status                    text NOT NULL DEFAULT 'active',
  removed_at                timestamptz,
  created_by_revision       integer NOT NULL,
  updated_by_revision       integer NOT NULL,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mei_entry_owner_fk FOREIGN KEY (meal_entry_id, user_id)
      REFERENCES meal_entries(id, user_id) ON DELETE CASCADE,
  CONSTRAINT mei_recipe_owner_fk FOREIGN KEY (recipe_id, user_id)
      REFERENCES recipes(id, user_id) ON DELETE NO ACTION,
  CONSTRAINT mei_kind_chk   CHECK (
        (item_kind = 'food'   AND food_id IS NOT NULL AND recipe_id IS NULL)
     OR (item_kind = 'recipe' AND recipe_id IS NOT NULL)),
  CONSTRAINT mei_grams_chk  CHECK (grams > 0 AND grams <= 5000),
  CONSTRAINT mei_qty_chk    CHECK (quantity_original > 0 AND char_length(unit_original) BETWEEN 1 AND 32),
  CONSTRAINT mei_state_chk  CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT mei_res_chk    CHECK (resolution_method IN ('manual_pick','barcode','user_alias','agent_search','repeat','recent','recipe')),
  CONSTRAINT mei_conf_chk   CHECK (resolution_confidence IS NULL OR resolution_confidence BETWEEN 0 AND 1),
  CONSTRAINT mei_snap_chk   CHECK (jsonb_typeof(nutrient_snapshot_json) = 'object'
                               AND nutrient_snapshot_json ? 'per_100g'
                               AND nutrient_snapshot_json ? 'source'
                               AND nutrient_snapshot_json ? 'engine_version'),
  CONSTRAINT mei_totals_chk CHECK (coalesce(energy_kcal,0) >= 0 AND coalesce(protein_g,0) >= 0
                               AND coalesce(carbohydrate_g,0) >= 0 AND coalesce(fat_g,0) >= 0 AND coalesce(fiber_g,0) >= 0),
  CONSTRAINT mei_status_chk CHECK (status IN ('active','removed') AND ((status = 'removed') = (removed_at IS NOT NULL))),
  CONSTRAINT mei_rev_chk    CHECK (created_by_revision >= 1 AND updated_by_revision >= created_by_revision),
  CONSTRAINT mei_pos_chk    CHECK (position >= 0)
);
CREATE UNIQUE INDEX mei_entry_pos_active_uq ON meal_entry_items (meal_entry_id, position) WHERE status = 'active';
CREATE INDEX mei_user_food_idx  ON meal_entry_items (user_id, food_id, created_at DESC) WHERE status = 'active';
CREATE INDEX mei_entry_idx      ON meal_entry_items (meal_entry_id);
CREATE TRIGGER mei_touch BEFORE UPDATE ON meal_entry_items FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER mei_food_visible BEFORE INSERT OR UPDATE OF food_id ON meal_entry_items
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_food_visible();

-- Snapshot immutability: once written, the snapshot may only change when the resolved food changes
-- (a "swap food" revision). Grams edits re-scale totals from the SAME snapshot.
CREATE OR REPLACE FUNCTION cadence_guard_snapshot() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.nutrient_snapshot_json IS DISTINCT FROM OLD.nutrient_snapshot_json
     AND NEW.food_id IS NOT DISTINCT FROM OLD.food_id
     AND NEW.recipe_id IS NOT DISTINCT FROM OLD.recipe_id THEN
    RAISE EXCEPTION 'nutrient_snapshot_json is immutable unless the resolved food/recipe changes'
      USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER mei_snapshot_guard BEFORE UPDATE OF nutrient_snapshot_json ON meal_entry_items
  FOR EACH ROW EXECUTE FUNCTION cadence_guard_snapshot();

-- ─────────────────────────────────────────── meal_entry_revisions (append-only)
CREATE TABLE meal_entry_revisions (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                 uuid NOT NULL,
  meal_entry_id           uuid NOT NULL,
  revision_number         integer NOT NULL,
  operation               text NOT NULL,
  before_snapshot         jsonb,
  after_snapshot          jsonb NOT NULL,
  diff_json               jsonb NOT NULL DEFAULT '[]',
  reason                  text,
  source_channel          text NOT NULL,
  actor_type              text NOT NULL,
  undo_of_revision_number integer,
  idempotency_key         text,
  agent_run_id            uuid,    -- soft references (append-only table: no SET NULL FKs)
  tool_invocation_id      uuid,
  mcp_client_id           uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT mer_entry_owner_fk FOREIGN KEY (meal_entry_id, user_id)
      REFERENCES meal_entries(id, user_id) ON DELETE CASCADE,
  CONSTRAINT mer_entry_rev_uq UNIQUE (meal_entry_id, revision_number),
  CONSTRAINT mer_rev_chk      CHECK (revision_number >= 1),
  CONSTRAINT mer_op_chk       CHECK (operation IN ('create','update','delete','restore','undo')),
  CONSTRAINT mer_create_chk   CHECK ((operation = 'create') = (before_snapshot IS NULL)
                                 AND (operation <> 'create' OR revision_number = 1)),
  CONSTRAINT mer_undo_chk     CHECK ((operation = 'undo') = (undo_of_revision_number IS NOT NULL)
                                 AND (undo_of_revision_number IS NULL OR undo_of_revision_number < revision_number)),
  CONSTRAINT mer_channel_chk  CHECK (source_channel IN ('manual','agent','mcp')),
  CONSTRAINT mer_actor_chk    CHECK (actor_type IN ('user','agent','mcp_client')),
  CONSTRAINT mer_reason_chk   CHECK (reason IS NULL OR char_length(reason) <= 500),
  CONSTRAINT mer_diff_chk     CHECK (jsonb_typeof(diff_json) = 'array')
);
CREATE INDEX mer_user_time_idx ON meal_entry_revisions (user_id, created_at DESC);
CREATE TRIGGER mer_append_only BEFORE UPDATE OR DELETE ON meal_entry_revisions
  FOR EACH ROW EXECUTE FUNCTION cadence_forbid_mutation();

-- ─────────────────────────────────────────── diary_days (day completeness & TDEE eligibility)
CREATE TABLE diary_days (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  logged_date         date NOT NULL,
  completeness_status text NOT NULL DEFAULT 'unlogged',
  diary_coverage      numeric(4,3),
  source              text NOT NULL DEFAULT 'system',
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT dd_user_date_uq UNIQUE (user_id, logged_date),
  CONSTRAINT dd_status_chk   CHECK (completeness_status IN ('complete','partial','skipped','unlogged')),
  CONSTRAINT dd_coverage_chk CHECK (diary_coverage IS NULL OR diary_coverage BETWEEN 0 AND 1),
  CONSTRAINT dd_source_chk   CHECK (source IN ('user','system')),
  CONSTRAINT dd_notes_chk    CHECK (notes IS NULL OR char_length(notes) <= 300)
);
CREATE INDEX dd_user_status_idx ON diary_days (user_id, logged_date DESC);
CREATE TRIGGER dd_touch BEFORE UPDATE ON diary_days FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

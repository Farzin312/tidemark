-- 0002 — nutrition catalogue (03 §3.2): foods, food_sources, food_nutrients, food_portions, recipes,
-- recipe_ingredients, user_food_aliases. numeric(12,4) nutrients/portions (B-04); label-rounding headroom (M-02);
-- three-state estimated_core_codes (M-04).

-- ─────────────────────────────────────────── foods (canonical catalog)
CREATE TABLE foods (
  id                 uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id            uuid REFERENCES users(id) ON DELETE CASCADE,   -- NULL = instance-global
  kind               text NOT NULL,
  name               text NOT NULL,
  brand_name         text,
  search_text        text NOT NULL,             -- app-normalised: lower, NFKD, accents stripped, units expanded
  preparation_state  text NOT NULL DEFAULT 'unspecified',
  cooking_method     text,
  barcode_gtin       text,
  verification       text NOT NULL DEFAULT 'unverified',
  recipe_id          uuid,                       -- FK added after recipes is created
  primary_source_id  uuid,                       -- FK added after food_sources is created
  merged_into_food_id uuid REFERENCES foods(id) ON DELETE NO ACTION,
  archived_at        timestamptz,
  search_tsv         tsvector GENERATED ALWAYS AS
                       (to_tsvector('simple', coalesce(name,'') || ' ' || coalesce(brand_name,''))) STORED,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT foods_kind_chk   CHECK (kind IN ('generic','branded','recipe','user_custom')),
  CONSTRAINT foods_name_chk   CHECK (char_length(name) BETWEEN 1 AND 300 AND (brand_name IS NULL OR char_length(brand_name) <= 200)),
  CONSTRAINT foods_state_chk  CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT foods_gtin_chk   CHECK (barcode_gtin IS NULL OR barcode_gtin ~ '^[0-9]{8,14}$'),
  CONSTRAINT foods_verif_chk  CHECK (verification IN ('authoritative','label_verified','community','user','unverified')),
  CONSTRAINT foods_owner_chk  CHECK ((kind IN ('user_custom','recipe')) = (user_id IS NOT NULL)),
  CONSTRAINT foods_recipe_chk CHECK ((kind = 'recipe') = (recipe_id IS NOT NULL)),
  CONSTRAINT foods_merge_chk  CHECK (merged_into_food_id IS NULL OR merged_into_food_id <> id)
);
CREATE INDEX foods_search_trgm_idx ON foods USING gin (search_text gin_trgm_ops) WHERE archived_at IS NULL;
CREATE INDEX foods_search_tsv_idx  ON foods USING gin (search_tsv) WHERE archived_at IS NULL;
CREATE INDEX foods_gtin_idx        ON foods (barcode_gtin) WHERE barcode_gtin IS NOT NULL AND archived_at IS NULL;
CREATE INDEX foods_user_idx        ON foods (user_id) WHERE user_id IS NOT NULL;
CREATE TRIGGER foods_touch BEFORE UPDATE ON foods FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── food_sources (lineage + licence)
CREATE TABLE food_sources (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  food_id             uuid NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  user_id             uuid REFERENCES users(id) ON DELETE CASCADE,  -- set for user_entry / label_ocr
  source_type         text NOT NULL,
  license             text NOT NULL,
  derived_from_odbl   boolean NOT NULL DEFAULT false,
  external_id         text,                     -- fdc_id, OFF code (GTIN), etc.
  source_version      text NOT NULL,            -- e.g. 'FDC SR Legacy 2018-04', 'OFF API v2 @2026-11-30T10:12Z'
  source_published_at date,
  fetched_at          timestamptz NOT NULL,
  cache_expires_at    timestamptz,              -- OFF runtime cache TTL
  source_url          text,
  attribution_text    text NOT NULL,
  raw_payload         jsonb,                    -- sanitised; OFF stored only in this per-instance runtime cache
  raw_payload_sha256  bytea,
  is_untrusted_text   boolean NOT NULL DEFAULT false,
  status              text NOT NULL DEFAULT 'active',
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT food_sources_type_chk CHECK (source_type IN (
      'usda_foundation','usda_sr_legacy','usda_fndds','usda_branded',
      'open_food_facts','user_entry','label_ocr','recipe_calculation')),
  CONSTRAINT food_sources_license_chk CHECK (license IN ('cc0','odbl','user')),
  CONSTRAINT food_sources_license_map_chk CHECK (
      CASE
        WHEN source_type LIKE 'usda\_%'           THEN license = 'cc0'
        WHEN source_type = 'open_food_facts'      THEN license = 'odbl'
        ELSE                                           license = 'user'
      END),
  CONSTRAINT food_sources_odbl_flag_chk CHECK (license <> 'odbl' OR derived_from_odbl = false),
  CONSTRAINT food_sources_user_chk CHECK ((source_type IN ('user_entry','label_ocr','recipe_calculation')) = (user_id IS NOT NULL)),
  CONSTRAINT food_sources_ext_chk  CHECK (source_type IN ('user_entry','label_ocr','recipe_calculation') OR external_id IS NOT NULL),
  CONSTRAINT food_sources_status_chk CHECK (status IN ('active','superseded','withdrawn')),
  CONSTRAINT food_sources_hash_chk CHECK (raw_payload_sha256 IS NULL OR octet_length(raw_payload_sha256) = 32),
  CONSTRAINT food_sources_payload_size_chk CHECK (raw_payload IS NULL OR pg_column_size(raw_payload) <= 262144)
);
CREATE UNIQUE INDEX food_sources_ext_version_uq ON food_sources (source_type, external_id, source_version)
  WHERE external_id IS NOT NULL;
CREATE INDEX food_sources_food_idx    ON food_sources (food_id, status);
CREATE INDEX food_sources_refresh_idx ON food_sources (cache_expires_at) WHERE source_type = 'open_food_facts';

ALTER TABLE foods ADD CONSTRAINT foods_primary_source_fk
  FOREIGN KEY (primary_source_id) REFERENCES food_sources(id) ON DELETE NO ACTION DEFERRABLE INITIALLY DEFERRED;

-- ─────────────────────────────────────────── food_nutrients (versioned per-100g profiles)
CREATE TABLE food_nutrients (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  food_id                 uuid NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  food_source_id          uuid NOT NULL REFERENCES food_sources(id) ON DELETE NO ACTION,
  is_current              boolean NOT NULL DEFAULT true,
  basis                   text NOT NULL DEFAULT 'per_100g',
  density_g_per_ml        numeric(6,4),
  -- Core nutrients (canonical codes; NULL = unknown, never coerced to 0)
  energy_kcal             numeric(12,4),
  energy_derivation       text,
  protein_g               numeric(12,4),
  fat_g                   numeric(12,4),
  saturated_fat_g         numeric(12,4),
  trans_fat_g             numeric(12,4),
  carbohydrate_g          numeric(12,4),
  fiber_g                 numeric(12,4),
  sugars_g                numeric(12,4),
  added_sugars_g          numeric(12,4),
  sodium_mg               numeric(12,4),
  cholesterol_mg          numeric(12,4),
  potassium_mg            numeric(12,4),
  alcohol_g               numeric(12,4),
  estimated_core_codes    text[] NOT NULL DEFAULT '{}',
  -- Extended micronutrients keyed by canonical code: {"vit_c": {"amount": 12.3, "unit": "mg", "state": "known", "usda_nutrient_nbr": "401"}}
  micronutrients          jsonb NOT NULL DEFAULT '{}',
  completeness_json       jsonb NOT NULL,
  completeness_core_pct   numeric(5,2) NOT NULL,
  derivation              text NOT NULL,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fn_basis_chk   CHECK (basis IN ('per_100g','per_100ml')),
  CONSTRAINT fn_density_chk CHECK (basis = 'per_100g' OR density_g_per_ml IS NOT NULL),
  CONSTRAINT fn_density_range_chk CHECK (density_g_per_ml IS NULL OR density_g_per_ml BETWEEN 0.2 AND 3.0),
  CONSTRAINT fn_nonneg_chk  CHECK (
        coalesce(energy_kcal,0) >= 0 AND coalesce(protein_g,0) >= 0 AND coalesce(fat_g,0) >= 0
    AND coalesce(saturated_fat_g,0) >= 0 AND coalesce(trans_fat_g,0) >= 0 AND coalesce(carbohydrate_g,0) >= 0
    AND coalesce(fiber_g,0) >= 0 AND coalesce(sugars_g,0) >= 0 AND coalesce(added_sugars_g,0) >= 0
    AND coalesce(sodium_mg,0) >= 0 AND coalesce(cholesterol_mg,0) >= 0 AND coalesce(potassium_mg,0) >= 0
    AND coalesce(alcohol_g,0) >= 0),
  -- Analytical laboratory rows obey strict physical upper bounds; FDA/OFF rounded label derivations get documented headroom (M-02).
  CONSTRAINT fn_energy_range_chk CHECK (
        energy_kcal IS NULL
     OR (derivation = 'analytical' AND energy_kcal <= 902)
     OR (derivation <> 'analytical' AND energy_kcal <= 960)),
  CONSTRAINT fn_mass_balance_chk CHECK (
        basis <> 'per_100g'
     OR (derivation = 'analytical' AND coalesce(protein_g,0) + coalesce(fat_g,0) + coalesce(carbohydrate_g,0) + coalesce(alcohol_g,0) <= 100.5)
     OR (derivation <> 'analytical' AND coalesce(protein_g,0) + coalesce(fat_g,0) + coalesce(carbohydrate_g,0) + coalesce(alcohol_g,0) <= 115.0)),
  CONSTRAINT fn_est_codes_chk CHECK (estimated_core_codes <@ ARRAY[
      'energy_kcal','protein_g','fat_g','saturated_fat_g','trans_fat_g','carbohydrate_g',
      'fiber_g','sugars_g','added_sugars_g','sodium_mg','cholesterol_mg','potassium_mg','alcohol_g']::text[]),
  CONSTRAINT fn_sub_le_parent_chk CHECK (
        (saturated_fat_g IS NULL OR fat_g IS NULL OR saturated_fat_g <= fat_g + 0.5)
    AND (sugars_g IS NULL OR carbohydrate_g IS NULL OR sugars_g <= carbohydrate_g + 0.5)
    AND (added_sugars_g IS NULL OR sugars_g IS NULL OR added_sugars_g <= sugars_g + 0.5)),
  CONSTRAINT fn_energy_deriv_chk CHECK (energy_derivation IS NULL OR energy_derivation IN
      ('reported','atwater_specific','atwater_general','label','calculated')),
  CONSTRAINT fn_derivation_chk CHECK (derivation IN ('analytical','calculated','label','user','imputed','recipe')),
  CONSTRAINT fn_micros_obj_chk CHECK (jsonb_typeof(micronutrients) = 'object'),
  CONSTRAINT fn_complete_obj_chk CHECK (jsonb_typeof(completeness_json) = 'object'
                                    AND completeness_json ? 'core_known' AND completeness_json ? 'core_total'
                                    AND completeness_json ? 'missing'),
  CONSTRAINT fn_complete_pct_chk CHECK (completeness_core_pct BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX food_nutrients_one_current_uq ON food_nutrients (food_id) WHERE is_current;
CREATE INDEX food_nutrients_source_idx ON food_nutrients (food_source_id);

-- ─────────────────────────────────────────── food_portions
CREATE TABLE food_portions (
  id                uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  food_id           uuid NOT NULL REFERENCES foods(id) ON DELETE CASCADE,
  food_source_id    uuid REFERENCES food_sources(id) ON DELETE SET NULL,
  user_id           uuid REFERENCES users(id) ON DELETE CASCADE,   -- user-defined portion ("my bowl")
  label             text NOT NULL,
  unit_key          text NOT NULL,
  unit_quantity     numeric(8,3) NOT NULL DEFAULT 1,
  gram_weight       numeric(12,4) NOT NULL,
  preparation_state text NOT NULL,
  is_default        boolean NOT NULL DEFAULT false,
  source            text NOT NULL,
  sort_order        smallint NOT NULL DEFAULT 0,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT fp_label_chk  CHECK (char_length(label) BETWEEN 1 AND 120),
  CONSTRAINT fp_unit_chk   CHECK (unit_key ~ '^[a-z_]{1,32}$'),
  CONSTRAINT fp_qty_chk    CHECK (unit_quantity > 0),
  CONSTRAINT fp_grams_chk  CHECK (gram_weight > 0 AND gram_weight <= 10000),
  CONSTRAINT fp_state_chk  CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT fp_source_chk CHECK (source IN ('usda','open_food_facts','label','user','derived')),
  CONSTRAINT fp_user_src_chk CHECK ((source = 'user') = (user_id IS NOT NULL))
);
CREATE INDEX food_portions_food_idx ON food_portions (food_id, sort_order);
CREATE UNIQUE INDEX food_portions_default_uq ON food_portions (food_id) WHERE is_default AND user_id IS NULL;

-- ─────────────────────────────────────────── recipes
CREATE TABLE recipes (
  id                      uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                 uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                    text NOT NULL,
  description             text,
  servings                numeric(6,2) NOT NULL DEFAULT 1,
  total_cooked_weight_g   numeric(9,2),
  yield_basis             text NOT NULL,
  food_id                 uuid UNIQUE REFERENCES foods(id) ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED,
  source_kind             text NOT NULL DEFAULT 'manual',
  source_url              text,
  imported_provenance_json jsonb,
  version                 integer NOT NULL DEFAULT 1,
  archived_at             timestamptz,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recipes_id_user_uq UNIQUE (id, user_id),
  CONSTRAINT recipes_name_chk   CHECK (char_length(name) BETWEEN 1 AND 200),
  CONSTRAINT recipes_serv_chk   CHECK (servings > 0 AND servings <= 1000),
  CONSTRAINT recipes_weight_chk CHECK (total_cooked_weight_g IS NULL OR total_cooked_weight_g > 0),
  CONSTRAINT recipes_yield_chk  CHECK (yield_basis IN ('measured_cooked_weight','sum_of_ingredients','servings_only')
                                   AND ((yield_basis = 'measured_cooked_weight') = (total_cooked_weight_g IS NOT NULL))),
  CONSTRAINT recipes_src_chk    CHECK (source_kind IN ('manual','url_import','agent')
                                   AND (source_kind <> 'url_import' OR source_url IS NOT NULL)),
  CONSTRAINT recipes_version_chk CHECK (version >= 1)
);
CREATE INDEX recipes_user_idx ON recipes (user_id) WHERE archived_at IS NULL;
CREATE TRIGGER recipes_touch BEFORE UPDATE ON recipes FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

ALTER TABLE foods ADD CONSTRAINT foods_recipe_fk
  FOREIGN KEY (recipe_id) REFERENCES recipes(id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED;

-- ─────────────────────────────────────────── recipe_ingredients
CREATE TABLE recipe_ingredients (
  id                uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  recipe_id         uuid NOT NULL,
  user_id           uuid NOT NULL,
  position          smallint NOT NULL,
  food_id           uuid NOT NULL REFERENCES foods(id) ON DELETE NO ACTION,
  grams             numeric(9,2) NOT NULL,
  quantity_original numeric(10,3) NOT NULL,
  unit_original     text NOT NULL,
  portion_id        uuid REFERENCES food_portions(id) ON DELETE SET NULL,
  preparation_state text NOT NULL,
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ri_recipe_owner_fk FOREIGN KEY (recipe_id, user_id) REFERENCES recipes(id, user_id) ON DELETE CASCADE,
  CONSTRAINT ri_position_uq UNIQUE (recipe_id, position),
  CONSTRAINT ri_pos_chk     CHECK (position >= 0),
  CONSTRAINT ri_grams_chk   CHECK (grams > 0 AND grams <= 50000),
  CONSTRAINT ri_qty_chk     CHECK (quantity_original > 0 AND char_length(unit_original) BETWEEN 1 AND 32),
  CONSTRAINT ri_state_chk   CHECK (preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT ri_note_chk    CHECK (note IS NULL OR char_length(note) <= 300)
);
CREATE INDEX recipe_ingredients_food_idx ON recipe_ingredients (food_id);
CREATE TRIGGER recipe_ingredients_touch BEFORE UPDATE ON recipe_ingredients FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── user_food_aliases ("my rice" = cooked jasmine, 180 g)
CREATE TABLE user_food_aliases (
  id                        uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  alias_text                text NOT NULL,
  alias_normalized          text NOT NULL,
  food_id                   uuid NOT NULL REFERENCES foods(id) ON DELETE NO ACTION,
  default_grams             numeric(9,2),
  default_portion_id        uuid REFERENCES food_portions(id) ON DELETE SET NULL,
  default_preparation_state text,
  origin                    text NOT NULL,
  confirmed_at              timestamptz NOT NULL,
  use_count                 integer NOT NULL DEFAULT 0,
  last_used_at              timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ufa_user_alias_uq UNIQUE (user_id, alias_normalized),
  CONSTRAINT ufa_alias_chk     CHECK (char_length(alias_normalized) BETWEEN 1 AND 120 AND alias_normalized = lower(alias_normalized)),
  CONSTRAINT ufa_grams_chk     CHECK (default_grams IS NULL OR (default_grams > 0 AND default_grams <= 5000)),
  CONSTRAINT ufa_state_chk     CHECK (default_preparation_state IS NULL OR default_preparation_state IN ('raw','cooked','dry','as_packaged','prepared','unspecified')),
  CONSTRAINT ufa_origin_chk    CHECK (origin IN ('manual','agent_confirmed','mcp_confirmed')),
  CONSTRAINT ufa_count_chk     CHECK (use_count >= 0)
);
CREATE INDEX ufa_alias_trgm_idx ON user_food_aliases USING gin (alias_normalized gin_trgm_ops);
CREATE TRIGGER ufa_touch BEFORE UPDATE ON user_food_aliases FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── catalogue visibility guard (shared by several tables)
CREATE OR REPLACE FUNCTION cadence_assert_food_visible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE owner uuid;
BEGIN
  IF NEW.food_id IS NULL THEN RETURN NEW; END IF;
  SELECT user_id INTO owner FROM foods WHERE id = NEW.food_id;
  IF owner IS NOT NULL AND owner <> NEW.user_id THEN
    RAISE EXCEPTION 'food % not visible to user %', NEW.food_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ri_food_visible  BEFORE INSERT OR UPDATE OF food_id ON recipe_ingredients
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_food_visible();
CREATE TRIGGER ufa_food_visible BEFORE INSERT OR UPDATE OF food_id ON user_food_aliases
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_food_visible();

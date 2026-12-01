-- 0010 — usernames, Google OIDC subject linking, and shared-catalogue RLS hardening (strictly additive / forward-only).
--
-- 1. users.username (citext, case-insensitive unique, 3–32 chars, ASCII-only via the "C" collation) and
--    users.google_sub (OIDC `sub`, byte-exact "C" collation, unique). Every account keeps at least one identifier.
-- 2. P1 RLS fix: 0008 gave the shared catalogues (global rows have user_id IS NULL) one `FOR ALL` policy whose USING
--    clause made global rows visible — and USING also governs DELETE, so any tenant running as cadence_app could
--    delete instance-global foods/exercises. Reads stay shared; INSERT/UPDATE/DELETE are now limited to the caller's
--    own rows. model_connections (instance-wide rows have user_id IS NULL) had the identical policy and is fixed too.
-- 3. Visibility triggers check FOUND: under RLS a parent row owned by another tenant is invisible, and the previous
--    `SELECT user_id INTO owner` left owner NULL — indistinguishable from a global parent. An invisible parent is now
--    rejected with 42501 instead of being treated as global.

-- ─────────────────────────────────────────── users: username + google_sub
ALTER TABLE users ADD COLUMN username citext;
ALTER TABLE users ADD COLUMN google_sub text COLLATE "C";

ALTER TABLE users ADD CONSTRAINT users_username_uq UNIQUE (username);
ALTER TABLE users ADD CONSTRAINT users_username_chk
  CHECK (username IS NULL OR (username::text COLLATE "C") ~ '^[a-zA-Z0-9][a-zA-Z0-9._-]{2,31}$');
ALTER TABLE users ADD CONSTRAINT users_google_sub_uq UNIQUE (google_sub);
ALTER TABLE users ADD CONSTRAINT users_google_sub_chk
  CHECK (google_sub IS NULL OR char_length(google_sub) BETWEEN 1 AND 255);
ALTER TABLE users ADD CONSTRAINT users_identifier_chk CHECK (email IS NOT NULL OR username IS NOT NULL) NOT VALID;

-- ─────────────────────────────────────────── shared catalogues: split read vs write policies
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['foods','food_sources','food_portions','exercises','exercise_variants','model_connections'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', t || '_visible', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (user_id IS NULL OR user_id = cadence_current_user_id())',
      t || '_select', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR INSERT WITH CHECK (user_id = cadence_current_user_id())',
      t || '_insert', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR UPDATE USING (user_id = cadence_current_user_id()) WITH CHECK (user_id = cadence_current_user_id())',
      t || '_update', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR DELETE USING (user_id = cadence_current_user_id())',
      t || '_delete', t);
  END LOOP;
END $$;

-- food_nutrients has no user_id: reads follow a visible parent food, writes require an owned parent food.
DROP POLICY IF EXISTS food_nutrients_visible ON food_nutrients;
CREATE POLICY food_nutrients_select ON food_nutrients FOR SELECT
  USING (EXISTS (SELECT 1 FROM foods f WHERE f.id = food_nutrients.food_id
                  AND (f.user_id IS NULL OR f.user_id = cadence_current_user_id())));
CREATE POLICY food_nutrients_insert ON food_nutrients FOR INSERT
  WITH CHECK (EXISTS (SELECT 1 FROM foods f WHERE f.id = food_nutrients.food_id
                       AND f.user_id = cadence_current_user_id()));
CREATE POLICY food_nutrients_update ON food_nutrients FOR UPDATE
  USING (EXISTS (SELECT 1 FROM foods f WHERE f.id = food_nutrients.food_id
                  AND f.user_id = cadence_current_user_id()))
  WITH CHECK (EXISTS (SELECT 1 FROM foods f WHERE f.id = food_nutrients.food_id
                       AND f.user_id = cadence_current_user_id()));
CREATE POLICY food_nutrients_delete ON food_nutrients FOR DELETE
  USING (EXISTS (SELECT 1 FROM foods f WHERE f.id = food_nutrients.food_id
                  AND f.user_id = cadence_current_user_id()));

-- ─────────────────────────────────────────── visibility triggers: an RLS-hidden parent is not a global parent
CREATE OR REPLACE FUNCTION cadence_assert_food_visible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE owner uuid;
BEGIN
  IF NEW.food_id IS NULL THEN RETURN NEW; END IF;
  SELECT user_id INTO owner FROM foods WHERE id = NEW.food_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'food % not visible to user %', NEW.food_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  IF owner IS NOT NULL AND owner <> NEW.user_id THEN
    RAISE EXCEPTION 'food % not visible to user %', NEW.food_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION cadence_assert_variant_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ex_owner uuid;
BEGIN
  SELECT user_id INTO ex_owner FROM exercises WHERE id = NEW.exercise_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exercise % not visible for this variant', NEW.exercise_id USING ERRCODE = '42501';
  END IF;
  IF (NEW.user_id IS NULL AND ex_owner IS NOT NULL)
     OR (ex_owner IS NOT NULL AND ex_owner <> NEW.user_id) THEN
    RAISE EXCEPTION 'variant ownership mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION cadence_assert_exercise_set_visible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ex_owner uuid; var_ex uuid; var_owner uuid;
BEGIN
  SELECT user_id INTO ex_owner FROM exercises WHERE id = NEW.exercise_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'exercise % not visible to user %', NEW.exercise_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  IF ex_owner IS NOT NULL AND ex_owner <> NEW.user_id THEN
    RAISE EXCEPTION 'exercise % not visible to user %', NEW.exercise_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  IF NEW.variant_id IS NOT NULL THEN
    SELECT exercise_id, user_id INTO var_ex, var_owner FROM exercise_variants WHERE id = NEW.variant_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'variant % not visible to user %', NEW.variant_id, NEW.user_id USING ERRCODE = '42501';
    END IF;
    IF var_ex IS DISTINCT FROM NEW.exercise_id THEN
      RAISE EXCEPTION 'variant % does not belong to exercise %', NEW.variant_id, NEW.exercise_id USING ERRCODE = '23514';
    END IF;
    IF var_owner IS NOT NULL AND var_owner <> NEW.user_id THEN
      RAISE EXCEPTION 'variant % not visible to user %', NEW.variant_id, NEW.user_id USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;

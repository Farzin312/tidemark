-- 0005 — training (03 §3.5): exercises, exercise_variants, workout_templates, workout_template_days,
-- workout_sessions, exercise_sets (numeric(16,12) loads, B-04), cardio_activities. 1-based cycle positions (B-03).

-- ─────────────────────────────────────────── exercises
CREATE TABLE exercises (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid REFERENCES users(id) ON DELETE CASCADE,  -- NULL = instance seed catalog
  slug                text NOT NULL,
  name                text NOT NULL,
  aliases             text[] NOT NULL DEFAULT '{}',
  search_text         text NOT NULL,
  tracking_type       text NOT NULL,
  default_load_mode   text NOT NULL DEFAULT 'external',
  bodyweight_fraction numeric(4,3),
  movement_pattern    text NOT NULL DEFAULT 'other',
  primary_muscles     text[] NOT NULL DEFAULT '{}',
  secondary_muscles   text[] NOT NULL DEFAULT '{}',
  equipment           text[] NOT NULL DEFAULT '{}',
  is_unilateral       boolean NOT NULL DEFAULT false,
  instructions        text,
  source              text NOT NULL,
  source_license      text,
  archived_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ex_owner_slug_uq UNIQUE NULLS NOT DISTINCT (user_id, slug),
  CONSTRAINT ex_slug_chk      CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) <= 80),
  CONSTRAINT ex_name_chk      CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT ex_tracking_chk  CHECK (tracking_type IN ('load_reps','reps_only','duration','distance_duration','load_duration')),
  CONSTRAINT ex_loadmode_chk  CHECK (default_load_mode IN ('external','bodyweight_only','weighted_bodyweight','assisted_bodyweight')),
  CONSTRAINT ex_bwf_chk       CHECK (bodyweight_fraction IS NULL OR bodyweight_fraction BETWEEN 0 AND 1.2),
  CONSTRAINT ex_pattern_chk   CHECK (movement_pattern IN ('squat','hinge','lunge','horizontal_push','vertical_push',
                                     'horizontal_pull','vertical_pull','carry','core','isolation','cardio','mobility','other')),
  CONSTRAINT ex_source_chk    CHECK (source IN ('seed','user','import') AND ((source = 'seed') = (user_id IS NULL)))
);
CREATE INDEX ex_search_trgm_idx ON exercises USING gin (search_text gin_trgm_ops) WHERE archived_at IS NULL;
CREATE TRIGGER ex_touch BEFORE UPDATE ON exercises FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── exercise_variants
CREATE TABLE exercise_variants (
  id                           uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  exercise_id                  uuid NOT NULL REFERENCES exercises(id) ON DELETE CASCADE,
  user_id                      uuid REFERENCES users(id) ON DELETE CASCADE,
  slug                         text NOT NULL,
  name                         text NOT NULL,
  grip                         text,
  stance                       text,
  angle_degrees                smallint,
  equipment_override           text[],
  load_mode_override           text,
  bodyweight_fraction_override numeric(4,3),
  attributes_json              jsonb NOT NULL DEFAULT '{}',
  archived_at                  timestamptz,
  created_at                   timestamptz NOT NULL DEFAULT now(),
  updated_at                   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT exv_uq        UNIQUE NULLS NOT DISTINCT (exercise_id, user_id, slug),
  CONSTRAINT exv_slug_chk  CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  CONSTRAINT exv_grip_chk  CHECK (grip IS NULL OR grip IN ('pronated','supinated','neutral','mixed','none')),
  CONSTRAINT exv_angle_chk CHECK (angle_degrees IS NULL OR angle_degrees BETWEEN -90 AND 90),
  CONSTRAINT exv_lm_chk    CHECK (load_mode_override IS NULL OR load_mode_override IN
                                  ('external','bodyweight_only','weighted_bodyweight','assisted_bodyweight')),
  CONSTRAINT exv_bwf_chk   CHECK (bodyweight_fraction_override IS NULL OR bodyweight_fraction_override BETWEEN 0 AND 1.2)
);
CREATE TRIGGER exv_touch BEFORE UPDATE ON exercise_variants FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- A global (user_id NULL) variant may only hang off a global exercise; a user variant off a global
-- exercise or the same user's exercise.
CREATE OR REPLACE FUNCTION cadence_assert_variant_owner() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ex_owner uuid;
BEGIN
  SELECT user_id INTO ex_owner FROM exercises WHERE id = NEW.exercise_id;
  IF (NEW.user_id IS NULL AND ex_owner IS NOT NULL)
     OR (ex_owner IS NOT NULL AND ex_owner <> NEW.user_id) THEN
    RAISE EXCEPTION 'variant ownership mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER exv_owner BEFORE INSERT OR UPDATE OF exercise_id, user_id ON exercise_variants
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_variant_owner();

-- ─────────────────────────────────────────── workout_templates (rotating N-session cycle)
CREATE TABLE workout_templates (
  id                   uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id              uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                 text NOT NULL,
  description          text,
  schedule_mode        text NOT NULL DEFAULT 'rotating_cycle',
  cycle_length         smallint NOT NULL,          -- number of SESSIONS in one cycle (e.g. 6)
  cycle_span_days      smallint NOT NULL,          -- calendar span of one cycle (e.g. 14)
  drift_policy         text NOT NULL DEFAULT 'sequence_preserving',
  catch_up_window_days smallint,
  anchor_date          date NOT NULL,              -- day_offset 0 of cycle #1
  next_cycle_position  smallint NOT NULL DEFAULT 1,
  cycle_number         integer NOT NULL DEFAULT 1,
  is_active            boolean NOT NULL DEFAULT false,
  version              integer NOT NULL DEFAULT 1,
  archived_at          timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wt_id_user_uq   UNIQUE (id, user_id),
  CONSTRAINT wt_name_chk     CHECK (char_length(name) BETWEEN 1 AND 120),
  CONSTRAINT wt_mode_chk     CHECK (schedule_mode IN ('rotating_cycle','weekly_fixed','unscheduled')),
  CONSTRAINT wt_len_chk      CHECK (cycle_length BETWEEN 1 AND 28 AND cycle_span_days BETWEEN 1 AND 56
                                AND cycle_span_days >= cycle_length),
  CONSTRAINT wt_weekly_chk   CHECK (schedule_mode <> 'weekly_fixed' OR cycle_span_days = 7),
  CONSTRAINT wt_drift_chk    CHECK (drift_policy IN ('sequence_preserving','calendar_locked','catch_up_window')),
  CONSTRAINT wt_catchup_chk  CHECK ((drift_policy = 'catch_up_window') = (catch_up_window_days IS NOT NULL)
                                AND (catch_up_window_days IS NULL OR catch_up_window_days BETWEEN 1 AND 7)),
  CONSTRAINT wt_pos_chk      CHECK (next_cycle_position BETWEEN 1 AND cycle_length AND cycle_number >= 1),
  CONSTRAINT wt_version_chk  CHECK (version >= 1)
);
CREATE UNIQUE INDEX wt_one_active_uq ON workout_templates (user_id) WHERE is_active AND archived_at IS NULL;
CREATE TRIGGER wt_touch BEFORE UPDATE ON workout_templates FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- ─────────────────────────────────────────── workout_template_days
CREATE TABLE workout_template_days (
  id                     uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  template_id            uuid NOT NULL,
  user_id                uuid NOT NULL,
  cycle_position         smallint NOT NULL,       -- 1..cycle_length (order within the cycle)
  day_offset             smallint,                -- 0..cycle_span_days-1 (calendar placement); NULL in unscheduled mode
  name                   text NOT NULL,           -- e.g. 'Upper A'
  focus                  text,
  planned_exercises      jsonb NOT NULL DEFAULT '[]',
  estimated_duration_min smallint,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT wtd_tpl_owner_fk FOREIGN KEY (template_id, user_id)
      REFERENCES workout_templates(id, user_id) ON DELETE CASCADE,
  CONSTRAINT wtd_id_user_uq UNIQUE (id, user_id),
  CONSTRAINT wtd_pos_uq     UNIQUE (template_id, cycle_position),
  CONSTRAINT wtd_pos_chk    CHECK (cycle_position >= 1 AND (day_offset IS NULL OR day_offset >= 0)),
  CONSTRAINT wtd_name_chk   CHECK (char_length(name) BETWEEN 1 AND 80),
  CONSTRAINT wtd_plan_chk   CHECK (jsonb_typeof(planned_exercises) = 'array'),
  CONSTRAINT wtd_dur_chk    CHECK (estimated_duration_min IS NULL OR estimated_duration_min BETWEEN 1 AND 600)
);
CREATE UNIQUE INDEX wtd_offset_uq ON workout_template_days (template_id, day_offset) WHERE day_offset IS NOT NULL;
CREATE TRIGGER wtd_touch BEFORE UPDATE ON workout_template_days FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

-- Cross-row bounds + monotonic day_offset by cycle_position (deferred so a whole template can be rewritten in one tx).
CREATE OR REPLACE FUNCTION cadence_check_template_days() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE t workout_templates%ROWTYPE; bad int;
BEGIN
  SELECT * INTO t FROM workout_templates WHERE id = NEW.template_id;
  IF NEW.cycle_position > t.cycle_length THEN
    RAISE EXCEPTION 'cycle_position % exceeds cycle_length %', NEW.cycle_position, t.cycle_length;
  END IF;
  IF NEW.day_offset IS NOT NULL AND NEW.day_offset >= t.cycle_span_days THEN
    RAISE EXCEPTION 'day_offset % outside cycle_span_days %', NEW.day_offset, t.cycle_span_days;
  END IF;
  SELECT count(*) INTO bad FROM workout_template_days a JOIN workout_template_days b
    ON a.template_id = b.template_id AND a.cycle_position < b.cycle_position
   WHERE a.template_id = NEW.template_id AND a.day_offset IS NOT NULL AND b.day_offset IS NOT NULL
     AND a.day_offset >= b.day_offset;
  IF bad > 0 THEN RAISE EXCEPTION 'day_offset must increase with cycle_position'; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER wtd_bounds AFTER INSERT OR UPDATE ON workout_template_days
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION cadence_check_template_days();

-- ─────────────────────────────────────────── workout_sessions
CREATE TABLE workout_sessions (
  id                    uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id               uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  template_id           uuid,
  template_day_id       uuid,
  cycle_number          integer,
  cycle_position        smallint,
  title                 text,
  local_date            date NOT NULL,
  user_timezone         text NOT NULL,
  started_at            timestamptz,
  ended_at              timestamptz,
  status                text NOT NULL DEFAULT 'in_progress',
  plan_snapshot_json    jsonb,                     -- frozen planned day at start (template edits don't rewrite history)
  bodyweight_ref_kg     numeric(5,2),
  bodyweight_ref_source text,
  session_rpe           numeric(3,1),
  notes                 text,
  source_channel        text NOT NULL,
  client_mutation_id    uuid,
  agent_run_id          uuid,                      -- FK added in 0006
  deleted_at            timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ws_id_user_uq    UNIQUE (id, user_id),
  CONSTRAINT ws_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT ws_tpl_fk     FOREIGN KEY (template_id, user_id)
      REFERENCES workout_templates(id, user_id) ON DELETE SET NULL (template_id),
  CONSTRAINT ws_tpl_day_fk FOREIGN KEY (template_day_id, user_id)
      REFERENCES workout_template_days(id, user_id) ON DELETE SET NULL (template_day_id),
  CONSTRAINT ws_status_chk CHECK (status IN ('planned','in_progress','completed','skipped','abandoned','deleted')),
  CONSTRAINT ws_times_chk  CHECK (ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at)),
  CONSTRAINT ws_inprog_chk CHECK (status <> 'in_progress' OR (started_at IS NOT NULL AND ended_at IS NULL)),
  CONSTRAINT ws_done_chk   CHECK (status <> 'completed' OR (started_at IS NOT NULL AND ended_at IS NOT NULL)),
  CONSTRAINT ws_deleted_chk CHECK ((status = 'deleted') = (deleted_at IS NOT NULL)),
  CONSTRAINT ws_bw_chk     CHECK (bodyweight_ref_kg IS NULL OR bodyweight_ref_kg BETWEEN 20 AND 400),
  CONSTRAINT ws_bwsrc_chk  CHECK (bodyweight_ref_source IS NULL OR bodyweight_ref_source IN ('trend','latest_weigh_in','manual','profile')),
  CONSTRAINT ws_rpe_chk    CHECK (session_rpe IS NULL OR session_rpe BETWEEN 1 AND 10),
  CONSTRAINT ws_channel_chk CHECK (source_channel IN ('manual','agent','mcp')),
  -- cycle_number/position are historical snapshots: they intentionally survive template SET NULL.
  CONSTRAINT ws_cycle_chk  CHECK ((cycle_position IS NULL OR cycle_position >= 1) AND (cycle_number IS NULL OR cycle_number >= 1))
);
CREATE UNIQUE INDEX ws_one_in_progress_uq ON workout_sessions (user_id) WHERE status = 'in_progress';
CREATE INDEX ws_user_date_idx ON workout_sessions (user_id, local_date DESC) WHERE status <> 'deleted';
CREATE TRIGGER ws_touch BEFORE UPDATE ON workout_sessions FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER ws_tz BEFORE INSERT OR UPDATE OF user_timezone ON workout_sessions
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');

-- ─────────────────────────────────────────── exercise_sets
CREATE TABLE exercise_sets (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid NOT NULL,
  session_id          uuid NOT NULL,
  exercise_id         uuid NOT NULL REFERENCES exercises(id) ON DELETE NO ACTION,
  variant_id          uuid REFERENCES exercise_variants(id) ON DELETE NO ACTION,
  block_index         smallint NOT NULL,          -- exercise order within session
  set_index           smallint NOT NULL,          -- set order within block
  superset_group      smallint,
  set_type            text NOT NULL DEFAULT 'working',
  load_mode           text NOT NULL,
  input_load          numeric(10,4),              -- as typed by user (external load, added, or assistance magnitude)
  input_unit          text,
  canonical_load_kg   numeric(16,12),             -- input_load converted to kg (lb × 0.45359237, ≥12 dp)
  bodyweight_ref_kg   numeric(5,2),               -- snapshot at log time
  bodyweight_fraction numeric(4,3),               -- snapshot at log time
  effective_load_kg   numeric(16,12),             -- computed by training engine (02 §4.3); NULL if unknowable
  reps                smallint,
  rir                 numeric(3,1),
  duration_s          integer,
  distance_m          numeric(9,2),
  tempo               text,
  e1rm_kg             numeric(7,2),
  pr_flags            text[] NOT NULL DEFAULT '{}',
  is_completed        boolean NOT NULL DEFAULT true,
  completed_at        timestamptz,
  notes               text,
  client_mutation_id  uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT es_session_owner_fk FOREIGN KEY (session_id, user_id)
      REFERENCES workout_sessions(id, user_id) ON DELETE CASCADE,
  CONSTRAINT es_order_uq      UNIQUE (session_id, block_index, set_index),
  CONSTRAINT es_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT es_order_chk   CHECK (block_index >= 0 AND set_index >= 0),
  CONSTRAINT es_type_chk    CHECK (set_type IN ('warmup','working','top','backoff','drop','amrap','failure','rest_pause','cluster')),
  CONSTRAINT es_mode_chk    CHECK (load_mode IN ('external','bodyweight_only','weighted_bodyweight','assisted_bodyweight')),
  CONSTRAINT es_unit_chk    CHECK (input_unit IS NULL OR input_unit IN ('kg','lb')),
  CONSTRAINT es_unit_pair_chk CHECK ((input_load IS NULL) = (input_unit IS NULL)
                                 AND (input_load IS NULL) = (canonical_load_kg IS NULL)),
  CONSTRAINT es_nonneg_chk  CHECK (coalesce(input_load,0) >= 0 AND coalesce(canonical_load_kg,0) >= 0
                                AND coalesce(effective_load_kg,0) >= 0 AND coalesce(e1rm_kg,0) >= 0),
  -- Load-mode semantics
  CONSTRAINT es_external_chk  CHECK (load_mode <> 'external' OR canonical_load_kg IS NOT NULL OR reps IS NULL),
  CONSTRAINT es_bwonly_chk    CHECK (load_mode <> 'bodyweight_only' OR coalesce(canonical_load_kg,0) = 0),
  -- NB: explicit IS NOT NULL — a bare "canonical_load_kg > 0" evaluates to NULL and would PASS the CHECK (caught in DDL smoke test).
  CONSTRAINT es_bwplus_chk    CHECK (load_mode NOT IN ('weighted_bodyweight','assisted_bodyweight')
                                     OR (canonical_load_kg IS NOT NULL AND canonical_load_kg > 0)),
  CONSTRAINT es_assist_chk    CHECK (load_mode <> 'assisted_bodyweight' OR bodyweight_ref_kg IS NULL
                                     OR canonical_load_kg <= bodyweight_ref_kg),
  CONSTRAINT es_bw_needed_chk CHECK (load_mode = 'external' OR effective_load_kg IS NULL OR bodyweight_ref_kg IS NOT NULL),
  CONSTRAINT es_bw_range_chk  CHECK (bodyweight_ref_kg IS NULL OR bodyweight_ref_kg BETWEEN 20 AND 400),
  CONSTRAINT es_bwf_chk       CHECK (bodyweight_fraction IS NULL OR bodyweight_fraction BETWEEN 0 AND 1.2),
  CONSTRAINT es_reps_chk      CHECK (reps IS NULL OR reps BETWEEN 0 AND 1000),
  CONSTRAINT es_rir_chk       CHECK (rir IS NULL OR (rir BETWEEN 0 AND 10 AND rir * 2 = floor(rir * 2))),
  CONSTRAINT es_dur_chk       CHECK (duration_s IS NULL OR duration_s BETWEEN 1 AND 86400),
  CONSTRAINT es_dist_chk      CHECK (distance_m IS NULL OR distance_m > 0),
  CONSTRAINT es_tempo_chk     CHECK (tempo IS NULL OR tempo ~ '^[0-9X]{4}$'),
  CONSTRAINT es_measure_chk   CHECK (num_nonnulls(reps, duration_s, distance_m) >= 1),
  CONSTRAINT es_pr_chk        CHECK (pr_flags <@ ARRAY['e1rm','load','reps_at_load','volume']::text[])
);
CREATE INDEX es_user_ex_time_idx ON exercise_sets (user_id, exercise_id, completed_at DESC) WHERE is_completed;
CREATE INDEX es_session_idx ON exercise_sets (session_id);
CREATE TRIGGER es_touch BEFORE UPDATE ON exercise_sets FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();

CREATE OR REPLACE FUNCTION cadence_assert_exercise_set_visible() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE ex_owner uuid; var_ex uuid; var_owner uuid;
BEGIN
  SELECT user_id INTO ex_owner FROM exercises WHERE id = NEW.exercise_id;
  IF ex_owner IS NOT NULL AND ex_owner <> NEW.user_id THEN
    RAISE EXCEPTION 'exercise % not visible to user %', NEW.exercise_id, NEW.user_id USING ERRCODE = '42501';
  END IF;
  IF NEW.variant_id IS NOT NULL THEN
    SELECT exercise_id, user_id INTO var_ex, var_owner FROM exercise_variants WHERE id = NEW.variant_id;
    IF var_ex IS DISTINCT FROM NEW.exercise_id THEN
      RAISE EXCEPTION 'variant % does not belong to exercise %', NEW.variant_id, NEW.exercise_id USING ERRCODE = '23514';
    END IF;
    IF var_owner IS NOT NULL AND var_owner <> NEW.user_id THEN
      RAISE EXCEPTION 'variant % not visible to user %', NEW.variant_id, NEW.user_id USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER es_exercise_visible BEFORE INSERT OR UPDATE OF exercise_id, variant_id ON exercise_sets
  FOR EACH ROW EXECUTE FUNCTION cadence_assert_exercise_set_visible();

-- ─────────────────────────────────────────── cardio_activities
CREATE TABLE cardio_activities (
  id                     uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id                uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id             uuid,
  activity_type          text NOT NULL,
  local_date             date NOT NULL,
  user_timezone          text NOT NULL,
  started_at             timestamptz NOT NULL,
  duration_s             integer NOT NULL,
  distance_m             numeric(10,2),
  input_distance         numeric(10,3),
  input_distance_unit    text,
  avg_pace_s_per_km      numeric(8,2) GENERATED ALWAYS AS
                           (CASE WHEN distance_m > 0 THEN duration_s / (distance_m / 1000.0) END) STORED,
  avg_heart_rate         smallint,
  max_heart_rate         smallint,
  elevation_gain_m       numeric(7,1),
  energy_kcal_estimate   numeric(7,1),
  energy_estimate_method text,
  rpe                    numeric(3,1),
  source_channel         text NOT NULL,
  external_source        text,
  external_id            text,
  status                 text NOT NULL DEFAULT 'active',
  deleted_at             timestamptz,
  client_mutation_id     uuid,
  notes                  text,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ca_session_fk FOREIGN KEY (session_id, user_id)
      REFERENCES workout_sessions(id, user_id) ON DELETE SET NULL (session_id),
  CONSTRAINT ca_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT ca_type_chk    CHECK (activity_type IN ('run','walk','hike','cycle','indoor_cycle','row','swim','elliptical','stair','other')),
  CONSTRAINT ca_dur_chk     CHECK (duration_s BETWEEN 1 AND 172800),
  CONSTRAINT ca_dist_chk    CHECK (distance_m IS NULL OR distance_m > 0),
  CONSTRAINT ca_dist_pair_chk CHECK ((input_distance IS NULL) = (input_distance_unit IS NULL)
                                 AND (input_distance IS NULL OR distance_m IS NOT NULL)),
  CONSTRAINT ca_unit_chk    CHECK (input_distance_unit IS NULL OR input_distance_unit IN ('m','km','mi','yd')),
  CONSTRAINT ca_hr_chk      CHECK ((avg_heart_rate IS NULL OR avg_heart_rate BETWEEN 25 AND 250)
                               AND (max_heart_rate IS NULL OR max_heart_rate BETWEEN 25 AND 250)
                               AND (avg_heart_rate IS NULL OR max_heart_rate IS NULL OR max_heart_rate >= avg_heart_rate)),
  CONSTRAINT ca_energy_chk  CHECK ((energy_kcal_estimate IS NULL) = (energy_estimate_method IS NULL)
                               AND (energy_estimate_method IS NULL OR energy_estimate_method IN ('device','met_formula','user'))
                               AND coalesce(energy_kcal_estimate,0) >= 0),
  CONSTRAINT ca_rpe_chk     CHECK (rpe IS NULL OR rpe BETWEEN 1 AND 10),
  CONSTRAINT ca_source_chk  CHECK (source_channel IN ('manual','agent','mcp','import','device')),
  CONSTRAINT ca_status_chk  CHECK (status IN ('active','deleted') AND ((status = 'deleted') = (deleted_at IS NOT NULL))),
  CONSTRAINT ca_local_date_chk CHECK (local_date = (started_at AT TIME ZONE user_timezone)::date)
);
CREATE INDEX ca_user_date_idx ON cardio_activities (user_id, local_date DESC) WHERE status = 'active';
CREATE UNIQUE INDEX ca_external_uq ON cardio_activities (user_id, external_source, external_id) WHERE external_id IS NOT NULL;
CREATE TRIGGER ca_touch BEFORE UPDATE ON cardio_activities FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER ca_tz BEFORE INSERT OR UPDATE OF user_timezone ON cardio_activities
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');

-- 0004 — body observations (03 §3.4). Trends/TDEE are estimates and never stored here.

CREATE TABLE body_measurements (
  id                  uuid PRIMARY KEY DEFAULT cadence_uuid_v7(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  metric              text NOT NULL,
  measured_at         timestamptz NOT NULL,
  local_date          date NOT NULL,
  user_timezone       text NOT NULL,
  value_canonical     numeric(8,3) NOT NULL,
  canonical_unit      text NOT NULL,
  input_value         numeric(8,3) NOT NULL,
  input_unit          text NOT NULL,
  side                text NOT NULL DEFAULT 'none',
  context_json        jsonb NOT NULL DEFAULT '{}',   -- {"fasted":true,"post_void":true,"clothing":"light"}
  source_channel      text NOT NULL,
  device_ref          text,
  external_source     text,
  external_id         text,
  status              text NOT NULL DEFAULT 'active',
  deleted_at          timestamptz,
  excluded_from_trend boolean NOT NULL DEFAULT false,
  exclusion_reason    text,
  client_mutation_id  uuid,
  notes               text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT bm_client_mut_uq UNIQUE (user_id, client_mutation_id),
  CONSTRAINT bm_metric_chk CHECK (metric IN ('body_weight','body_fat_pct','waist','hips','chest','neck',
                                              'upper_arm','forearm','thigh','calf','resting_heart_rate')),
  CONSTRAINT bm_unit_value_chk CHECK (
       (metric = 'body_weight'        AND canonical_unit = 'kg'  AND value_canonical BETWEEN 20 AND 400)
    OR (metric = 'body_fat_pct'       AND canonical_unit = 'pct' AND value_canonical BETWEEN 2 AND 75)
    OR (metric = 'resting_heart_rate' AND canonical_unit = 'bpm' AND value_canonical BETWEEN 20 AND 250)
    OR (metric IN ('waist','hips','chest','neck','upper_arm','forearm','thigh','calf')
                                      AND canonical_unit = 'cm'  AND value_canonical BETWEEN 5 AND 300)),
  CONSTRAINT bm_input_unit_chk CHECK (input_unit IN ('kg','lb','st','cm','in','pct','bpm') AND input_value > 0),
  CONSTRAINT bm_side_chk   CHECK (side IN ('left','right','none')),
  CONSTRAINT bm_source_chk CHECK (source_channel IN ('manual','agent','mcp','import','device')),
  CONSTRAINT bm_status_chk CHECK (status IN ('active','deleted') AND ((status = 'deleted') = (deleted_at IS NOT NULL))),
  CONSTRAINT bm_excl_chk   CHECK (excluded_from_trend = false OR exclusion_reason IS NOT NULL),
  CONSTRAINT bm_local_date_chk CHECK (local_date = (measured_at AT TIME ZONE user_timezone)::date)
);
CREATE INDEX bm_user_metric_time_idx ON body_measurements (user_id, metric, measured_at) WHERE status = 'active';
CREATE UNIQUE INDEX bm_external_uq ON body_measurements (user_id, external_source, external_id) WHERE external_id IS NOT NULL;
CREATE TRIGGER bm_touch BEFORE UPDATE ON body_measurements FOR EACH ROW EXECUTE FUNCTION cadence_touch_updated_at();
CREATE TRIGGER bm_tz BEFORE INSERT OR UPDATE OF user_timezone ON body_measurements
  FOR EACH ROW EXECUTE FUNCTION cadence_check_timezone('user_timezone');

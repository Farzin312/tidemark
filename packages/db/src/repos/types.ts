/**
 * Row shapes returned by the repositories. Column names match the DDL (snake_case).
 * `numeric` columns arrive as exact decimal strings (use `num()` to convert); `date` columns are 'YYYY-MM-DD'.
 */
export type Numeric = string;
export type Json = unknown;

export interface UserRow {
  id: string;
  email: string | null;
  /** Case-insensitive login handle (citext); NULL until set. */
  username: string | null;
  /** Google OIDC `sub` once linked; NULL for password-only accounts. */
  google_sub: string | null;
  email_verified_at: Date | null;
  password_hash: string | null;
  role: 'owner' | 'admin' | 'member';
  status: 'active' | 'disabled' | 'pending_deletion';
  session_epoch: number;
  failed_login_count: number;
  locked_until: Date | null;
  last_login_at: Date | null;
  deletion_requested_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface ProfileRow {
  id: string;
  user_id: string;
  display_name: string | null;
  timezone: string;
  locale: string;
  unit_system: 'metric' | 'imperial';
  body_weight_unit: 'kg' | 'lb' | 'st';
  load_unit: 'kg' | 'lb';
  length_unit: 'cm' | 'in';
  distance_unit: 'km' | 'mi';
  energy_unit: 'kcal' | 'kJ';
  week_start: number;
  day_boundary_minutes: number;
  birth_year: number | null;
  sex_for_energy_equations: 'male' | 'female' | null;
  height_cm: Numeric | null;
  activity_level: string | null;
  onboarding_completed_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface PreferenceRow {
  id: string;
  user_id: string;
  namespace: string;
  key: string;
  value_json: Json;
  schema_version: number;
  updated_by: 'user' | 'agent' | 'mcp_client' | 'system';
  updated_at: Date;
}

export interface ConsentRow {
  id: string;
  user_id: string;
  consent_type: string;
  subject_type: 'none' | 'model_connection' | 'mcp_oauth_client';
  subject_id: string | null;
  decision: 'granted' | 'revoked' | 'denied';
  scopes: string[];
  policy_version: string;
  details_json: Json;
  source_channel: string;
  created_at: Date;
}

export interface GoalRow {
  id: string;
  user_id: string;
  kind: 'body_weight' | 'nutrition_targets' | 'training_frequency' | 'body_measurement';
  status: 'proposed' | 'active' | 'superseded' | 'archived' | 'rejected';
  effective_from: string;
  effective_to: string | null;
  target_weight_kg: Numeric | null;
  target_rate_kg_per_week: Numeric | null;
  energy_kcal: Numeric | null;
  protein_g: Numeric | null;
  carbohydrate_g: Numeric | null;
  fat_g: Numeric | null;
  fiber_g: Numeric | null;
  sessions_per_week: number | null;
  target_json: Json;
  rationale: string | null;
  proposed_by: 'user' | 'agent' | 'mcp_client' | 'system';
  proposal_tool_invocation_id: string | null;
  supersedes_goal_id: string | null;
  decided_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface AuditRow {
  id: string;
  user_id: string | null;
  actor_type: 'user' | 'agent' | 'mcp_client' | 'system' | 'admin';
  actor_ref: string | null;
  action: string;
  outcome: 'success' | 'denied' | 'failed';
  entity_type: string | null;
  entity_id: string | null;
  request_id: string | null;
  agent_run_id: string | null;
  tool_invocation_id: string | null;
  mcp_client_id: string | null;
  metadata_json: Json;
  created_at: Date;
}

export interface IdempotencyRow {
  id: string;
  user_id: string;
  idempotency_key: string;
  scope: string;
  request_hash: Buffer;
  channel: 'pwa_sync' | 'ui' | 'agent' | 'mcp';
  status: 'in_progress' | 'completed' | 'failed_permanent';
  response_status: number | null;
  response_body: Json | null;
  resource_type: string | null;
  resource_id: string | null;
  locked_until: Date | null;
  created_at: Date;
  completed_at: Date | null;
  expires_at: Date;
}

export interface NotificationRow {
  id: string;
  user_id: string;
  category: string;
  channel: 'inbox' | 'web_push' | 'email';
  status: string;
  title: string;
  body: string | null;
  explain_why: string;
  action_json: Json | null;
  related_entity_type: string | null;
  related_entity_id: string | null;
  dedupe_key: string;
  read_at: Date | null;
  created_at: Date;
}

export interface FoodRow {
  id: string;
  user_id: string | null;
  kind: 'generic' | 'branded' | 'recipe' | 'user_custom';
  name: string;
  brand_name: string | null;
  search_text: string;
  preparation_state: string;
  cooking_method: string | null;
  barcode_gtin: string | null;
  verification: string;
  recipe_id: string | null;
  primary_source_id: string | null;
  archived_at: Date | null;
  created_at: Date;
}

export interface FoodSourceRow {
  id: string;
  food_id: string;
  user_id: string | null;
  source_type: string;
  license: 'cc0' | 'odbl' | 'user';
  derived_from_odbl: boolean;
  external_id: string | null;
  source_version: string;
  fetched_at: Date;
  cache_expires_at: Date | null;
  source_url: string | null;
  attribution_text: string;
  is_untrusted_text: boolean;
  status: string;
}

export interface FoodNutrientsRow {
  id: string;
  food_id: string;
  food_source_id: string;
  is_current: boolean;
  basis: 'per_100g' | 'per_100ml';
  density_g_per_ml: Numeric | null;
  energy_kcal: Numeric | null;
  energy_derivation: string | null;
  protein_g: Numeric | null;
  fat_g: Numeric | null;
  saturated_fat_g: Numeric | null;
  trans_fat_g: Numeric | null;
  carbohydrate_g: Numeric | null;
  fiber_g: Numeric | null;
  sugars_g: Numeric | null;
  added_sugars_g: Numeric | null;
  sodium_mg: Numeric | null;
  cholesterol_mg: Numeric | null;
  potassium_mg: Numeric | null;
  alcohol_g: Numeric | null;
  estimated_core_codes: string[];
  micronutrients: Record<string, { amount: number | null; unit: string; state?: string; usda_nutrient_nbr?: string }>;
  completeness_json: { core_known: number; core_total: number; core_pct?: number; missing: string[]; extended_missing?: string[] } & Record<string, unknown>;
  completeness_core_pct: Numeric;
  derivation: string;
}

export interface FoodPortionRow {
  id: string;
  food_id: string;
  food_source_id: string | null;
  user_id: string | null;
  label: string;
  unit_key: string;
  unit_quantity: Numeric;
  gram_weight: Numeric;
  preparation_state: string;
  is_default: boolean;
  source: string;
  sort_order: number;
}

export interface RecipeRow {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  servings: Numeric;
  total_cooked_weight_g: Numeric | null;
  yield_basis: 'measured_cooked_weight' | 'sum_of_ingredients' | 'servings_only';
  food_id: string | null;
  source_kind: string;
  version: number;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface RecipeIngredientRow {
  id: string;
  recipe_id: string;
  user_id: string;
  position: number;
  food_id: string;
  grams: Numeric;
  quantity_original: Numeric;
  unit_original: string;
  portion_id: string | null;
  preparation_state: string;
  note: string | null;
}

export interface UserFoodAliasRow {
  id: string;
  user_id: string;
  alias_text: string;
  alias_normalized: string;
  food_id: string;
  default_grams: Numeric | null;
  default_portion_id: string | null;
  default_preparation_state: string | null;
  origin: 'manual' | 'agent_confirmed' | 'mcp_confirmed';
  confirmed_at: Date;
  use_count: number;
  last_used_at: Date | null;
}

export interface MealEntryRow {
  id: string;
  user_id: string;
  logged_date: string;
  logged_at: Date;
  user_timezone: string;
  meal_slot: string;
  title: string | null;
  status: 'active' | 'deleted';
  deleted_at: Date | null;
  current_revision_number: number;
  source_channel: 'manual' | 'agent' | 'mcp';
  repeat_of_meal_entry_id: string | null;
  client_mutation_id: string | null;
  agent_run_id: string | null;
  notes: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface MealEntryItemRow {
  id: string;
  user_id: string;
  meal_entry_id: string;
  position: number;
  item_kind: 'food' | 'recipe';
  food_id: string | null;
  recipe_id: string | null;
  grams: Numeric;
  quantity_original: Numeric;
  unit_original: string;
  portion_id: string | null;
  preparation_state: string;
  resolution_method: string;
  resolution_confidence: Numeric | null;
  nutrient_snapshot_json: Record<string, unknown>;
  snapshot_food_nutrient_id: string | null;
  snapshot_schema_version: number;
  energy_kcal: Numeric | null;
  protein_g: Numeric | null;
  carbohydrate_g: Numeric | null;
  fat_g: Numeric | null;
  fiber_g: Numeric | null;
  status: 'active' | 'removed';
  removed_at: Date | null;
  created_by_revision: number;
  updated_by_revision: number;
}

export interface MealEntryRevisionRow {
  id: string;
  user_id: string;
  meal_entry_id: string;
  revision_number: number;
  operation: 'create' | 'update' | 'delete' | 'restore' | 'undo';
  before_snapshot: Json | null;
  after_snapshot: Json;
  diff_json: Json;
  reason: string | null;
  source_channel: 'manual' | 'agent' | 'mcp';
  actor_type: 'user' | 'agent' | 'mcp_client';
  undo_of_revision_number: number | null;
  idempotency_key: string | null;
  agent_run_id: string | null;
  tool_invocation_id: string | null;
  mcp_client_id: string | null;
  created_at: Date;
}

export interface DiaryDayRow {
  id: string;
  user_id: string;
  logged_date: string;
  completeness_status: 'complete' | 'partial' | 'skipped' | 'unlogged';
  diary_coverage: Numeric | null;
  source: 'user' | 'system';
  notes: string | null;
  updated_at: Date;
}

export interface BodyMeasurementRow {
  id: string;
  user_id: string;
  metric: string;
  measured_at: Date;
  local_date: string;
  user_timezone: string;
  value_canonical: Numeric;
  canonical_unit: 'kg' | 'pct' | 'bpm' | 'cm';
  input_value: Numeric;
  input_unit: string;
  side: 'left' | 'right' | 'none';
  context_json: Json;
  source_channel: string;
  status: 'active' | 'deleted';
  deleted_at: Date | null;
  excluded_from_trend: boolean;
  exclusion_reason: string | null;
  notes: string | null;
  created_at: Date;
}

export interface ExerciseRow {
  id: string;
  user_id: string | null;
  slug: string;
  name: string;
  aliases: string[];
  search_text: string;
  tracking_type: 'load_reps' | 'reps_only' | 'duration' | 'distance_duration' | 'load_duration';
  default_load_mode: 'external' | 'bodyweight_only' | 'weighted_bodyweight' | 'assisted_bodyweight';
  bodyweight_fraction: Numeric | null;
  movement_pattern: string;
  primary_muscles: string[];
  secondary_muscles: string[];
  equipment: string[];
  is_unilateral: boolean;
  instructions: string | null;
  source: 'seed' | 'user' | 'import';
  source_license: string | null;
  archived_at: Date | null;
}

export interface ExerciseVariantRow {
  id: string;
  exercise_id: string;
  user_id: string | null;
  slug: string;
  name: string;
  grip: string | null;
  stance: string | null;
  angle_degrees: number | null;
  equipment_override: string[] | null;
  load_mode_override: string | null;
  bodyweight_fraction_override: Numeric | null;
  attributes_json: Json;
}

export interface WorkoutTemplateRow {
  id: string;
  user_id: string;
  name: string;
  description: string | null;
  schedule_mode: 'rotating_cycle' | 'weekly_fixed' | 'unscheduled';
  cycle_length: number;
  cycle_span_days: number;
  drift_policy: 'sequence_preserving' | 'calendar_locked' | 'catch_up_window';
  catch_up_window_days: number | null;
  anchor_date: string;
  next_cycle_position: number;
  cycle_number: number;
  is_active: boolean;
  version: number;
  archived_at: Date | null;
}

export interface WorkoutTemplateDayRow {
  id: string;
  template_id: string;
  user_id: string;
  cycle_position: number;
  day_offset: number | null;
  name: string;
  focus: string | null;
  planned_exercises: unknown[];
  estimated_duration_min: number | null;
}

export interface WorkoutSessionRow {
  id: string;
  user_id: string;
  template_id: string | null;
  template_day_id: string | null;
  cycle_number: number | null;
  cycle_position: number | null;
  title: string | null;
  local_date: string;
  user_timezone: string;
  started_at: Date | null;
  ended_at: Date | null;
  status: 'planned' | 'in_progress' | 'completed' | 'skipped' | 'abandoned' | 'deleted';
  plan_snapshot_json: Json | null;
  bodyweight_ref_kg: Numeric | null;
  bodyweight_ref_source: string | null;
  session_rpe: Numeric | null;
  notes: string | null;
  source_channel: 'manual' | 'agent' | 'mcp';
  client_mutation_id: string | null;
  agent_run_id: string | null;
  deleted_at: Date | null;
  created_at: Date;
}

export interface ExerciseSetRow {
  id: string;
  user_id: string;
  session_id: string;
  exercise_id: string;
  variant_id: string | null;
  block_index: number;
  set_index: number;
  superset_group: number | null;
  set_type: string;
  load_mode: 'external' | 'bodyweight_only' | 'weighted_bodyweight' | 'assisted_bodyweight';
  input_load: Numeric | null;
  input_unit: 'kg' | 'lb' | null;
  canonical_load_kg: Numeric | null;
  bodyweight_ref_kg: Numeric | null;
  bodyweight_fraction: Numeric | null;
  effective_load_kg: Numeric | null;
  reps: number | null;
  rir: Numeric | null;
  duration_s: number | null;
  distance_m: Numeric | null;
  tempo: string | null;
  e1rm_kg: Numeric | null;
  pr_flags: string[];
  is_completed: boolean;
  completed_at: Date | null;
  notes: string | null;
  client_mutation_id: string | null;
}

export interface CardioActivityRow {
  id: string;
  user_id: string;
  session_id: string | null;
  activity_type: string;
  local_date: string;
  user_timezone: string;
  started_at: Date;
  duration_s: number;
  distance_m: Numeric | null;
  input_distance: Numeric | null;
  input_distance_unit: string | null;
  avg_pace_s_per_km: Numeric | null;
  avg_heart_rate: number | null;
  max_heart_rate: number | null;
  elevation_gain_m: Numeric | null;
  energy_kcal_estimate: Numeric | null;
  energy_estimate_method: string | null;
  rpe: Numeric | null;
  source_channel: string;
  status: 'active' | 'deleted';
  notes: string | null;
  created_at: Date;
}

export interface ModelConnectionRow {
  id: string;
  user_id: string | null;
  display_name: string;
  purpose: 'chat' | 'stt' | 'tts';
  provider_kind: 'openai_compatible' | 'anthropic_messages';
  provider_label: string;
  base_url: string;
  model_id: string;
  data_egress: 'local_network' | 'remote_third_party';
  secret_ciphertext: Buffer | null;
  secret_nonce: Buffer | null;
  secret_auth_tag: Buffer | null;
  wrapped_dek: Buffer | null;
  key_version: number | null;
  secret_last4: string | null;
  capabilities_json: Json;
  capabilities_overrides_json: Json;
  compatibility_tier: string | null;
  pricing_json: Json | null;
  request_options_json: Json;
  timeout_ms: number;
  max_retries: number;
  is_default: boolean;
  status: 'active' | 'disabled' | 'error';
  last_error_code: string | null;
  last_verified_at: Date | null;
  created_at: Date;
}

export interface AgentRunRow {
  id: string;
  user_id: string;
  model_connection_id: string | null;
  parent_run_id: string | null;
  channel: 'chat' | 'voice' | 'quick_command';
  input_kind: 'text' | 'voice_transcript';
  input_text: string;
  status: string;
  prompt_version: string;
  tool_catalog_version: string;
  final_message: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cost_usd_micros: number | null;
  cost_basis: 'priced' | 'local_zero' | 'unknown';
  contains_untrusted_content: boolean;
  started_at: Date;
  finished_at: Date | null;
}

export interface ToolInvocationRow {
  id: string;
  user_id: string;
  agent_run_id: string | null;
  mcp_client_id: string | null;
  mcp_session_ref: string | null;
  channel: 'agent' | 'mcp' | 'ui_quick_action';
  tool_name: string;
  tool_version: string;
  risk_tier: number;
  status: string;
  input_json: Json;
  input_sha256: Buffer;
  output_json: Json | null;
  error_code: string | null;
  preview_token_hash: Buffer | null;
  preview_expires_at: Date | null;
  confirmed_at: Date | null;
  confirmed_via: string | null;
  idempotency_key: string | null;
  scopes_used: string[];
  affected_entities: Json;
  duration_ms: number | null;
  created_at: Date;
}

export interface McpOAuthClientRow {
  id: string;
  client_id: string;
  registration_type: 'dynamic' | 'static' | 'metadata_document';
  client_name: string;
  client_uri: string | null;
  redirect_uris: string[];
  grant_types: string[];
  token_endpoint_auth_method: 'none' | 'client_secret_basic' | 'client_secret_post';
  client_secret_hash: Buffer | null;
  requested_scopes: string[];
  owner_user_id: string | null;
  status: 'active' | 'disabled' | 'expired_unused';
  last_used_at: Date | null;
  expires_at: Date | null;
  created_at: Date;
}

export interface McpTokenRow {
  id: string;
  user_id: string;
  client_id: string;
  token_type: 'authorization_code' | 'access' | 'refresh' | 'mcp_session';
  token_hash: Buffer;
  family_id: string;
  parent_id: string | null;
  scopes: string[];
  resource: string;
  code_challenge: string | null;
  code_challenge_method: string | null;
  redirect_uri: string | null;
  consent_record_id: string | null;
  session_protocol_version: string | null;
  expires_at: Date;
  consumed_at: Date | null;
  revoked_at: Date | null;
  revoked_reason: string | null;
  last_used_at: Date | null;
  created_at: Date;
}

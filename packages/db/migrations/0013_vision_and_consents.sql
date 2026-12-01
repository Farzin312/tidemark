-- 0013 — multimodal vision (photo → meal / nutrition label / scale / workout extraction) and consent coverage.
--
-- 1. consent_records.consent_type gains 'remote_vision': sending a photo to a remote (non-local) vision model is a
--    distinct, revocable data-egress decision, separate from 'remote_stt' (audio) and 'external_ai_transmission'.
-- 2. model_connections.purpose gains 'vision' so users can register a dedicated vision-capable connection (and mark it
--    the default for that purpose; mc_one_default_uq already keys on (user_id, purpose)).
--
-- profiles.onboarding_completed_at already exists (0001), so no column is added here. No new tables: the public schema
-- keeps exactly 33 base tables. Image bytes are never persisted — vision requests are transient.

ALTER TABLE consent_records DROP CONSTRAINT consent_type_chk;
ALTER TABLE consent_records ADD CONSTRAINT consent_type_chk CHECK (consent_type IN (
    'privacy_policy','external_ai_transmission','remote_stt','remote_vision','tts',
    'web_push','mcp_client_authorization','data_export','account_deletion'));

ALTER TABLE model_connections DROP CONSTRAINT mc_purpose_chk;
ALTER TABLE model_connections ADD CONSTRAINT mc_purpose_chk CHECK (purpose IN ('chat','stt','tts','vision'));

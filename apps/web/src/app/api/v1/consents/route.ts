import { authed, readJson } from '../../../../server/http';

/** AI data-egress consents (`external_ai_transmission`, `remote_stt`, `remote_vision`, `tts`), global or per connection. */
export const GET = authed(({ api, userId }) => api.consents(userId));
export const POST = authed(async ({ api, userId, req }) => api.updateConsent(userId, await readJson(req)));

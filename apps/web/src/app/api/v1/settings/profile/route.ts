import { authed, readJson } from '../../../../../server/http';

/** Profile-only patch (e.g. `{ "onboarding_completed_at": "<ISO>" }`); returns the full SettingsDto. */
export const PATCH = authed(async ({ api, userId, req }) => api.updateProfile(userId, await readJson(req)));

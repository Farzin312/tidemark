import { authed } from '../../../../../server/http';

export const dynamic = 'force-dynamic';

/** What live voice calls can use for this user (resolved chat / STT / TTS support, consents, `voice.*` prefs). */
export const GET = authed(async ({ api, userId }) => api.voiceCapabilities(userId));

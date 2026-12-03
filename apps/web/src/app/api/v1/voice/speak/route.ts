import { Errors } from '@cadence/app';
import { authed, readJson } from '../../../../../server/http';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Provider text-to-speech for a coach reply: `{ text, voice? }` → `audio/mpeg` bytes (never cached). Opt-in only
 * (`voice.tts_mode = 'provider'`); remote providers need the `tts` consent (403 `CONSENT_REQUIRED`).
 */
export const POST = authed(
  async ({ api, userId, req }) => {
    const body = await readJson(req);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) throw Errors.badRequest('Expected { text, voice? }');
    const { text, voice } = body as { text?: unknown; voice?: unknown };
    if (typeof text !== 'string') throw Errors.badRequest('text is required', 'text');
    if (voice !== undefined && typeof voice !== 'string') throw Errors.badRequest('voice must be a string', 'voice');
    const { audio, contentType } = await api.synthesizeSpeech(userId, text, voice);
    return new Response(audio, { status: 200, headers: { 'content-type': contentType, 'cache-control': 'no-store' } });
  },
  { limit: 'ai:voice' },
);

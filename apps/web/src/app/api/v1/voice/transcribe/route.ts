import { Errors } from '@cadence/app';
import { authed } from '../../../../../server/http';

export const maxDuration = 120;

export const POST = authed(
  async ({ api, userId, req }) => {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw Errors.badRequest('Expected multipart/form-data with an "audio" file', 'audio');
    }
    const audio = form.get('audio') ?? form.get('file');
    if (!(audio instanceof Blob)) throw Errors.badRequest('audio file is required', 'audio');
    const name = audio instanceof File && audio.name ? audio.name : 'voice.webm';
    const dur = Number(form.get('duration_s'));
    return api.transcribe(userId, audio, name, Number.isFinite(dur) && dur > 0 ? dur : undefined);
  },
  { limit: 'ai:voice' },
);

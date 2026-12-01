import { Errors } from '@cadence/app';
import { authed } from '../../../../../server/http';

export const maxDuration = 120;

/**
 * Photo → structured estimate. Multipart: `image` (JPEG/PNG/WebP, ≤ 5 MB) + optional `kind`
 * (`meal` | `label` | `scale` | `workout` | `auto`) and `note`. The image is never stored.
 */
export const POST = authed(
  async ({ api, userId, req }) => {
    let form: FormData;
    try {
      form = await req.formData();
    } catch {
      throw Errors.badRequest('Expected multipart/form-data with an "image" file', 'image');
    }
    const image = form.get('image') ?? form.get('file');
    if (!(image instanceof Blob)) throw Errors.badRequest('image file is required', 'image');
    return api.analyzeVision(userId, image, { kind: form.get('kind'), note: form.get('note') });
  },
  { limit: 'ai:vision' },
);

/**
 * Browser-side image preparation for `POST /api/v1/vision/analyze`.
 *
 * A photo is decoded and redrawn onto a `<canvas>`, then re-encoded as JPEG. Re-encoding from pixels is what
 * drops EXIF — GPS position, device model, capture time — so none of it leaves the device. The longest side
 * is bounded and the quality steps down until the file fits the upload budget.
 */

/** Stays under the platform's 4.5 MB request-body ceiling with room for the multipart envelope. */
export const VISION_MAX_BYTES = 4 * 1024 * 1024;
/** Refuse absurd inputs before decoding them (a decoded bitmap is far larger than its file). */
const SOURCE_MAX_BYTES = 40 * 1024 * 1024;
const MIN_QUALITY = 0.4;
const MIN_DIM = 480;

export type ImagePrepCode = 'not_image' | 'too_large' | 'decode_failed' | 'encode_failed' | 'unsupported';

export class ImagePrepError extends Error {
  readonly code: ImagePrepCode;
  constructor(code: ImagePrepCode, message: string) {
    super(message);
    this.name = 'ImagePrepError';
    this.code = code;
  }
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|avif|heic|heif)$/i;

/** True for anything a browser might hand us as a picture (some cameras report an empty MIME type). */
export function isImageFile(file: File): boolean {
  return file.type.startsWith('image/') || (file.type === '' && IMAGE_EXT.test(file.name));
}

interface Decoded {
  source: CanvasImageSource;
  width: number;
  height: number;
  release: () => void;
}

async function decode(file: File): Promise<Decoded> {
  // `imageOrientation: 'from-image'` bakes the EXIF rotation into the pixels before the tag is discarded.
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      /* fall through: some formats only decode through an <img> element */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode'));
      img.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => URL.revokeObjectURL(url) };
  } catch {
    URL.revokeObjectURL(url);
    throw new ImagePrepError('decode_failed', "This image couldn't be read. Try a JPEG or PNG.");
  }
}

function encode(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
}

function render(decoded: Decoded, longest: number): HTMLCanvasElement {
  const scale = Math.min(1, longest / Math.max(decoded.width, decoded.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(decoded.width * scale));
  canvas.height = Math.max(1, Math.round(decoded.height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new ImagePrepError('unsupported', "This browser can't prepare images.");
  // JPEG has no alpha channel: flatten transparency onto white instead of black.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * Validates, downsizes and re-encodes a photo for vision analysis.
 *
 * @returns a metadata-free `image/jpeg` file no larger than {@link VISION_MAX_BYTES}, longest side ≤ `maxDim`.
 * @throws {ImagePrepError} when the input is not a readable image or cannot be brought under the size budget.
 */
export async function prepareVisionImage(file: File, maxDim = 1280, quality = 0.82): Promise<File> {
  if (typeof document === 'undefined') throw new ImagePrepError('unsupported', 'Images can only be prepared in the browser.');
  if (!isImageFile(file)) throw new ImagePrepError('not_image', 'Choose a photo (JPEG, PNG, WebP or HEIC).');
  if (file.size === 0) throw new ImagePrepError('decode_failed', 'This image is empty.');
  if (file.size > SOURCE_MAX_BYTES) throw new ImagePrepError('too_large', 'This image is over 40 MB. Choose a smaller one.');

  const decoded = await decode(file);
  try {
    if (!(decoded.width > 0 && decoded.height > 0)) throw new ImagePrepError('decode_failed', "This image couldn't be read. Try a JPEG or PNG.");
    let longest = Math.max(MIN_DIM, Math.round(maxDim));
    let q = Math.min(0.95, Math.max(MIN_QUALITY, quality));
    for (let attempt = 0; attempt < 12; attempt++) {
      const blob = await encode(render(decoded, longest), q);
      if (!blob) throw new ImagePrepError('encode_failed', "This image couldn't be converted.");
      if (blob.size <= VISION_MAX_BYTES) {
        const base = file.name.replace(/\.[^.]+$/, '').replace(/[^\w.-]+/g, '_').slice(0, 60) || 'photo';
        return new File([blob], `${base}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
      }
      // Too heavy: step the quality down first, then the dimensions.
      if (q > MIN_QUALITY + 0.001) q = Math.max(MIN_QUALITY, q - 0.12);
      else if (longest > MIN_DIM) longest = Math.max(MIN_DIM, Math.round(longest * 0.8));
      else break;
    }
    throw new ImagePrepError('too_large', "This image couldn't be made small enough to send.");
  } finally {
    decoded.release();
  }
}

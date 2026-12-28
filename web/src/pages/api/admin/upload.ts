import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin';
import { imageSize } from 'image-size';
import { processImage } from '../../../lib/image-process';
import { json } from '../../../lib/json-response';
import { mediaBucket } from '../../../lib/media';
import { uploadWidths } from '../../../lib/picture';
import { addNote } from '../../../lib/pictures';

// On-demand: resize an uploaded image (in the Worker, via WASM) into WebP + JPEG
// variants at several widths, store them in R2, and add the picture to the library.
export const prerender = false;

const MAX_BYTES = 8 * 1024 * 1024; // cap input so the Worker resize stays within budget
// Decoding takes 4 bytes per pixel, several times over, inside a Worker's 128 MB.
// The admin screens shrink a picture to this size before sending
// (upload-image.js, the same number); one that arrives larger anyway is refused.
// At most 2400 × 2400 is about 23 MB decoded.
const MAX_SIDE = 2400;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const media = mediaBucket();
  if (!media) return json({ ok: false, error: 'Image storage is not set up yet.' }, 500);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return json({ ok: false, error: 'Bad upload.' }, 400);
  }

  const file = form.get('file');
  if (!(file instanceof File)) return json({ ok: false, error: 'No file received.' }, 400);
  if (file.type !== 'image/jpeg' && file.type !== 'image/png') {
    return json({ ok: false, error: 'Please upload a JPEG or PNG image.' }, 415);
  }
  if (file.size > MAX_BYTES) return json({ ok: false, error: 'Image is too large (max 8 MB).' }, 400);

  const bytes = await file.arrayBuffer();
  // Read the size from the file's header, before decoding any pixels.
  let width: number;
  let height: number;
  try {
    ({ width, height } = imageSize(new Uint8Array(bytes)));
  } catch {
    return json({ ok: false, error: 'Could not read that image. Please try a JPEG or PNG.' }, 422);
  }
  if (width > MAX_SIDE || height > MAX_SIDE) {
    return json({ ok: false, error: `That image is ${width} × ${height} pixels, which is too large to resize here. Please make it ${MAX_SIDE} pixels or less on its longer side and try again.` }, 413);
  }

  let processed;
  try {
    processed = await processImage(bytes, file.type, uploadWidths(width));
  } catch {
    return json({ ok: false, error: 'Could not process that image. Please try a JPEG or PNG.' }, 422);
  }

  const id = crypto.randomUUID();
  try {
    for (const v of processed.variants) {
      await media.put(`uploads/${id}-${v.width}.webp`, v.webp, { httpMetadata: { contentType: 'image/webp' } });
      await media.put(`uploads/${id}-${v.width}.jpg`, v.jpg, { httpMetadata: { contentType: 'image/jpeg' } });
    }
    const picture = await addNote(`/media/uploads/${id}-${processed.w}.jpg`, file.name, processed.w, processed.h);
    // `img` is for an editor left open since before the library (2026-12-27): without it, that
    // one would drop the picture the section had. It can go in a later release.
    return json({ ok: true, picture, img: picture.img });
  } catch (err) {
    console.error('admin/upload: store failed', err);
    return json({ ok: false, error: 'Could not save the image. Please try again.' }, 500);
  }
};

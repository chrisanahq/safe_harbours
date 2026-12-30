// Loads small image bytes for Claude vision in "Suggest edits" (lib/ai-edits.ts).
// Only reads verified site pictures (via Cloudflare's ASSETS binding) and verified
// uploads (via the MEDIA R2 bucket) — never fetches arbitrary URLs or keys.
import { env } from 'cloudflare:workers';
import { imageVariants } from '../data/image-variants';
import type { LoadedImage, PageImage } from './ai-edits';
import { mediaBucket } from './media';
import { isSitePicture, MAX_AI_IMAGES, uploadedPicture, uploadWidths } from './picture';
import { toBase64 } from './resend';

export const MAX_IMAGE_BYTES = 1_500_000;
export const MAX_TOTAL_IMAGE_BYTES = 6_000_000;

type MediaType = LoadedImage['mediaType'];

const typeFromPath = (path: string): MediaType | null => {
  if (/\.webp$/i.test(path)) return 'image/webp';
  if (/\.png$/i.test(path)) return 'image/png';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  return null;
};

/** Inspect magic bytes so disguised HTML/SVG or wrong extensions are never sent to Claude. */
export function detectImageType(bytes: Uint8Array): MediaType | null {
  if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    bytes.byteLength >= 8
    && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    bytes.byteLength >= 12
    && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/** Smallest resized width >= 480 (or largest available when smaller) so vision payloads stay small. */
function pickWidth(widths: number[]): number | undefined {
  if (widths.length === 0) return undefined;
  return widths.find((w) => w >= 480) ?? widths.at(-1);
}

const fitsLimit = (length: number): boolean => length > 0 && length <= MAX_IMAGE_BYTES;

function verifiedBytes(bytes: Uint8Array, expected: MediaType, path: string): { bytes: Uint8Array; mediaType: MediaType } | null {
  if (!fitsLimit(bytes.byteLength)) return null;
  const detected = detectImageType(bytes);
  if (detected !== expected) {
    console.warn(`[ai-images] skipped ${path}: expected ${expected}, detected ${detected ?? 'unknown'}`);
    return null;
  }
  return { bytes, mediaType: detected };
}

async function readUpload(src: string): Promise<{ bytes: Uint8Array; mediaType: MediaType } | null> {
  const up = uploadedPicture(src);
  const media = mediaBucket();
  if (!up || !media) return null;
  const w = pickWidth(uploadWidths(up.w));
  if (w === undefined) return null;
  for (const [ext, expected] of [['webp', 'image/webp'], ['jpg', 'image/jpeg']] as const) {
    const key = `uploads/${up.id}-${w}.${ext}`;
    const obj = await media.get(key);
    if (!obj || obj.size > MAX_IMAGE_BYTES) continue;
    const verified = verifiedBytes(new Uint8Array(await obj.arrayBuffer()), expected, key);
    if (verified) return verified;
  }
  return null;
}

async function readSitePicture(src: string, origin: string): Promise<{ bytes: Uint8Array; mediaType: MediaType } | null> {
  if (!isSitePicture(src)) return null;
  const assets = (env as unknown as { ASSETS?: { fetch: typeof fetch } }).ASSETS;
  if (!assets) return null;
  const candidates: string[] = [];
  if (Object.hasOwn(imageVariants, src)) {
    const w = pickWidth(imageVariants[src]);
    if (w !== undefined) candidates.push(`${src.replace(/\.(jpe?g|png)$/i, '')}-${w}.webp`);
  }
  candidates.push(src);
  for (const path of candidates) {
    const expected = typeFromPath(path);
    if (!expected) continue;
    const res = await assets.fetch(new URL(path, origin));
    if (!res.ok) continue;
    const headerLen = Number(res.headers.get('content-length') ?? '');
    if (Number.isFinite(headerLen) && headerLen > MAX_IMAGE_BYTES) continue;
    const verified = verifiedBytes(new Uint8Array(await res.arrayBuffer()), expected, path);
    if (verified) return verified;
  }
  return null;
}

/** Load up to MAX_AI_IMAGES verified pictures within MAX_TOTAL_IMAGE_BYTES; skips invalid or oversized ones. */
export async function loadAiImages(images: readonly PageImage[], origin: string): Promise<LoadedImage[]> {
  const picked = images.slice(0, MAX_AI_IMAGES);
  const fetched = await Promise.all(picked.map(async (img) => {
    try {
      const found = uploadedPicture(img.src) ? await readUpload(img.src) : await readSitePicture(img.src, origin);
      return found ? { id: img.id, ...found } : null;
    } catch (err) {
      console.error(`[ai-images] failed to load ${img.src}`, err);
      return null;
    }
  }));
  const out: LoadedImage[] = [];
  let total = 0;
  for (const item of fetched) {
    if (!item) continue;
    if (total + item.bytes.byteLength > MAX_TOTAL_IMAGE_BYTES) break;
    total += item.bytes.byteLength;
    out.push({ id: item.id, mediaType: item.mediaType, data: toBase64(item.bytes) });
  }
  return out;
}

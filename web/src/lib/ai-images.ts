// Loads small image bytes for Claude vision in "Suggest edits" (lib/ai-edits.ts).
// Only reads verified site pictures (via Cloudflare's ASSETS binding) and verified
// uploads (via the MEDIA R2 bucket) — never fetches arbitrary URLs or keys.
import { env } from 'cloudflare:workers';
import { imageVariants } from '../data/image-variants';
import type { LoadedImage, PageImage } from './ai-edits';
import { mediaBucket } from './media';
import { isSitePicture, uploadedPicture, uploadWidths } from './picture';

const MAX_IMAGES = 15;
const MAX_IMAGE_BYTES = 1_500_000;
const ALLOWED_TYPES = new Set<LoadedImage['mediaType']>(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

type MediaType = LoadedImage['mediaType'];

const typeFromHeader = (value: string | null): MediaType | null => {
  const mime = (value ?? '').split(';')[0].trim().toLowerCase() as MediaType;
  return ALLOWED_TYPES.has(mime) ? mime : null;
};

const typeFromPath = (path: string): MediaType | null => {
  if (/\.webp$/i.test(path)) return 'image/webp';
  if (/\.png$/i.test(path)) return 'image/png';
  if (/\.jpe?g$/i.test(path)) return 'image/jpeg';
  if (/\.gif$/i.test(path)) return 'image/gif';
  return null;
};

function toBase64(bytes: Uint8Array): string {
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/** Smallest resized width >= 480 (or largest available when smaller) so vision payloads stay small. */
function pickWidth(widths: number[]): number | undefined {
  if (widths.length === 0) return undefined;
  return widths.find((w) => w >= 480) ?? widths.at(-1);
}

async function readUpload(src: string): Promise<{ bytes: Uint8Array; mediaType: MediaType } | null> {
  const up = uploadedPicture(src);
  const media = mediaBucket();
  if (!up || !media) return null;
  const w = pickWidth(uploadWidths(up.w)) ?? up.w;
  for (const [ext, mediaType] of [['webp', 'image/webp'], ['jpg', 'image/jpeg']] as const) {
    const obj = await media.get(`uploads/${up.id}-${w}.${ext}`);
    if (!obj) continue;
    const bytes = new Uint8Array(await obj.arrayBuffer());
    if (bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE_BYTES) return { bytes, mediaType };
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
    const res = await assets.fetch(new URL(path, origin));
    if (!res.ok) continue;
    const mediaType = typeFromHeader(res.headers.get('content-type')) ?? typeFromPath(path);
    if (!mediaType) continue;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > 0 && bytes.byteLength <= MAX_IMAGE_BYTES) return { bytes, mediaType };
  }
  return null;
}

/** Load up to MAX_IMAGES verified pictures for Claude vision; skips any missing or oversized one. */
export async function loadAiImages(images: readonly PageImage[], origin: string): Promise<LoadedImage[]> {
  const picked = images.slice(0, MAX_IMAGES);
  const loaded = await Promise.all(picked.map(async (img): Promise<LoadedImage | null> => {
    try {
      const found = uploadedPicture(img.src) ? await readUpload(img.src) : await readSitePicture(img.src, origin);
      if (!found) return null;
      return { id: img.id, mediaType: found.mediaType, data: toBase64(found.bytes) };
    } catch (err) {
      console.error(`[ai-images] failed to load ${img.src}`, err);
      return null;
    }
  }));
  return loaded.filter((v): v is LoadedImage => v !== null);
}

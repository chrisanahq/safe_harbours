// Picture addresses: every size of a picture can be worked out from its one address,
// so that address is all that is ever stored or chosen. Two kinds:
//   /media/uploads/<id>-<width>.jpg   uploaded in the editor (pages/api/admin/upload.ts)
//   /assets/uploads/…                 a file of the site (data/site-pictures.ts)
// No imports from cloudflare:workers here, so it can be tested on its own.
import { imageVariants } from '../data/image-variants';
import { sitePictures } from '../data/site-pictures';
import type { ZigImage } from './content';

/** Max length of an image alt description across the picture library and Suggest edits. */
export const MAX_ALT = 300;
/** Max images without alt text inspected per Suggest edits request. */
export const MAX_AI_IMAGES = 15;
/** Allowed site or uploaded image paths sent to Suggest edits. */
export const IMAGE_SRC_RE = /^\/(?:assets|media)\/uploads\/[^\s?#]{1,300}$/;

/** The widths an uploaded picture is stored at: these, up to its own, and its own. */
const WIDTHS = [480, 768, 1024, 1536];
export const uploadWidths = (width: number): number[] => [...WIDTHS.filter((w) => w < width), width];

const UPLOADED = /^\/media\/uploads\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})-(\d{1,4})\.jpg$/;
/** An uploaded picture's id and width, or null when the address is not one. */
export function uploadedPicture(src: string): { id: string; w: number } | null {
  const m = UPLOADED.exec(src);
  return m && { id: m[1], w: Number(m[2]) };
}
export const isSitePicture = (src: string): boolean => sitePictures.some(([s]) => s === src);

const set = (base: string, widths: number[], type: string) => widths.map((w) => `${base}-${w}.${type} ${w}w`).join(', ');

/**
 * What a section shows in one of its fields until an editor chooses another picture:
 * the ones the site was built with. A section whose layout hides its picture
 * (showImage: false) shows none.
 */
export const STANDARD_PICTURES = {
  cta: { kind: 'cta', field: 'img', src: '/assets/uploads/2024/10/GetStarted-Global.png' },
  contact: { kind: 'contactHero', field: 'img', src: '/assets/uploads/2024/10/Interview-ContactUs.png' },
  safety: { kind: 'safety', field: 'img', src: '/assets/uploads/2024/10/Family2-1.png' },
  home: { kind: 'homeHero', field: 'img', src: '/assets/uploads/2024/10/Family-Home-e1728610237634.png' },
  /** Behind the title of the home page on a phone, where a computer plays the video. */
  homePhone: { kind: 'homeHero', field: 'bg', src: '/assets/uploads/2024/10/Hero-Mobile-1-scaled-e1728576191410.jpg' },
} as const;

/** A picture with all its sizes, as a section stores it and CmsImage draws it. */
export function pictureImg(src: string, w?: number, h?: number, alt = ''): ZigImage {
  const up = uploadedPicture(src);
  const size = sitePictures.find(([s]) => s === src);
  const img: ZigImage = { w: w ?? up?.w ?? size?.[1], h: h ?? size?.[2], jpg: src };
  if (up) {
    const base = `/media/uploads/${up.id}`;
    img.webpset = set(base, uploadWidths(up.w), 'webp');
    img.jpgset = set(base, uploadWidths(up.w), 'jpg');
  } else if (Object.hasOwn(imageVariants, src)) {
    const base = src.replace(/\.(jpe?g|png)$/i, '');
    img.avif = set(base, imageVariants[src], 'avif');
    img.webp = set(base, imageVariants[src], 'webp');
  }
  if (alt) img.alt = alt;
  return img;
}

/** CSS for a picture behind something that is up to `maxWidth` wide, in the smallest format the browser reads. */
export function bgImageSet(src: string, maxWidth = 1920): string {
  const up = uploadedPicture(src);
  const widths = up ? uploadWidths(up.w) : Object.hasOwn(imageVariants, src) ? imageVariants[src] : [];
  if (!widths.length) return `url("${src}")`; // no other sizes: the file itself
  // An upload has few sizes: the first that is wide enough, so that it stays sharp.
  const pick = up ? (widths.find((w) => w >= maxWidth) ?? up.w) : (widths.filter((w) => w <= maxWidth).pop() ?? widths[0]);
  if (up) return `image-set(url("/media/uploads/${up.id}-${pick}.webp") type("image/webp"), url("/media/uploads/${up.id}-${pick}.jpg") type("image/jpeg"))`;
  const base = src.replace(/\.(jpe?g|png)$/i, '');
  return `image-set(url("${base}-${pick}.avif") type("image/avif"), url("${base}-${pick}.webp") type("image/webp"), url("${src}"))`;
}

/** A section's stored background as the page uses it: one the editor chose (url('/…')) gets its best size. Older ones are drawn as stored. */
export function background(css: string, maxWidth = 1920): string {
  const chosen = /^url\('(\/(?!\/)[^']+)'\)$/.exec(css);
  return chosen ? bgImageSet(chosen[1], maxWidth) : css;
}

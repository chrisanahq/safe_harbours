// What the WordPress theme shows around an article: a "Contents" list of its
// section headings (each heading given an id to link to) and its reading time.
// Works on an article body as stored. A heading there is `<h2>`, `<h2 style=…>`
// (lib/sanitize.ts keeps only those), or, in the articles first captured from
// WordPress (db/seed-articles.sql), `<h2 id="…">` with WordPress's own id.
import { decodeHTML } from 'entities';
import { pictureImg } from './picture';
import { toPlainText } from './sanitize';

export interface Heading {
  id: string;
  text: string;
}

const H2 = /<h2(\s[^>]*)?>([\s\S]*?)<\/h2>/g;
const OWN_ID = /\sid="([^"]*)"/;

/**
 * A heading's id, made as WordPress makes them, so links to its articles' sections
 * keep working: lower case, every character but letters, digits, spaces and
 * dashes dropped, each space a dash ("Family & Child" → "family--child").
 */
export function headingId(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().replace(/\s/g, '-');
}

// Ids the article page already uses elsewhere (the skip link's target, the
// cookie notice, the contents list, the footer's newsletter form): a heading
// must not take them.
const PAGE_IDS = ['content', 'consent', 'consent-accept', 'consent-decline', 'blog-toc-title', 'nl-name', 'nl-email'];

/** A heading's words: tags dropped (a line break is a space), entities read, spaces collapsed. "10<sup>th</sup>" reads "10th". */
const headingText = (inner: string) =>
  decodeHTML(inner.replace(/<br\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();

/** The body with an id on every section heading, and the headings in order, for the Contents list. */
export function withContents(body: string): { body: string; headings: Heading[] } {
  const headings: Heading[] = [];
  const used = new Set<string>(PAGE_IDS);
  const out = body.replace(H2, (whole, attrs: string | undefined, inner: string) => {
    const text = headingText(inner);
    if (!text) return whole;
    // A heading that has its own id (WordPress's) keeps it.
    const own = OWN_ID.exec(attrs ?? '')?.[1];
    if (own && !used.has(own)) {
      used.add(own);
      headings.push({ id: own, text });
      return whole;
    }
    const base = headingId(text) || 'section';
    let id = base;
    for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
    used.add(id);
    headings.push({ id, text });
    return `<h2${(attrs ?? '').replace(OWN_ID, '')} id="${id}">${inner}</h2>`;
  });
  return { body: out, headings };
}

/** Words read in a minute, a common figure for reading on screen. */
const WORDS_PER_MINUTE = 200;

/** Minutes to read the body, at least 1. */
export function readingMinutes(body: string): number {
  const words = decodeHTML(toPlainText(body)).split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / WORDS_PER_MINUTE));
}

const IMG = /<img\b([^>]*)>/g;
const attr = (attrs: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(attrs)?.[1] ?? '';

/** The body with every picture in the sizes and formats a browser can choose from. Stored, it is only its address, size and description. */
export function withPictures(body: string): string {
  return body.replace(IMG, (_whole, attrs: string) => {
    const [w, h] = [Number(attr(attrs, 'width')) || undefined, Number(attr(attrs, 'height')) || undefined];
    const img = pictureImg(attr(attrs, 'src'), w, h);
    const sizes = '(max-width: 800px) 100vw, 750px';
    const size = [w && ` width="${w}"`, h && ` height="${h}"`].filter(Boolean).join('');
    const source = (type: string, set?: string) => (set ? `<source type="image/${type}" srcset="${set}" sizes="${sizes}">` : '');
    return `<picture>${source('avif', img.avif)}${source('webp', img.webpset ?? img.webp)}<img src="${img.jpg}" alt="${attr(attrs, 'alt')}"${size} loading="lazy" decoding="async"></picture>`;
  });
}

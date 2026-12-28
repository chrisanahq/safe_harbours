// What the WordPress theme shows around an article: a "Contents" list of its
// section headings (each heading given an id to link to) and its reading time.
// Works on an article body as stored. A heading there is `<h2>`, `<h2 style=…>`
// (lib/sanitize.ts keeps only those), or, in the articles first captured from
// WordPress (db/seed-articles.sql), `<h2 id="…">` with WordPress's own id.
import { decodeHTML } from 'entities';
import { pictureImg } from './picture';

export interface Heading {
  id: string;
  text: string;
}

const H2 = /<h2(\s[^>]*)?>([\s\S]*?)<\/h2>/g;
const OWN_ID = /\sid="([^"]*)"/;
// Block-level tags & line breaks separate words; inline tags (<a>, <strong>, <sup>…)
// are dropped without inserting stray spaces before punctuation ("contact page, 10th").
const BLOCK_TAG = /<\/?(?:address|article|aside|blockquote|br|dd|div|dl|dt|figcaption|figure|footer|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)(?:\s[^<>]*)?\/?>/gi;
const ANY_TAG = /<!--[\s\S]*?-->|<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;

/**
 * Strip HTML to readable plain text with entities decoded. Block boundaries and
 * `<br>` become spaces; inline tags disappear without introducing spaces before
 * punctuation. Shared by article headings, word counts, JSON-LD, and SEO checks.
 */
export function cleanHtmlText(html = ''): string {
  return decodeHTML(html.replace(BLOCK_TAG, ' ').replace(ANY_TAG, ''))
    .replace(/\u00a0/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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

/** The body with an id on every section heading, and the headings in order, for the Contents list. */
export function withContents(body: string): { body: string; headings: Heading[] } {
  const headings: Heading[] = [];
  const used = new Set<string>(PAGE_IDS);
  const out = body.replace(H2, (whole, attrs: string | undefined, inner: string) => {
    const text = cleanHtmlText(inner);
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

/** Total readable words in an HTML body (shared by readingMinutes and Article JSON-LD). */
export function wordCount(body: string): number {
  const text = cleanHtmlText(body);
  return text ? text.split(/\s+/).length : 0;
}

/** Minutes to read the body, at least 1. */
export function readingMinutes(body: string): number {
  return Math.max(1, Math.round(wordCount(body) / WORDS_PER_MINUTE));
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

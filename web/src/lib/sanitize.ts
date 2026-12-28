// Sanitizes editor-authored rich text against a fixed allowlist, using the
// `xss` library (a parser-based, vetted sanitizer). Pure JS, so it runs in both
// Node (dev) and the Workers runtime (prod) — DOMPurify needs a DOM and won't.
// The tags are the shapes the editor (Lexical) emits: inline formatting, simple
// blocks, quotes and tables. Everything else is unwrapped, and `xss` blocks
// dangerous href schemes (javascript:, etc.) itself. The only style kept is a
// centred, right-aligned or justified text alignment.
//
// web/import/ (the WordPress article import) runs this file directly in Node.
// Keep it free of imports from other files in src/, or that import breaks.
import { FilterXSS } from 'xss';

const ALIGN = ['style'];

const TAGS = {
  a: ['href', 'target', 'rel'],
  b: [],
  strong: [],
  i: [],
  em: [],
  u: [],
  br: [],
  hr: [],
  sup: [],
  sub: [],
  p: ALIGN,
  h2: ALIGN,
  h3: ALIGN,
  h4: ALIGN,
  blockquote: ALIGN,
  ul: [],
  ol: ['start'],
  li: ALIGN,
  table: [],
  thead: [],
  tbody: [],
  tr: [],
  th: ['colspan', 'rowspan', 'style'],
  td: ['colspan', 'rowspan', 'style'],
};

/** A picture's address in an article: an uploaded one or a file of the site, never another website's. */
export const PICTURE_ADDRESS = /^\/(?:media\/uploads|assets\/uploads)\/[\w\-./]+\.(?:jpe?g|png)$/i;

const filterFor = (whiteList: Record<string, string[]>) => new FilterXSS({
  whiteList,
  // The one style kept is a non-default text alignment. Returning '' drops the
  // attribute, so a tag whose style held nothing we keep ends up with no style at all.
  onTagAttr: (tag, name, value, isWhiteAttr) => {
    if (!isWhiteAttr) return undefined;
    // A cell may span a few rows or columns; anything else is dropped.
    if (name === 'colspan' || name === 'rowspan') return /^[1-9]\d?$/.test(value) ? `${name}="${value}"` : '';
    // A numbered list may go on from an earlier one.
    if (name === 'start') return /^[1-9]\d{0,2}$/.test(value) ? `start="${value}"` : '';
    if (tag === 'img' && name === 'src') return PICTURE_ADDRESS.test(value) && !value.includes('..') ? `src="${value}"` : '';
    if (name === 'width' || name === 'height') return /^[1-9]\d{0,4}$/.test(value) ? `${name}="${value}"` : '';
    if (name !== 'style') return undefined;
    const align = /(?:^|;)\s*text-align\s*:\s*(center|right|justify)\s*(?:;|$)/i.exec(value);
    return align ? `style="text-align:${align[1].toLowerCase()};"` : '';
  },
  stripIgnoreTag: true, // drop disallowed tags, keep their text
  stripIgnoreTagBody: ['script', 'style'], // drop these tags AND their content
});
const filter = filterFor(TAGS);
/** An article may also hold pictures between its paragraphs. */
const articleFilter = filterFor({ ...TAGS, figure: [], img: ['src', 'alt', 'width', 'height'] });

// The editor wraps the first line of every table cell in a paragraph, which
// brings a paragraph's bottom gap with it: an edited table grew about 8% taller
// than the same table before the edit. The tables this site holds were written
// with a cell's first line directly in the cell, so store it that way. Runs on
// the sanitiser's own output, where a tag can no longer contain a stray ">".
// The paragraph must be complete inside its cell: the match may not run past
// another paragraph, cell, row or table tag, so an unclosed <p> is left alone.
// A paragraph that ends in a blank line has a line break more than it shows. Without the
// paragraph, and with something after it in the cell, the editor would read that one as
// another blank line, one more at every save, so it goes too. At the end of the cell the
// editor skips it itself, and a line break alone is the blank line.
const CELL_FIRST_PARAGRAPH = /(<t[dh]\b[^>]*>)<p>((?:(?!<\/?(?:table|thead|tbody|tr|t[dh]|p)\b)[\s\S])*?)<\/p>(\s*<\/t[dh]>)?/g;
const cellsAsStored = (html: string) =>
  html.replace(CELL_FIRST_PARAGRAPH, (_all, cell: string, line: string, end?: string) => cell + (end ? line + end : line.replace(/([\s\S])<br\s*\/?>$/, '$1')));

/** Sanitize rich HTML to the allowlist (safe to render via set:html). */
export function sanitizeRich(html = ''): string {
  return html ? cellsAsStored(filter.process(html)) : '';
}

/** The same for an article's text, which may hold pictures. One without an address the site can show is dropped. */
export function sanitizeArticle(html = ''): string {
  return html
    ? cellsAsStored(articleFilter.process(html))
        .replace(/<img\b(?![^>]*\ssrc=")[^>]*>/g, '')
        .replace(/<figure>\s*<\/figure>/g, '')
    : '';
}

function safeHref(h: string): boolean {
  const v = h.trim().toLowerCase();
  // A site path starts with one slash. Two slashes would be another site, and so
  // would a backslash, or a tab or line break (browsers drop those, so "/<tab>/x"
  // reads as "//x"). An ordinary space is fine: "/images/hero photo.jpg".
  const sitePath = /^\/(?![/\\])[^\t\r\n\\]*$/.test(v);
  return v.startsWith('http://') || v.startsWith('https://') || v.startsWith('mailto:') || v.startsWith('tel:') || sitePath || v.startsWith('#');
}

/** Return the URL only if it uses a safe scheme, else '' (for href/link fields). */
export function sanitizeUrl(url = ''): string {
  return safeHref(url) ? url.trim() : '';
}

/** The digits of a phone number, without the country code: "+1 905…" and "905…" are the same number. */
export function phoneDigits(text: string): string {
  return text.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
}

/** The link that dials a phone number, or '' when the text isn't exactly one 10-digit number (an extension, two numbers, words). */
export function phoneHref(text: string): string {
  return /^\s*\+?[\d\s().-]+$/.test(text) && phoneDigits(text).length === 10 ? `tel:+1${phoneDigits(text)}` : '';
}

/**
 * A link as people type it, completed to a full address: "example.org" gets
 * https://, "info@example.org" mailto:, a phone number tel:, and "contact-us" its
 * leading slash. Anything else comes back as typed; sanitizeUrl still decides
 * whether it may be used.
 */
export function completeUrl(typed: string): string {
  // A scheme in capitals ("Https://") passes the check below, but the text cleaner would empty it.
  const s = typed.trim().replace(/^[a-z]+:/i, (scheme) => scheme.toLowerCase());
  if (s === '' || safeHref(s)) return s;
  if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(s)) return `mailto:${s}`;
  if (/^\+?[\d\s().-]+$/.test(s)) return phoneHref(s) || s;
  if (/^(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(s)) return `https://${s}`;
  if (/^[a-z0-9-]+(?:\/[a-z0-9-]+)*\/?(?:[?#]\S*)?$/i.test(s)) return `/${s}`;
  return s;
}

// A tag (or comment), and only that: "ages <5 and >12" and "Sam <sam@example.org>"
// are words, and must not disappear when saved. What is left is still text, so
// it is always printed escaped, never as markup.
const TAG = /<!--[\s\S]*?-->|<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>/gi;

/** Flatten any markup to plain text (for title/label fields). */
export function toPlainText(html = ''): string {
  return html
    .replace(TAG, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

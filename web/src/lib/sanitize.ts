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

const filter = new FilterXSS({
  whiteList: {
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
    ol: [],
    li: ALIGN,
    table: [],
    thead: [],
    tbody: [],
    tr: [],
    th: ['colspan', 'rowspan', 'style'],
    td: ['colspan', 'rowspan', 'style'],
  },
  // The one style kept is a non-default text alignment. Returning '' drops the
  // attribute, so a tag whose style held nothing we keep ends up with no style at all.
  onTagAttr: (_tag, name, value, isWhiteAttr) => {
    if (!isWhiteAttr) return undefined;
    // A cell may span a few rows or columns; anything else is dropped.
    if (name === 'colspan' || name === 'rowspan') return /^[1-9]\d?$/.test(value) ? `${name}="${value}"` : '';
    if (name !== 'style') return undefined;
    const align = /(?:^|;)\s*text-align\s*:\s*(center|right|justify)\s*(?:;|$)/i.exec(value);
    return align ? `style="text-align:${align[1].toLowerCase()};"` : '';
  },
  stripIgnoreTag: true, // drop disallowed tags, keep their text
  stripIgnoreTagBody: ['script', 'style'], // drop these tags AND their content
});

// The editor wraps the first line of every table cell in a paragraph, which
// brings a paragraph's bottom gap with it: an edited table grew about 8% taller
// than the same table before the edit. The tables this site holds were written
// with a cell's first line directly in the cell, so store it that way. Runs on
// the sanitiser's own output, where a tag can no longer contain a stray ">".
// The paragraph must be complete inside its cell: the match may not run past
// another paragraph, cell, row or table tag, so an unclosed <p> is left alone.
const CELL_FIRST_PARAGRAPH = /(<t[dh]\b[^>]*>)<p>((?:(?!<\/?(?:table|thead|tbody|tr|t[dh]|p)\b)[\s\S])*?)<\/p>/g;

/** Sanitize rich HTML to the allowlist (safe to render via set:html). */
export function sanitizeRich(html = ''): string {
  return html ? filter.process(html).replace(CELL_FIRST_PARAGRAPH, '$1$2') : '';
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

/**
 * A link as people type it, completed to a full address: "example.org" gets
 * https://, "info@example.org" mailto:, a phone number tel:, and "contact-us" its
 * leading slash. Anything else comes back as typed; sanitizeUrl still decides
 * whether it may be used.
 */
export function completeUrl(typed: string): string {
  const s = typed.trim();
  if (s === '' || safeHref(s)) return s;
  if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(s)) return `mailto:${s}`;
  if (/^\+?[\d\s().-]+$/.test(s)) {
    const digits = s.replace(/\D/g, '').replace(/^1(?=\d{10}$)/, '');
    return digits.length === 10 ? `tel:+1${digits}` : s;
  }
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

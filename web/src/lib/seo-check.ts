// Shared Search (Yoast-style) & AI Citation (GEO/AEO) evaluation engine.
//
// Pure TypeScript with zero Worker/Node imports so it runs identically in:
//   • the browser editors (bundled by Vite via lib/seo-panel-client.ts),
//   • the /admin/seo site-wide audit screen (SSR),
//   • unit tests (Vitest).
//
// Grounded in:
//   • Yoast SEO & readability criteria (yoast.com/features/seo-analysis/)
//   • Google Search Central structured data & AI search guidance
//   • Princeton/IIT Delhi GEO research (direct answers, concrete facts & quotes
//     improve AI citation rates; keyword stuffing lowers them).
import { decodeHTML } from 'entities';
import { site } from '../data/site';
import { cleanDate, type KindAndBody } from './blocks';
import { jobOf } from './job-pages';
import { isRecord } from './plain-object';
import { toPlainText } from './sanitize';
import { normalizePhrase, SITE_DESC, type SeoKind } from './seo-meta';

export type CheckStatus = 'good' | 'ok' | 'bad';
export type CheckCategory = 'search' | 'ai';

export interface SeoCheckItem {
  id: string;
  category: CheckCategory;
  status: CheckStatus;
  label: string;
  detail: string;
}

export interface CategorySummary {
  status: CheckStatus;
  passed: number;
  total: number;
  items: SeoCheckItem[];
}

export interface SeoStats {
  wordCount: number;
  headingCount: number;
  faqCount: number;
  imagesTotal: number;
  imagesMissingAlt: number;
  internalLinks: number;
  externalLinks: number;
}

export interface SeoReport {
  search: CategorySummary;
  ai: CategorySummary;
  snippet: {
    title: string;
    url: string;
    description: string;
    truncated: boolean;
    usingFallbackDesc: boolean;
  };
  stats: SeoStats;
  /** Compact plain-text extract for the optional "Ask AI to review" endpoint. */
  plainText: string;
  headings: string[];
}

export interface ExtractedContent {
  h1s: string[];
  subheadings: string[];
  paragraphs: string[];
  fullText: string;
  wordCount: number;
  listItemCount: number;
  faqCount: number;
  images: { src: string; alt: string }[];
  internalLinks: string[];
  externalLinks: string[];
  hasQuotes: boolean;
  hasConcreteNumbers: boolean;
  hasLocationGrounding: boolean;
  hasOrgMention: boolean;
  schemas: string[];
  jobMissingPosted: boolean;
}

export interface EvaluateInput {
  kind: SeoKind;
  /** Key (for fixed pages) or slug (for campaigns & articles). */
  item: string;
  /** Live path on the site, e.g. '/about-fostering' or '/resources/my-post'. */
  path: string;
  /** Effective search title (<title>). */
  title: string;
  /** Effective search description (<meta name="description">). */
  description: string;
  /** True when the page has no description of its own and falls back to SITE_DESC. */
  usingFallbackDesc?: boolean;
  /** Optional saved/typed focus phrase (Yoast Focus Keyphrase). */
  focusPhrase?: string;
  /** Names of other existing pages targeting the same focus phrase. */
  duplicateFocusPeers?: string[];
  /** True when `<meta robots noindex>` is emitted. */
  noindex?: boolean;
  /** For fixed & campaign pages: their ordered sections. */
  blocks?: KindAndBody[];
  /** For resource articles: their metadata & HTML body. */
  article?: {
    title: string;
    excerpt: string;
    body: string;
    heroImage: string;
    author: string;
    date: string;
    category: string;
    related: string[];
    indexOrder: number | null;
    featured: boolean;
  };
}

// Utility / action pages where brief, focused copy is intentional.
const BRIEF_PAGES = new Set(['contact-us', 'book-an-appointment', 'thank-you-fostering', 'resources']);
const LEGAL_PAGES = new Set(['privacy-policy', 'terms-conditions', 'complaints']);
const STOP_WORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'to', 'with', 'your']);

const QUESTION_HEADING_RE = /^(?:how|what|who|when|where|why|can|do|does|is|are|will|should|could)\b/i;
const LOCATION_RE = /\b(?:ontario|hamilton|toronto|mississauga|burlington|oakville|niagara|brantford|canada|canadian|cyfsa|regulation\s*155)\b/i;
const ORG_RE = /\bsafe harbours\b/i;
const NUMBER_FACT_RE = /(?:\b24\/7\b|\$\s?\d|\b\d+(?:\.\d+)?%|\b\d+\+?\s*(?:years?|hours?|days?|weeks?|months?|steps?|families|children|youth|agencies|homes|programs|minutes)\b)/i;

const OWN_HOST = new URL(site.url).hostname.replace(/^www\./, '');

/** Decode HTML entities and collapse markup to clean plain text. */
export function cleanWords(html = ''): string {
  return decodeHTML(toPlainText(html)).replace(/\s+/g, ' ').trim();
}

function wordsOf(text: string): string[] {
  const cleaned = text.replace(/[^\p{L}\p{N}'-]+/gu, ' ').trim();
  return cleaned ? cleaned.split(/\s+/) : [];
}

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => wordsOf(s).length >= 3);
}

function isInternalHref(raw: string): boolean {
  const href = raw.trim();
  if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return false;
  if (/^\/(?!\/)/.test(href)) return true;
  try {
    const host = new URL(href).hostname.replace(/^www\./, '');
    return host === OWN_HOST;
  } catch {
    return false;
  }
}

function isExternalHref(raw: string): boolean {
  const href = raw.trim();
  if (!/^https?:\/\//i.test(href)) return false;
  try {
    const host = new URL(href).hostname.replace(/^www\./, '');
    return host !== OWN_HOST;
  } catch {
    return false;
  }
}

function recordLink(href: unknown, internal: Set<string>, external: Set<string>): void {
  if (typeof href !== 'string') return;
  const trimmed = href.trim();
  if (isInternalHref(trimmed)) internal.add(trimmed);
  else if (isExternalHref(trimmed)) external.add(trimmed);
}

function extractFromHtml(
  html: string,
  out: {
    subheadings: string[];
    paragraphs: string[];
    listItems: number;
    images: { src: string; alt: string }[];
    internal: Set<string>;
    external: Set<string>;
    hasQuotes: boolean;
  },
): void {
  if (!html) return;

  // Subheadings inside rich text (h2-h4)
  const headingRe = /<h([2-4])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = headingRe.exec(html)) !== null) {
    const t = cleanWords(m[2]);
    if (t) out.subheadings.push(t);
  }

  // Blockquotes
  if (/<blockquote\b/i.test(html)) out.hasQuotes = true;

  // List items & tables count as structured/scannable items
  const liMatches = html.match(/<li\b/gi);
  if (liMatches) out.listItems += liMatches.length;
  const trMatches = html.match(/<tr\b/gi);
  if (trMatches && trMatches.length >= 2) out.listItems += trMatches.length - 1;

  // Paragraphs (and list items when there are no <p> tags)
  const paraRe = /<(?:p|blockquote)(?:\s[^>]*)?>([\s\S]*?)<\/(?:p|blockquote)>/gi;
  let foundPara = false;
  while ((m = paraRe.exec(html)) !== null) {
    const t = cleanWords(m[1]);
    if (t) {
      out.paragraphs.push(t);
      foundPara = true;
    }
  }
  if (!foundPara) {
    const stripped = cleanWords(html.replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, ' '));
    if (stripped) out.paragraphs.push(stripped);
  }

  // Links inside rich text
  const hrefRe = /<a\b[^>]*?\shref=(["'])(.*?)\1/gi;
  while ((m = hrefRe.exec(html)) !== null) {
    recordLink(decodeHTML(m[2]), out.internal, out.external);
  }

  // Inline images (articles)
  const imgRe = /<img\b([^>]*)>/gi;
  while ((m = imgRe.exec(html)) !== null) {
    const attrs = m[1];
    const src = /\ssrc=(["'])(.*?)\1/i.exec(attrs)?.[2] ?? '';
    const alt = decodeHTML(/\salt=(["'])(.*?)\1/i.exec(attrs)?.[2] ?? '').trim();
    if (src) out.images.push({ src, alt });
  }
}

function recordZigImage(v: unknown, images: { src: string; alt: string }[]): void {
  if (!isRecord(v)) return;
  const src =
    (typeof v.jpg === 'string' && v.jpg) ||
    (typeof v.src === 'string' && v.src) ||
    (typeof v.webp === 'string' && v.webp) ||
    (typeof v.webpset === 'string' && v.webpset) ||
    '';
  if (!src) return;
  const alt = typeof v.alt === 'string' ? cleanWords(v.alt) : '';
  images.push({ src, alt });
}

function textVal(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? cleanWords(v) : '';
}

function rawStr(data: Record<string, unknown>, key: string): string {
  const v = data[key];
  return typeof v === 'string' ? v : '';
}

/** Extract structured SEO/AI signals from a block-composed page (main or campaign). */
export function extractFromBlocks(blocks: KindAndBody[], path: string): ExtractedContent {
  const h1s: string[] = [];
  const subheadings: string[] = [];
  const paragraphs: string[] = [];
  const images: { src: string; alt: string }[] = [];
  const internal = new Set<string>();
  const external = new Set<string>();
  const extraTextParts: string[] = [];
  let listItemCount = 0;
  let faqCount = 0;
  let hasQuotes = false;
  let jobMissingPosted = false;
  const schemas = new Set<string>(['Organization']);

  const htmlCollector = {
    subheadings,
    paragraphs,
    listItems: 0,
    images,
    internal,
    external,
    hasQuotes: false,
  };

  const addHtml = (html: string) => {
    htmlCollector.listItems = 0;
    htmlCollector.hasQuotes = false;
    extractFromHtml(html, htmlCollector);
    listItemCount += htmlCollector.listItems;
    if (htmlCollector.hasQuotes) hasQuotes = true;
  };

  for (const block of blocks) {
    let data: unknown;
    try {
      data = JSON.parse(block.body);
    } catch {
      continue;
    }
    if (!isRecord(data)) continue;

    switch (block.kind) {
      case 'hero':
      case 'heroForm': {
        const h = textVal(data, 'heading');
        if (h) h1s.push(h);
        const lead = textVal(data, 'lead');
        if (lead) extraTextParts.push(lead);
        addHtml(rawStr(data, 'intro'));
        break;
      }
      case 'homeHero': {
        const h = textVal(data, 'heading');
        if (h) h1s.push(h);
        addHtml(rawStr(data, 'intro'));
        const fh = textVal(data, 'featureHeading');
        if (fh) subheadings.push(fh);
        addHtml(rawStr(data, 'featureBody'));
        recordZigImage(data.img, images);
        break;
      }
      case 'contactHero': {
        const h = textVal(data, 'heading');
        if (h) h1s.push(h);
        addHtml(rawStr(data, 'description'));
        const addr = textVal(data, 'address');
        if (addr) extraTextParts.push(addr);
        if (data.showImage !== false) recordZigImage(data.img, images);
        break;
      }
      case 'textBlock': {
        const h = textVal(data, 'heading');
        if (h) {
          if (h1s.length === 0) h1s.push(h);
          else subheadings.push(h);
        }
        addHtml(rawStr(data, 'body'));
        break;
      }
      case 'heading': {
        const h = textVal(data, 'text');
        if (h) subheadings.push(h);
        break;
      }
      case 'text': {
        addHtml(rawStr(data, 'html'));
        break;
      }
      case 'banner':
      case 'imageText':
      case 'imageBlock': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        addHtml(rawStr(data, 'body'));
        recordZigImage(data.img, images);
        break;
      }
      case 'cta':
      case 'introBand': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        addHtml(rawStr(data, 'body'));
        recordLink(data.href, internal, external);
        recordZigImage(data.img, images);
        break;
      }
      case 'valueCards': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        if (Array.isArray(data.cards)) {
          for (const card of data.cards) {
            if (!isRecord(card)) continue;
            listItemCount += 1;
            const title = textVal(card, 'title');
            if (title) extraTextParts.push(title);
            addHtml(rawStr(card, 'text'));
            recordZigImage(card.img, images);
          }
        }
        break;
      }
      case 'steps': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        if (Array.isArray(data.steps)) {
          for (const step of data.steps) {
            if (!isRecord(step)) continue;
            listItemCount += 1;
            const sh = textVal(step, 'heading');
            if (sh) subheadings.push(sh);
            addHtml(rawStr(step, 'body'));
            recordZigImage(step.img, images);
          }
        }
        break;
      }
      case 'largeList': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        if (Array.isArray(data.items)) {
          for (const item of data.items) {
            if (!isRecord(item)) continue;
            listItemCount += 1;
            const t = [textVal(item, 'heading'), textVal(item, 'text')].filter(Boolean).join(': ');
            if (t) paragraphs.push(t);
          }
        }
        recordLink(data.href, internal, external);
        break;
      }
      case 'reasonsBanner': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        if (Array.isArray(data.reasons)) {
          for (const r of data.reasons) {
            if (!isRecord(r)) continue;
            listItemCount += 1;
            const rt = textVal(r, 'title');
            const rx = textVal(r, 'text');
            if (rt) subheadings.push(rt);
            if (rx) paragraphs.push(rx);
          }
        }
        break;
      }
      case 'columnLists': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        addHtml(rawStr(data, 'intro'));
        if (Array.isArray(data.columns)) {
          for (const col of data.columns) {
            if (!isRecord(col)) continue;
            const ct = textVal(col, 'title');
            if (ct) subheadings.push(ct);
            addHtml(rawStr(col, 'body'));
          }
        }
        addHtml(rawStr(data, 'outro'));
        break;
      }
      case 'faqs': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        if (Array.isArray(data.items)) {
          for (const item of data.items) {
            if (!isRecord(item)) continue;
            const q = textVal(item, 'q');
            const aHtml = rawStr(item, 'a');
            const a = cleanWords(aHtml);
            if (q && a) {
              faqCount += 1;
              listItemCount += 1;
              subheadings.push(q);
              addHtml(aHtml);
            }
          }
        }
        break;
      }
      case 'safety': {
        addHtml(rawStr(data, 'content'));
        if (Array.isArray(data.cards)) {
          for (const card of data.cards) {
            if (!isRecord(card)) continue;
            listItemCount += 1;
            addHtml(rawStr(card, 'text'));
          }
        }
        addHtml(rawStr(data, 'important'));
        recordZigImage(data.img, images);
        break;
      }
      case 'team': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        if (Array.isArray(data.members)) {
          for (const member of data.members) {
            if (!isRecord(member)) continue;
            listItemCount += 1;
            const line = [textVal(member, 'name'), textVal(member, 'role')].filter(Boolean).join(' — ');
            if (line) extraTextParts.push(line);
          }
        }
        recordLink(data.href, internal, external);
        break;
      }
      case 'testimonials': {
        if (Array.isArray(data.items)) {
          for (const item of data.items) {
            if (!isRecord(item)) continue;
            const q = textVal(item, 'quote');
            if (q) {
              hasQuotes = true;
              paragraphs.push(q);
            }
          }
        }
        break;
      }
      case 'logos': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        if (Array.isArray(data.logos)) {
          for (const logo of data.logos) {
            if (isRecord(logo)) recordZigImage(logo.img, images);
          }
        }
        break;
      }
      case 'eventSection': {
        const h = textVal(data, 'heading');
        if (h) subheadings.push(h);
        addHtml(rawStr(data, 'body'));
        break;
      }
      case 'jobApplication': {
        const t = textVal(data, 'title');
        if (t) h1s.push(t);
        addHtml(rawStr(data, 'intro'));
        const details = ['city', 'towns', 'hours', 'schedule', 'payFrom', 'payTo']
          .map((k) => textVal(data, k))
          .filter(Boolean)
          .join(' ');
        if (details) extraTextParts.push(details);
        break;
      }
      case 'careers': {
        const h = textVal(data, 'heading');
        if (h) h1s.push(h);
        const intro = textVal(data, 'intro');
        if (intro) paragraphs.push(intro);
        for (const k of ['jobsHeading', 'collegeHeading', 'whyHeading']) {
          const sh = textVal(data, k);
          if (sh) subheadings.push(sh);
        }
        addHtml(rawStr(data, 'collegeText'));
        const whyText = textVal(data, 'whyText');
        if (whyText) paragraphs.push(whyText);
        recordLink(data.collegeHref, internal, external);
        recordZigImage(data.img, images);
        recordZigImage(data.collegeImg, images);
        if (Array.isArray(data.points)) {
          for (const p of data.points) {
            if (!isRecord(p)) continue;
            listItemCount += 1;
            const pt = textVal(p, 'title');
            const px = textVal(p, 'text');
            if (pt) subheadings.push(pt);
            if (px) paragraphs.push(px);
          }
        }
        break;
      }
      case 'resources': {
        const h = textVal(data, 'heading');
        if (h) h1s.push(h);
        const intro = textVal(data, 'intro');
        if (intro) paragraphs.push(intro);
        const signUp = [textVal(data, 'signUp'), textVal(data, 'signUpMore')].filter(Boolean).join(' ');
        if (signUp) subheadings.push(signUp);
        // The Resources page always lists links to published resource articles.
        internal.add('/resources');
        break;
      }
      case 'richSection': {
        addHtml(rawStr(data, 'body'));
        break;
      }
    }
  }

  if (faqCount > 0) schemas.add('FAQPage');
  const job = jobOf(blocks);
  if (job) {
    if (cleanDate(job.posted ?? '')) schemas.add('JobPosting');
    else jobMissingPosted = true;
  }
  if (path !== '/' && path.startsWith('/')) schemas.add('BreadcrumbList');

  const fullText = [...h1s, ...subheadings, ...paragraphs, ...extraTextParts].join('\n\n').trim();
  return {
    h1s,
    subheadings,
    paragraphs,
    fullText,
    wordCount: wordsOf(fullText).length,
    listItemCount,
    faqCount,
    images,
    internalLinks: [...internal],
    externalLinks: [...external],
    hasQuotes,
    hasConcreteNumbers: NUMBER_FACT_RE.test(fullText),
    hasLocationGrounding: LOCATION_RE.test(fullText),
    hasOrgMention: ORG_RE.test(fullText),
    schemas: [...schemas],
    jobMissingPosted,
  };
}

/** Extract structured SEO/AI signals from a resource article. */
export function extractFromArticle(article: NonNullable<EvaluateInput['article']>): ExtractedContent {
  const h1s = article.title.trim() ? [cleanWords(article.title)] : [];
  const subheadings: string[] = [];
  const paragraphs: string[] = [];
  const images: { src: string; alt: string }[] = [];
  const internal = new Set<string>();
  const external = new Set<string>();

  const collector = {
    subheadings,
    paragraphs,
    listItems: 0,
    images,
    internal,
    external,
    hasQuotes: false,
  };
  extractFromHtml(article.body, collector);

  for (const rel of article.related) {
    if (rel.trim()) internal.add(`/resources/${rel.trim()}`);
  }

  const fullText = [...h1s, ...subheadings, ...paragraphs].join('\n\n').trim();
  const schemas = ['Organization', 'Article', 'BreadcrumbList'];

  return {
    h1s,
    subheadings,
    paragraphs,
    fullText,
    wordCount: wordsOf(fullText).length,
    listItemCount: collector.listItems,
    faqCount: 0,
    images,
    internalLinks: [...internal],
    externalLinks: [...external],
    hasQuotes: collector.hasQuotes,
    hasConcreteNumbers: NUMBER_FACT_RE.test(fullText),
    hasLocationGrounding: LOCATION_RE.test(fullText),
    hasOrgMention: ORG_RE.test(fullText),
    schemas,
    jobMissingPosted: false,
  };
}

function phraseMatchesText(phrase: string, text: string): boolean {
  const normPhrase = normalizePhrase(phrase);
  if (!normPhrase) return false;
  const normText = normalizePhrase(text);
  if (normText.includes(normPhrase)) return true;
  // Also match when every meaningful word of a multi-word focus phrase appears.
  const tokens = wordsOf(normPhrase).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  if (tokens.length < 2) return false;
  return tokens.every((w) => normText.includes(w));
}

function countPhraseOccurrences(phrase: string, text: string): number {
  const normPhrase = normalizePhrase(phrase);
  if (!normPhrase) return 0;
  const escaped = normPhrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const exact = normalizePhrase(text).match(new RegExp(`\\b${escaped}\\b`, 'g'));
  if (exact && exact.length > 0) return exact.length;
  // Fall back to counting paragraphs that contain every meaningful token of the phrase.
  const tokens = wordsOf(normPhrase).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  if (tokens.length < 2) return 0;
  return text
    .split(/\n+/)
    .map(normalizePhrase)
    .filter((line) => tokens.every((w) => line.includes(w))).length;
}

function summarizeCategory(items: SeoCheckItem[]): CategorySummary {
  const order: Record<CheckStatus, number> = { bad: 0, ok: 1, good: 2 };
  const sorted = [...items].sort((a, b) => order[a.status] - order[b.status]);
  const passed = sorted.filter((i) => i.status === 'good').length;
  const badCount = sorted.filter((i) => i.status === 'bad').length;
  const okCount = sorted.filter((i) => i.status === 'ok').length;
  let status: CheckStatus = 'good';
  if (badCount > 0) status = 'bad';
  else if (okCount >= 2 || (sorted.length > 0 && passed / sorted.length < 0.75)) status = 'ok';
  return { status, passed, total: sorted.length, items: sorted };
}

function displayUrl(path: string): string {
  const clean = path.replace(/^\/+|\/+$/g, '');
  const host = new URL(site.url).hostname;
  return clean ? `${host} › ${clean.split('/').join(' › ')}` : host;
}

/** Run the full Search (Yoast-style) and AI Citation (GEO/AEO) evaluation. */
export function evaluateSeo(input: EvaluateInput): SeoReport {
  const extracted = input.kind === 'article' && input.article
    ? extractFromArticle(input.article)
    : extractFromBlocks(input.blocks ?? [], input.path);

  const title = cleanWords(input.title);
  const description = cleanWords(input.description);
  const usingFallbackDesc = Boolean(input.usingFallbackDesc) || description === '' || description === SITE_DESC;
  const truncatedDesc = /(?:\.\.\.|…)\s*$/.test(description);
  const focusPhrase = (input.focusPhrase ?? '').trim();
  const isBrief = input.kind === 'page' && BRIEF_PAGES.has(input.item);
  const isLegal = input.kind === 'page' && LEGAL_PAGES.has(input.item);
  const isThankYou = input.kind === 'page' && input.item === 'thank-you-fostering';
  const noindex = Boolean(input.noindex);

  const searchItems: SeoCheckItem[] = [];
  const aiItems: SeoCheckItem[] = [];

  // ---- SEARCH CHECKS (Yoast-style) -----------------------------------------

  // 1. Visibility
  if (noindex) {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: isThankYou ? 'good' : 'ok',
      label: isThankYou ? 'Hidden from search on purpose' : 'Hidden from search engines',
      detail: isThankYou
        ? 'Visitors only reach this thank-you page after submitting the form, so keeping it out of search is right.'
        : '“Hide this page from search engines” is ticked. Untick it when this page is ready to appear on Google.',
    });
  } else {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: 'good',
      label: 'Open to search engines',
      detail: 'This page can be indexed by Google and other search engines once published.',
    });
  }

  // 2. Search title
  if (!title) {
    searchItems.push({
      id: 'title',
      category: 'search',
      status: 'bad',
      label: 'Missing search title',
      detail: 'Add a clear title (35–60 characters) so Google and visitors know what this page covers.',
    });
  } else if (title.length < 25) {
    searchItems.push({
      id: 'title',
      category: 'search',
      status: 'ok',
      label: `Search title is short (${title.length} characters)`,
      detail: 'Aim for 35–60 characters so the topic and “Safe Harbours” or “Ontario” are clear in search results.',
    });
  } else if (title.length > 65) {
    searchItems.push({
      id: 'title',
      category: 'search',
      status: 'ok',
      label: `Search title is long (${title.length} characters)`,
      detail: 'Google often cuts off titles past ~60 characters. Trim it so the key words sit near the start.',
    });
  } else {
    searchItems.push({
      id: 'title',
      category: 'search',
      status: 'good',
      label: `Search title length looks good (${title.length} characters)`,
      detail: 'Fits cleanly in Google search results without getting cut off.',
    });
  }

  // 3. Search description
  if (usingFallbackDesc) {
    searchItems.push({
      id: 'description',
      category: 'search',
      status: 'bad',
      label: 'No search description of its own',
      detail: 'Write 1–2 plain sentences (120–155 characters) summarizing this specific page so search results don’t show generic site text.',
    });
  } else if (truncatedDesc) {
    searchItems.push({
      id: 'description',
      category: 'search',
      status: 'bad',
      label: 'Search description cuts off mid-sentence (“…”)',
      detail: 'Rewrite it as 1–2 complete sentences (120–155 characters) instead of an auto-trimmed excerpt.',
    });
  } else if (description.length < 80) {
    searchItems.push({
      id: 'description',
      category: 'search',
      status: 'ok',
      label: `Search description is short (${description.length} characters)`,
      detail: 'Aim for 120–155 characters so searchers see a full, helpful summary before clicking.',
    });
  } else if (description.length > 165) {
    searchItems.push({
      id: 'description',
      category: 'search',
      status: 'ok',
      label: `Search description may be trimmed (${description.length} characters)`,
      detail: 'Google typically shows up to ~155–160 characters. Put the key takeaway in the first 155 characters.',
    });
  } else {
    searchItems.push({
      id: 'description',
      category: 'search',
      status: 'good',
      label: `Search description looks good (${description.length} characters)`,
      detail: 'Complete, readable length for search results and link previews.',
    });
  }

  // 4. Headings structure
  if (extracted.h1s.length === 0) {
    searchItems.push({
      id: 'headings',
      category: 'search',
      status: 'bad',
      label: 'No main heading (H1)',
      detail: 'Add a hero or page title section so search engines and screen readers see one clear main heading.',
    });
  } else if (extracted.h1s.length > 1) {
    searchItems.push({
      id: 'headings',
      category: 'search',
      status: 'ok',
      label: `More than one main heading (${extracted.h1s.length} H1s)`,
      detail: 'Keep one main heading at the top of the page and use regular section headings below it.',
    });
  } else if (extracted.wordCount >= 250 && extracted.subheadings.length === 0) {
    searchItems.push({
      id: 'headings',
      category: 'search',
      status: 'ok',
      label: 'No section subheadings',
      detail: 'Break pages over 250 words into clear sections with H2/H3 headings so visitors can scan.',
    });
  } else {
    searchItems.push({
      id: 'headings',
      category: 'search',
      status: 'good',
      label: 'Clear heading structure',
      detail: `1 main heading and ${extracted.subheadings.length} section ${extracted.subheadings.length === 1 ? 'heading' : 'headings'}.`,
    });
  }

  // 5. Content length
  const minGoodWords = input.kind === 'article' ? 450 : isBrief ? 50 : 200;
  const minOkWords = input.kind === 'article' ? 200 : isBrief ? 20 : 80;
  if (extracted.wordCount < minOkWords) {
    searchItems.push({
      id: 'length',
      category: 'search',
      status: 'bad',
      label: `Very little text (${extracted.wordCount} words)`,
      detail: `Pages with thin text rarely rank well. Aim for at least ${minGoodWords} clear, helpful words.`,
    });
  } else if (extracted.wordCount < minGoodWords) {
    searchItems.push({
      id: 'length',
      category: 'search',
      status: 'ok',
      label: `Fairly brief (${extracted.wordCount} words)`,
      detail: `Adding more practical detail (aiming for ${minGoodWords}+ words) gives Google and readers more to work with.`,
    });
  } else {
    searchItems.push({
      id: 'length',
      category: 'search',
      status: 'good',
      label: `Solid content depth (${extracted.wordCount} words)`,
      detail: 'Substantial enough to answer visitor questions thoroughly.',
    });
  }

  // 6. Readability (long paragraphs + long sentences)
  const longParas = extracted.paragraphs.filter((p) => wordsOf(p).length > 110).length;
  const allSentences = extracted.paragraphs.flatMap(splitSentences);
  const longSentences = allSentences.filter((s) => wordsOf(s).length > 25).length;
  const longSentenceShare = allSentences.length >= 4 ? longSentences / allSentences.length : 0;
  const tooManyLongSentences = longSentenceShare > 0.3;

  if (longParas > 0 && tooManyLongSentences) {
    searchItems.push({
      id: 'readability',
      category: 'search',
      status: 'bad',
      label: 'Dense paragraphs and long sentences',
      detail: `${longParas} ${longParas === 1 ? 'paragraph is' : 'paragraphs are'} over 110 words and ${Math.round(longSentenceShare * 100)}% of sentences are over 25 words. Split long blocks so families can scan on a phone.`,
    });
  } else if (longParas > 0) {
    searchItems.push({
      id: 'readability',
      category: 'search',
      status: 'ok',
      label: `${longParas} long ${longParas === 1 ? 'paragraph' : 'paragraphs'}`,
      detail: 'Split paragraphs over ~100 words into shorter 2–4 sentence chunks for easier reading on phones.',
    });
  } else if (tooManyLongSentences) {
    searchItems.push({
      id: 'readability',
      category: 'search',
      status: 'ok',
      label: 'Many long sentences',
      detail: `${Math.round(longSentenceShare * 100)}% of sentences are over 25 words. Shorter sentences read more clearly.`,
    });
  } else {
    searchItems.push({
      id: 'readability',
      category: 'search',
      status: 'good',
      label: 'Easy to read',
      detail: 'Paragraphs and sentences are a comfortable, scannable length.',
    });
  }

  // 7. Images & alt text
  const missingAlt = extracted.images.filter((img) => !img.alt).length;
  if (input.kind === 'article' && !input.article?.heroImage && extracted.images.length === 0) {
    searchItems.push({
      id: 'images',
      category: 'search',
      status: 'ok',
      label: 'No hero photo chosen',
      detail: 'Add a hero image so this article stands out on /resources and when shared.',
    });
  } else if (extracted.images.length > 0 && missingAlt > 0) {
    searchItems.push({
      id: 'images',
      category: 'search',
      status: missingAlt === extracted.images.length ? 'bad' : 'ok',
      label: `${missingAlt} of ${extracted.images.length} ${extracted.images.length === 1 ? 'picture lacks' : 'pictures lack'} a description`,
      detail: 'Add alt text describing what each photo shows — it helps screen readers and image search.',
    });
  } else if (extracted.images.length > 0) {
    searchItems.push({
      id: 'images',
      category: 'search',
      status: 'good',
      label: `All ${extracted.images.length} ${extracted.images.length === 1 ? 'picture has' : 'pictures have'} descriptions`,
      detail: 'Good for accessibility and search.',
    });
  }

  // 8. Internal & external links
  if (extracted.internalLinks.length === 0) {
    searchItems.push({
      id: 'links',
      category: 'search',
      status: 'ok',
      label: 'No links to other Safe Harbours pages',
      detail: 'Link to a related page (like Become a Foster Parent, About Fostering, or Contact Us) so visitors and crawlers can navigate deeper.',
    });
  } else {
    const extNote = extracted.externalLinks.length > 0
      ? ` and ${extracted.externalLinks.length} external ${extracted.externalLinks.length === 1 ? 'source' : 'sources'}`
      : '';
    searchItems.push({
      id: 'links',
      category: 'search',
      status: 'good',
      label: `Links to ${extracted.internalLinks.length} Safe Harbours ${extracted.internalLinks.length === 1 ? 'page' : 'pages'}`,
      detail: `Connects readers to other parts of the site${extNote}.`,
    });
  }

  // 9. Focus phrase checks (only when a focus phrase is provided)
  if (focusPhrase) {
    const intro = extracted.paragraphs.slice(0, 2).join(' ');
    const allHeadingsText = [...extracted.h1s, ...extracted.subheadings].join(' ');
    const inTitle = phraseMatchesText(focusPhrase, title);
    const inDesc = !usingFallbackDesc && phraseMatchesText(focusPhrase, description);
    const inIntro = phraseMatchesText(focusPhrase, intro);
    const inHeadings = phraseMatchesText(focusPhrase, allHeadingsText);
    const inUrl = phraseMatchesText(focusPhrase, input.path.replaceAll('-', ' '));
    const hits = [inTitle, inDesc, inIntro, inHeadings, inUrl].filter(Boolean).length;
    const missing: string[] = [];
    if (!inTitle) missing.push('search title');
    if (!inDesc) missing.push('search description');
    if (!inIntro) missing.push('opening paragraph');
    if (!inHeadings) missing.push('headings');

    if (inTitle && inIntro && hits >= 3) {
      searchItems.push({
        id: 'focus-placement',
        category: 'search',
        status: 'good',
        label: `Focus phrase “${focusPhrase}” is well placed`,
        detail: `Appears in ${hits} of 5 key spots (title, description, intro, headings, web address).`,
      });
    } else if (hits >= 1) {
      searchItems.push({
        id: 'focus-placement',
        category: 'search',
        status: 'ok',
        label: `Focus phrase missing from ${missing.slice(0, 2).join(' and ')}`,
        detail: `Work “${focusPhrase}” naturally into the ${missing.join(', ')}.`,
      });
    } else {
      searchItems.push({
        id: 'focus-placement',
        category: 'search',
        status: 'bad',
        label: `Focus phrase “${focusPhrase}” not found in key spots`,
        detail: 'Include your focus phrase naturally in the search title, description, and opening paragraph.',
      });
    }

    const bodyCount = countPhraseOccurrences(focusPhrase, extracted.fullText);
    const phraseWords = Math.max(1, wordsOf(focusPhrase).length);
    const density = extracted.wordCount >= 80 ? (bodyCount * phraseWords * 100) / extracted.wordCount : 0;
    if (bodyCount === 0) {
      searchItems.push({
        id: 'focus-density',
        category: 'search',
        status: 'bad',
        label: 'Focus phrase doesn’t appear in the page text',
        detail: `Mention “${focusPhrase}” naturally in the body text where it fits.`,
      });
    } else if (density > 3.5 && bodyCount >= 4) {
      searchItems.push({
        id: 'focus-density',
        category: 'search',
        status: 'bad',
        label: `Focus phrase repeated too often (${bodyCount} times)`,
        detail: 'Repeating a phrase unnaturally hurts both Google rankings and AI citations. Use natural variations instead.',
      });
    } else {
      searchItems.push({
        id: 'focus-density',
        category: 'search',
        status: 'good',
        label: `Natural focus phrase use (${bodyCount} ${bodyCount === 1 ? 'time' : 'times'})`,
        detail: 'Present without keyword stuffing.',
      });
    }

    const dupes = input.duplicateFocusPeers ?? [];
    if (dupes.length > 0) {
      searchItems.push({
        id: 'focus-duplicate',
        category: 'search',
        status: 'ok',
        label: 'Another page targets the same focus phrase',
        detail: `Also used on: ${dupes.slice(0, 3).join(', ')}. Give each page its own phrase so they don’t compete.`,
      });
    }
  }

  // ---- AI CITATION CHECKS (GEO / AEO) --------------------------------------

  // 1. Direct, quotable opening answer
  const firstMeaningfulPara = extracted.paragraphs.find((p) => wordsOf(p).length >= 8) ?? '';
  const leadWords = wordsOf(firstMeaningfulPara).length;
  const leadMentionsFocus = !focusPhrase || phraseMatchesText(focusPhrase, extracted.paragraphs.slice(0, 2).join(' '));
  if (!firstMeaningfulPara) {
    aiItems.push({
      id: 'ai-lead',
      category: 'ai',
      status: 'bad',
      label: 'No clear opening summary',
      detail: 'Start with 2–3 plain sentences that directly answer what this page is about so AI tools can quote you verbatim.',
    });
  } else if (leadWords < 18) {
    aiItems.push({
      id: 'ai-lead',
      category: 'ai',
      status: 'ok',
      label: 'Opening paragraph is very brief',
      detail: 'Expand the opening to 2–3 clear, self-contained sentences (~25–75 words) that AI assistants can quote directly.',
    });
  } else if (leadWords > 130) {
    aiItems.push({
      id: 'ai-lead',
      category: 'ai',
      status: 'ok',
      label: 'Opening paragraph is a long block',
      detail: 'Tighten the opening to 2–3 crisp sentences (~25–75 words) so AI tools can lift a clean summary.',
    });
  } else if (!leadMentionsFocus) {
    aiItems.push({
      id: 'ai-lead',
      category: 'ai',
      status: 'ok',
      label: 'Opening doesn’t clearly name the focus topic',
      detail: `Name “${focusPhrase}” plainly in the first two paragraphs so AI retrieval matches this page to the question.`,
    });
  } else {
    aiItems.push({
      id: 'ai-lead',
      category: 'ai',
      status: 'good',
      label: 'Quotable opening summary',
      detail: `Starts with a concise ${leadWords}-word opening that AI assistants can lift cleanly.`,
    });
  }

  // 2. Question-matching headings & FAQs
  const questionHeadings = [...extracted.h1s, ...extracted.subheadings].filter(
    (h) => h.endsWith('?') || QUESTION_HEADING_RE.test(h),
  ).length;
  const qaTotal = Math.max(extracted.faqCount, questionHeadings);
  if (qaTotal >= 2) {
    aiItems.push({
      id: 'ai-questions',
      category: 'ai',
      status: 'good',
      label: `Strong Q&A signals (${qaTotal} question headings / FAQs)`,
      detail: 'Matches how people phrase questions in ChatGPT, Perplexity, Claude, and Google AI Overviews.',
    });
  } else if (qaTotal === 1) {
    aiItems.push({
      id: 'ai-questions',
      category: 'ai',
      status: 'ok',
      label: 'Only 1 question heading or FAQ',
      detail: 'Add 2–3 headings phrased as real questions (e.g. “How does…?”) or an FAQ section to win more AI answers.',
    });
  } else if (isBrief || isLegal) {
    aiItems.push({
      id: 'ai-questions',
      category: 'ai',
      status: 'good',
      label: 'Q&A headings optional on this page type',
      detail: 'Utility and policy pages don’t require question headings, though adding FAQs can still help.',
    });
  } else {
    aiItems.push({
      id: 'ai-questions',
      category: 'ai',
      status: 'bad',
      label: 'No question headings or FAQs',
      detail: 'Phrase a couple of section headings as real questions people ask AI tools, or add an FAQ section.',
    });
  }

  // 3. Concrete facts, quotes & local Ontario grounding (GEO research)
  const hasEvidence = extracted.hasConcreteNumbers || extracted.hasQuotes || extracted.externalLinks.length > 0;
  if (extracted.hasLocationGrounding && hasEvidence) {
    aiItems.push({
      id: 'ai-facts',
      category: 'ai',
      status: 'good',
      label: 'Concrete facts and Ontario context',
      detail: 'Includes specific details/figures and Ontario grounding — AI systems favour primary, concrete facts over generic copy.',
    });
  } else if (extracted.hasLocationGrounding || hasEvidence) {
    const missing = extracted.hasLocationGrounding
      ? 'specific figures, timelines, quotes, or official Ontario links'
      : 'clear Ontario/local context (such as Ontario, Hamilton, or provincial regulations)';
    aiItems.push({
      id: 'ai-facts',
      category: 'ai',
      status: 'ok',
      label: extracted.hasLocationGrounding ? 'Could use more concrete facts or quotes' : 'Add clear Ontario context',
      detail: `Include ${missing} so AI engines treat Safe Harbours as a primary local source to cite.`,
    });
  } else {
    aiItems.push({
      id: 'ai-facts',
      category: 'ai',
      status: 'bad',
      label: 'Wording is very general',
      detail: 'Add concrete Ontario specifics, real numbers (like 24/7 support or steps), quotes, or official references so AI tools cite and link back to this page.',
    });
  }

  // 4. Scannable chunks & structured lists
  const avgWordsPerSection = extracted.subheadings.length > 0
    ? extracted.wordCount / (extracted.subheadings.length + 1)
    : extracted.wordCount;
  if (extracted.listItemCount >= 2 && avgWordsPerSection <= 320) {
    aiItems.push({
      id: 'ai-scannable',
      category: 'ai',
      status: 'good',
      label: 'Scannable structure for AI extraction',
      detail: 'Uses structured lists, cards, steps, or FAQs in bite-sized sections that AI tools extract accurately.',
    });
  } else if (extracted.wordCount < 150) {
    aiItems.push({
      id: 'ai-scannable',
      category: 'ai',
      status: 'good',
      label: 'Compact layout',
      detail: 'Short enough to parse cleanly without extra list formatting.',
    });
  } else {
    aiItems.push({
      id: 'ai-scannable',
      category: 'ai',
      status: 'ok',
      label: 'Break prose into lists or shorter sections',
      detail: 'Add bullet points, numbered steps, or subheadings every ~250 words so AI bots can pull clean takeaways.',
    });
  }

  // 5. Attribution, freshness & entity clarity
  if (input.kind === 'article' && input.article) {
    const hasAuthor = input.article.author.trim().length > 0;
    const hasDate = cleanDate(input.article.date) !== '';
    const hasCategory = input.article.category.trim().length > 0;
    if (hasAuthor && hasDate && hasCategory) {
      aiItems.push({
        id: 'ai-trust',
        category: 'ai',
        status: 'good',
        label: 'Clear author, date, and topic',
        detail: `Attributed to ${input.article.author.trim()} (${input.article.date}) under ${input.article.category.trim()} — strong trust signals for AI citations.`,
      });
    } else if (!hasAuthor || !hasDate) {
      aiItems.push({
        id: 'ai-trust',
        category: 'ai',
        status: 'bad',
        label: 'Missing author or publication date',
        detail: 'Fill in both Author and Date under “Listing & details” — AI engines look for clear authorship and freshness before citing.',
      });
    } else {
      aiItems.push({
        id: 'ai-trust',
        category: 'ai',
        status: 'ok',
        label: 'No category chosen',
        detail: 'Author and date are set; adding a category helps group related guides.',
      });
    }
  } else if (extracted.jobMissingPosted) {
    aiItems.push({
      id: 'ai-trust',
      category: 'ai',
      status: 'bad',
      label: 'Job posting date is blank',
      detail: 'Set “Date posted” in the job section — Google and AI job searches skip job listings without a posting date.',
    });
  } else if (extracted.hasOrgMention || extracted.hasLocationGrounding) {
    aiItems.push({
      id: 'ai-trust',
      category: 'ai',
      status: 'good',
      label: 'Clear agency attribution',
      detail: 'Ties the page clearly to Safe Harbours / Ontario alongside automatic Organization structured data.',
    });
  } else {
    aiItems.push({
      id: 'ai-trust',
      category: 'ai',
      status: 'ok',
      label: 'Name Safe Harbours on the page',
      detail: 'Mention Safe Harbours and Ontario plainly in the copy so AI summaries name and link back to your agency.',
    });
  }

  // 6. Structured data emitted on the live page
  const schemaList = extracted.schemas.join(', ');
  if (extracted.schemas.length >= 2) {
    aiItems.push({
      id: 'ai-schema',
      category: 'ai',
      status: 'good',
      label: `Structured data active (${schemaList})`,
      detail: 'Published automatically as machine-readable JSON-LD so Google and AI systems read key facts reliably.',
    });
  } else {
    aiItems.push({
      id: 'ai-schema',
      category: 'ai',
      status: isBrief || isLegal ? 'good' : 'ok',
      label: `Basic structured data (${schemaList})`,
      detail: isBrief || isLegal
        ? 'Organization structured data is attached automatically.'
        : 'Organization data is attached automatically. Adding an FAQ section also adds FAQPage structured data.',
    });
  }

  // 7. AI crawler & index access
  if (noindex) {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: isThankYou ? 'good' : 'bad',
      label: isThankYou ? 'Excluded from AI indexes on purpose' : 'Blocked from AI search indexes (noindex)',
      detail: isThankYou
        ? 'Confirmation pages stay out of /sitemap.xml and /llms.txt intentionally.'
        : 'Pages marked “Hide from search engines” are left out of /sitemap.xml and /llms.txt until made public.',
    });
  } else if (input.kind === 'article' && input.article && input.article.indexOrder === null && !input.article.featured) {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: 'ok',
      label: 'Reachable by AI bots, but off the Resources list',
      detail: 'Included in /sitemap.xml and /llms.txt once published, but “Place in the list” is blank so visitors won’t see it on /resources.',
    });
  } else {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: 'good',
      label: 'Open to AI bots & indexed',
      detail: 'Server-rendered HTML welcomed in robots.txt (ChatGPT, Perplexity, Claude, Google) and listed in /sitemap.xml and /llms.txt.',
    });
  }

  return {
    search: summarizeCategory(searchItems),
    ai: summarizeCategory(aiItems),
    snippet: {
      title: title || site.name,
      url: displayUrl(input.path),
      description: description || SITE_DESC,
      truncated: truncatedDesc || description.length > 165,
      usingFallbackDesc,
    },
    stats: {
      wordCount: extracted.wordCount,
      headingCount: extracted.h1s.length + extracted.subheadings.length,
      faqCount: extracted.faqCount,
      imagesTotal: extracted.images.length,
      imagesMissingAlt: missingAlt,
      internalLinks: extracted.internalLinks.length,
      externalLinks: extracted.externalLinks.length,
    },
    plainText: extracted.fullText,
    headings: [...extracted.h1s, ...extracted.subheadings],
  };
}

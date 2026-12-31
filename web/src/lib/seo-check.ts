// Shared Search (Yoast-style) & AI Citation (GEO/AEO) evaluation engine.
//
// Pure TypeScript with zero Worker/Node imports so it runs identically in:
//   • the browser editors (bundled by Vite via lib/seo-panel-client.ts),
//   • the /admin/seo site-wide audit screen (SSR),
//   • unit tests (Vitest).
//
// Section extraction walks BLOCK_SPECS from lib/blocks.ts (the single source
// of truth for section types — never a second switch statement).
//
// Grounded in:
//   • Yoast SEO & readability criteria (yoast.com/features/seo-analysis/)
//   • Google Search Central structured data & AI search guidance
//   • Princeton/IIT Delhi GEO research (direct answers, concrete facts & quotes
//     improve AI citation rates; keyword stuffing lowers them).
import { decodeHTML } from 'entities';
import { site } from '../data/site';
import { cleanHtmlText } from './article-contents';
import { BLOCK_SPECS, cleanDate, confirmationTitle, isBlockKind, type BlockSpec, type FieldSpec, type KindAndBody } from './blocks';
import { todayInOrg } from './dates';
import { isClosed, jobOf, jobPostingSchema, jobTitle } from './job-pages';
import { str } from './json-response';
import { isRecord } from './plain-object';
import { onThisSite } from './redirect-target';
import { normalizePhrase, SITE_DESC, type SeoKind } from './seo-meta';

export type CheckStatus = 'good' | 'ok' | 'bad';
export type CheckCategory = 'search' | 'ai';

/** Every check there is. lib/seo-audit.ts must say how /admin/seo lists each one. */
export type SeoCheckId =
  | 'visibility' | 'title' | 'description' | 'headings' | 'length' | 'readability' | 'images' | 'links'
  | 'focus-placement' | 'focus-density' | 'focus-duplicate'
  | 'ai-lead' | 'ai-questions' | 'ai-facts' | 'ai-scannable' | 'ai-trust' | 'ai-schema' | 'ai-crawlers';

export interface SeoCheckItem {
  id: SeoCheckId;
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
    usingFallbackDesc: boolean;
  };
  stats: SeoStats;
  /** Effective noindex (includes closed or feed-hidden job pages). */
  noindex: boolean;
  /** Its headings, in order: with the title and description, what the page is about. */
  headings: string[];
}

export interface ExtractedContent {
  h1s: string[];
  subheadings: string[];
  /** Paragraph-level prose used for intro-answer and paragraph-length readability checks. */
  paragraphs: string[];
  /** All visible text in document order (headings, paragraphs, lists, tables, cards, FAQs). */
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
  jobState: 'none' | 'open-schema' | 'missing-required' | 'closed' | 'hidden-by-feed';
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
  /** True when `<meta robots noindex>` is ticked on the current draft/page. */
  noindex?: boolean;
  /** The currently published row's `noindex` flag when `published` is true (if it may differ from draft). */
  liveNoindex?: boolean;
  /** Whether a live published version currently exists (default true for fixed pages & unspecified). */
  published?: boolean;
  /** True when FileDrop owns /careers job listings (so locally authored job pages aren't visible). */
  jobsFromFeed?: boolean;
  /** Current day in Ontario ('YYYY-MM-DD') for checking closed job postings. */
  today?: string;
  /** Whether the public route emits BreadcrumbList JSON-LD. */
  hasBreadcrumbs?: boolean;
  /** Slugs of currently published articles (so unpublished related articles aren't counted as live links). */
  publishedArticleSlugs?: string[];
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
/** Pages whose words are legal text: brief advice only, and suggested edits stay on the search snippet and picture descriptions. */
export const LEGAL_PAGES: ReadonlySet<string> = new Set(['privacy-policy', 'terms-conditions', 'complaints']);
export const isLegalPage = (kind: string, item: string): boolean => kind === 'page' && LEGAL_PAGES.has(item);
const STOP_WORDS = new Set(['a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'to', 'with', 'your']);

const QUESTION_HEADING_RE = /^(?:how|what|who|when|where|why|can|do|does|is|are|will|should|could)\b/i;
const LOCATION_RE = /\b(?:ontario|hamilton|toronto|mississauga|burlington|oakville|niagara|brantford|canada|canadian|cyfsa|regulation\s*155)\b/i;
const ORG_RE = /\bsafe harbours\b/i;
const NUMBER_FACT_RE = /(?:\b24\/7\b|\$\s?\d|\b\d+(?:\.\d+)?%|\b\d+\+?\s*(?:years?|hours?|days?|weeks?|months?|steps?|families|children|youth|agencies|homes|programs|minutes)\b)/i;

const SPECS: Record<string, BlockSpec> = BLOCK_SPECS;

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

/** Classify a link using redirect-target.ts `onThisSite` (ignoring anchors/mailto/tel). */
function recordLink(href: unknown, internal: Set<string>, external: Set<string>): void {
  const trimmed = str(href).trim();
  if (!trimmed || trimmed.startsWith('#') || /^(?:mailto|tel|javascript):/i.test(trimmed)) return;
  const local = onThisSite(trimmed);
  if (local) {
    internal.add(local.path);
  } else if (/^https?:\/\//i.test(trimmed)) {
    external.add(trimmed);
  }
}

interface HtmlAccumulator {
  subheadings: string[];
  paragraphs: string[];
  textChunks: string[];
  listItemCount: number;
  images: { src: string; alt: string }[];
  internal: Set<string>;
  external: Set<string>;
  hasQuotes: boolean;
}

/**
 * Extract headings, prose paragraphs, list/table items, images, links, and ALL
 * visible text from a rich-HTML snippet in document order.
 */
function extractFromHtml(html: string, acc: HtmlAccumulator): void {
  if (!html) return;

  // Preserve ALL visible text (including <ul>/<ol>/<li> and <table> cells alongside <p>)!
  const allVisible = cleanHtmlText(html);
  if (allVisible) acc.textChunks.push(allVisible);

  // Subheadings inside rich text (h2-h4)
  const headingRe = /<h([2-4])(?:\s[^>]*)?>([\s\S]*?)<\/h\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = headingRe.exec(html)) !== null) {
    const t = cleanHtmlText(m[2]);
    if (t) acc.subheadings.push(t);
  }

  // Blockquotes
  if (/<blockquote\b/i.test(html)) acc.hasQuotes = true;

  // List items & tables count as structured/scannable items
  const liMatches = html.match(/<li\b/gi);
  if (liMatches) acc.listItemCount += liMatches.length;
  const trMatches = html.match(/<tr\b/gi);
  if (trMatches && trMatches.length >= 2) acc.listItemCount += trMatches.length - 1;

  // Paragraphs (used for opening-summary and paragraph-length readability checks)
  const paraRe = /<(?:p|blockquote)(?:\s[^>]*)?>([\s\S]*?)<\/(?:p|blockquote)>/gi;
  let foundPara = false;
  while ((m = paraRe.exec(html)) !== null) {
    const t = cleanHtmlText(m[1]);
    if (t) {
      acc.paragraphs.push(t);
      foundPara = true;
    }
  }
  if (!foundPara) {
    const withoutHeadings = cleanHtmlText(html.replace(/<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/gi, ' '));
    if (withoutHeadings) acc.paragraphs.push(withoutHeadings);
  }

  // Links inside rich text
  const hrefRe = /<a\b[^>]*?\shref=(["'])(.*?)\1/gi;
  while ((m = hrefRe.exec(html)) !== null) {
    recordLink(decodeHTML(m[2]), acc.internal, acc.external);
  }

  // Inline images (articles)
  const imgRe = /<img\b([^>]*)>/gi;
  while ((m = imgRe.exec(html)) !== null) {
    const attrs = m[1];
    const src = /\ssrc=(["'])(.*?)\1/i.exec(attrs)?.[2] ?? '';
    const alt = decodeHTML(/\salt=(["'])(.*?)\1/i.exec(attrs)?.[2] ?? '').trim();
    if (src) acc.images.push({ src, alt });
  }
}

function recordZigImage(v: unknown, images: { src: string; alt: string }[]): void {
  if (!isRecord(v)) return;
  const src = str(v.jpg) || str(v.src) || str(v.webp) || str(v.webpset);
  if (!src) return;
  images.push({ src, alt: cleanHtmlText(str(v.alt)) });
}

interface ExtractBlockOpts {
  path: string;
  pageTitle?: string;
  hasBreadcrumbs?: boolean;
  jobsFromFeed?: boolean;
  today?: string;
  publishedArticleSlugs?: string[];
}

/**
 * Walk a page's blocks using BLOCK_SPECS (lib/blocks.ts — the single list of
 * section types) so every field on every section type is extracted automatically.
 */
export function extractFromBlocks(blocks: KindAndBody[], opts: ExtractBlockOpts): ExtractedContent {
  const h1s: string[] = [];
  const subheadings: string[] = [];
  const paragraphs: string[] = [];
  const textChunks: string[] = [];
  const images: { src: string; alt: string }[] = [];
  const internal = new Set<string>();
  const external = new Set<string>();
  let faqCount = 0;
  const schemas = new Set<string>(['Organization']);

  const acc: HtmlAccumulator = {
    subheadings,
    paragraphs,
    textChunks,
    listItemCount: 0,
    images,
    internal,
    external,
    hasQuotes: false,
  };

  const job = jobOf(blocks);
  const isJobPage = job !== null;
  const titleBanner = opts.path === '/thank-you-fostering' ? blocks[confirmationTitle(blocks)] : undefined;

  function walkFields(kind: string, fields: FieldSpec[], data: Record<string, unknown>): void {
    // Pair FAQ Q&A inside a repeater item so blank Q or blank A doesn't count as an FAQ.
    let pendingFaqQ = '';
    let pendingFaqA = '';

    for (const field of fields) {
      const val = data[field.n];
      if (val === undefined || val === null) continue;
      if (field.hiddenWhen && cleanHtmlText(str(data[field.hiddenWhen])) !== '') continue;

      if (field.t === 'repeater') {
        if (!Array.isArray(val)) continue;
        for (const item of val) {
          if (!isRecord(item)) continue;
          if (field.item?.some((sf) => sf.t !== 'image' && sf.t !== 'bgimage')) {
            acc.listItemCount += 1;
          }
          walkFields(kind, field.item ?? [], item);
        }
        continue;
      }

      if (field.t === 'image') {
        // ContactHero hides its image when showImage is explicitly false.
        if (kind === 'contactHero' && data.showImage === false) continue;
        recordZigImage(val, images);
        continue;
      }

      if (field.t === 'url') {
        // Embedded third-party widgets (Google Maps, Calendly) have `hosts` and aren't page links.
        if (field.hosts) continue;
        // CTA/button URLs only render an <a> when their label is non-empty (Cta.astro, etc.).
        if (field.linkNeeds && !cleanHtmlText(str(data[field.linkNeeds]))) continue;
        recordLink(val, internal, external);
        continue;
      }

      if (field.t === 'rich') {
        const html = str(val);
        if (!html) continue;
        if (field.seo === 'faq-a') {
          pendingFaqA = cleanHtmlText(html);
        }
        extractFromHtml(html, acc);
        continue;
      }

      if (field.t === 'plain' || field.t === 'text') {
        const text = cleanHtmlText(str(val));
        if (!text) continue;
        textChunks.push(text);
        if (field.seo === 'h1') {
          // TextBlock renders <h2> on job detail pages; ContactHero renders <h2> below another H1.
          if ((kind === 'textBlock' && isJobPage) || (kind === 'contactHero' && h1s.length > 0)) subheadings.push(text);
          else h1s.push(text);
        } else if (field.seo === 'h2') {
          subheadings.push(text);
        } else if (field.seo === 'quote') {
          acc.hasQuotes = true;
          paragraphs.push(text);
        } else if (field.seo === 'faq-q') {
          // Faqs.astro renders questions as <summary>/<a>, not <h2>: count them via faqCount only.
          pendingFaqQ = text;
        } else if (field.t === 'text') {
          paragraphs.push(text);
        }
      }
    }

    if (pendingFaqQ && pendingFaqA) faqCount += 1;
  }

  for (const block of blocks) {
    if (block.kind === 'menu') continue;
    let data: unknown;
    try {
      data = JSON.parse(block.body);
    } catch {
      continue;
    }
    if (!isRecord(data)) continue;

    if (isBlockKind(block.kind)) {
      const spec = SPECS[block.kind];
      if (spec.locked) {
        // Legacy custom section (`richSection`): extract readable HTML from `body` if present.
        extractFromHtml(str(data.body), acc);
      } else {
        const fields = block === titleBanner
          ? spec.fields.map(field => field.n === 'heading' ? { ...field, seo: 'h1' as const } : field)
          : spec.fields;
        walkFields(block.kind, fields, data);
      }
      if (block.kind === 'resources' && opts.publishedArticleSlugs) {
        // Count the real published articles shown on /resources (ResourcesIndex.astro).
        for (const slug of opts.publishedArticleSlugs) internal.add(`/resources/${slug}`);
      }
    } else {
      // Unknown / retired section kind: still collect visible text instead of scoring 0 words.
      for (const v of Object.values(data)) {
        if (typeof v === 'string' && !/^(?:url\(|\/)/.test(v)) extractFromHtml(v, acc);
      }
    }
  }

  let jobState: ExtractedContent['jobState'] = 'none';
  if (job) {
    // careers/[slug].astro falls back to the campaign page title when the job section title is blank.
    if (h1s.length === 0) {
      const fallbackH1 = cleanHtmlText(jobTitle(job, opts.pageTitle ?? ''));
      if (fallbackH1) h1s.push(fallbackH1);
    }
    const today = opts.today ?? todayInOrg();
    if (opts.jobsFromFeed) {
      jobState = 'hidden-by-feed';
    } else if (isClosed(job, today)) {
      jobState = 'closed';
    } else {
      const posting = jobPostingSchema({
        job,
        pageTitle: opts.pageTitle ?? '',
        blocks,
        url: `${site.url}${opts.path.startsWith('/') ? opts.path : `/${opts.path}`}`,
        today,
        directApply: true,
      });
      if (posting) {
        schemas.add('JobPosting');
        jobState = 'open-schema';
      } else {
        jobState = 'missing-required';
      }
    }
  }

  // Closed or feed-hidden job pages don't render FAQ sections (careers/[slug].astro).
  if (faqCount > 0 && jobState !== 'closed' && jobState !== 'hidden-by-feed') {
    schemas.add('FAQPage');
  }

  if (opts.hasBreadcrumbs) schemas.add('BreadcrumbList');

  const fullText = textChunks.join('\n\n').trim();
  return {
    h1s,
    subheadings,
    paragraphs,
    fullText,
    wordCount: wordsOf(fullText).length,
    listItemCount: acc.listItemCount,
    faqCount,
    images,
    internalLinks: [...internal],
    externalLinks: [...external],
    hasQuotes: acc.hasQuotes,
    hasConcreteNumbers: NUMBER_FACT_RE.test(fullText),
    hasLocationGrounding: LOCATION_RE.test(fullText),
    hasOrgMention: ORG_RE.test(fullText),
    schemas: [...schemas],
    jobState,
  };
}

/** Extract structured SEO/AI signals from a resource article. */
export function extractFromArticle(
  article: NonNullable<EvaluateInput['article']>,
  publishedArticleSlugs?: string[],
): ExtractedContent {
  const titleText = cleanHtmlText(article.title);
  const h1s = titleText ? [titleText] : [];
  const subheadings: string[] = [];
  const paragraphs: string[] = [];
  const textChunks: string[] = titleText ? [titleText] : [];
  const images: { src: string; alt: string }[] = [];
  const internal = new Set<string>();
  const external = new Set<string>();

  const acc: HtmlAccumulator = {
    subheadings,
    paragraphs,
    textChunks,
    listItemCount: 0,
    images,
    internal,
    external,
    hasQuotes: false,
  };
  extractFromHtml(article.body, acc);

  // Only count related articles that are actually published (RelatedPosts.astro hides unpublished ones).
  const publishedSet = publishedArticleSlugs ? new Set(publishedArticleSlugs) : null;
  for (const rel of article.related) {
    const slug = rel.trim();
    if (!slug) continue;
    if (publishedSet && !publishedSet.has(slug)) continue;
    internal.add(`/resources/${slug}`);
  }

  const fullText = textChunks.join('\n\n').trim();
  return {
    h1s,
    subheadings,
    paragraphs,
    fullText,
    wordCount: wordsOf(fullText).length,
    listItemCount: acc.listItemCount,
    faqCount: 0,
    images,
    internalLinks: [...internal],
    externalLinks: [...external],
    hasQuotes: acc.hasQuotes,
    hasConcreteNumbers: NUMBER_FACT_RE.test(fullText),
    hasLocationGrounding: LOCATION_RE.test(fullText),
    hasOrgMention: ORG_RE.test(fullText),
    schemas: ['Organization', 'Article', 'BreadcrumbList'],
    jobState: 'none',
  };
}

/** Build a Unicode word-boundary matcher so "care" never falsely matches "Careers". */
function boundaryRegex(needle: string, global: boolean): RegExp {
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, global ? 'gu' : 'u');
}

function phraseMatchesText(phrase: string, text: string): boolean {
  const normPhrase = normalizePhrase(phrase);
  if (!normPhrase) return false;
  const normText = normalizePhrase(text);
  if (boundaryRegex(normPhrase, false).test(normText)) return true;
  // Also match when every meaningful word of a multi-word focus phrase appears as a whole word.
  const tokens = wordsOf(normPhrase).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  if (tokens.length < 2) return false;
  return tokens.every((w) => boundaryRegex(w, false).test(normText));
}

function countPhraseOccurrences(phrase: string, text: string): number {
  const normPhrase = normalizePhrase(phrase);
  if (!normPhrase) return 0;
  const normText = normalizePhrase(text);
  const exact = normText.match(boundaryRegex(normPhrase, true));
  if (exact && exact.length > 0) return exact.length;
  // Fall back to counting text lines that contain every meaningful token as whole words.
  const tokens = wordsOf(normPhrase).filter((w) => w.length >= 3 && !STOP_WORDS.has(w));
  if (tokens.length < 2) return 0;
  const tokenRes = tokens.map((w) => boundaryRegex(w, false));
  return text
    .split(/\n+/)
    .map(normalizePhrase)
    .filter((line) => tokenRes.every((re) => re.test(line))).length;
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

/** What a mark says, for those who can't see it. */
export const STATUS_WORDS: Record<CheckStatus, string> = { bad: 'Needs fixing', ok: 'Could be better', good: 'Good' };

/** A score in words, the same on /admin/seo and in the editor panel: "2 to fix", "3 to improve" or "Good". */
export function scoreWords({ status, items }: Pick<CategorySummary, 'status' | 'items'>): string {
  if (status === 'good') return 'Good';
  const n = items.filter((i) => i.status === status).length;
  return status === 'bad' ? `${n} to fix` : `${n} to improve`;
}

function displayUrl(path: string): string {
  const clean = path.replace(/^\/+|\/+$/g, '');
  const host = new URL(site.url).hostname;
  return clean ? `${host} › ${clean.split('/').join(' › ')}` : host;
}

/** Run the full Search (Yoast-style) and AI Citation (GEO/AEO) evaluation. */
export function evaluateSeo(input: EvaluateInput): SeoReport {
  const isThankYou = input.kind === 'page' && input.item === 'thank-you-fostering';
  const hasBreadcrumbs = input.hasBreadcrumbs ?? (input.path !== '/' && !isThankYou);
  const published = input.published ?? true;

  const extracted = input.kind === 'article' && input.article
    ? extractFromArticle(input.article, input.publishedArticleSlugs)
    : extractFromBlocks(input.blocks ?? [], {
        path: input.path,
        pageTitle: input.title,
        hasBreadcrumbs,
        jobsFromFeed: input.jobsFromFeed,
        today: input.today,
        publishedArticleSlugs: input.publishedArticleSlugs,
      });

  const title = cleanHtmlText(input.title);
  const description = cleanHtmlText(input.description);
  const usingFallbackDesc = Boolean(input.usingFallbackDesc) || description === '' || description === SITE_DESC;
  const truncatedDesc = /(?:\.\.\.|…)\s*$/.test(description);
  const focusPhrase = (input.focusPhrase ?? '').trim();
  const isBrief = input.kind === 'page' && BRIEF_PAGES.has(input.item);
  const isLegal = isLegalPage(input.kind, input.item);
  const noindex = Boolean(input.noindex);
  const liveNoindex = published && input.liveNoindex !== undefined ? input.liveNoindex : noindex;
  const noindexPending = published && liveNoindex !== noindex;
  const effectiveNoindex = liveNoindex || extracted.jobState === 'closed' || extracted.jobState === 'hidden-by-feed';

  const searchItems: SeoCheckItem[] = [];
  const aiItems: SeoCheckItem[] = [];

  // ---- SEARCH CHECKS (Yoast-style) -----------------------------------------

  // 1. Visibility
  if (extracted.jobState === 'hidden-by-feed') {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: 'ok',
      label: 'Job pages are currently served from FileDrop',
      detail: 'Visitors can’t see locally authored job pages while FileDrop job postings are turned on.',
    });
  } else if (extracted.jobState === 'closed') {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: 'ok',
      label: 'Job posting has closed',
      detail: 'Closed job pages answer with 410 and noindex so search engines remove expired roles.',
    });
  } else if (!published) {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: 'ok',
      label: 'Draft — not published yet',
      detail: noindex
        ? 'Not live yet, and “Hide this page from search engines” is ticked.'
        : 'Not live yet. Once you click Publish changes, search engines will be able to index it.',
    });
  } else if (noindexPending) {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: 'ok',
      label: liveNoindex ? 'Still hidden on the live site (unticked in draft)' : 'Still open to search on the live site (hidden in draft)',
      detail: liveNoindex
        ? 'This draft unticks “Hide from search engines”, but the change takes effect only when you click Publish changes.'
        : 'This draft ticks “Hide from search engines”, but the live page stays indexed until you click Publish changes.',
    });
  } else if (liveNoindex) {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: isThankYou ? 'good' : 'ok',
      label: isThankYou ? 'Hidden from search on purpose' : 'Hidden from search engines',
      detail: isThankYou
        ? 'Visitors only reach this thank-you page after submitting the form, so keeping it out of search is right.'
        : '“Hide this page from search engines” is ticked. Untick it and publish when this page is ready to appear on Google.',
    });
  } else {
    searchItems.push({
      id: 'visibility',
      category: 'search',
      status: 'good',
      label: 'Open to search engines',
      detail: 'Published and open for Google and other search engines to index.',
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
      label: 'Search description cuts off mid-sentence',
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
    searchItems.push(isLegal
      ? {
          id: 'headings',
          category: 'search',
          status: 'good',
          label: 'Heading structure optional on policy pages',
          detail: 'Legal and policy pages don’t require extra section subheadings.',
        }
      : {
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

  if (isLegal) {
    searchItems.push({
      id: 'readability',
      category: 'search',
      status: 'good',
      label: 'Legal wording kept as written',
      detail: 'Policy and legal clauses often need longer sentences, so readability isn’t flagged here.',
    });
  } else if (longParas > 0 && tooManyLongSentences) {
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

  // 7. Images & alt text (advisory `ok` when blank, since decorative images intentionally omit alt)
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
      status: 'ok',
      label: `${missingAlt} of ${extracted.images.length} ${extracted.images.length === 1 ? 'picture has' : 'pictures have'} no description`,
      detail: 'Add alt text describing what each photo shows unless it is purely decorative.',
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
    searchItems.push(isLegal
      ? {
          id: 'links',
          category: 'search',
          status: 'good',
          label: 'Internal links optional on policy pages',
          detail: 'Policy pages don’t need links to other pages.',
        }
      : {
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
    const phraseWords = Math.max(1, wordsOf(normalizePhrase(focusPhrase)).length);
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
    aiItems.push(isLegal
      ? {
          id: 'ai-lead',
          category: 'ai',
          status: 'good',
          label: 'Legal policy opening',
          detail: 'Policy pages don’t need to be rewritten into a short marketing summary.',
        }
      : {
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
  if (isLegal) {
    aiItems.push({
      id: 'ai-facts',
      category: 'ai',
      status: 'good',
      label: 'Legal policy text',
      detail: 'Policy pages aren’t expected to add promotional figures or quotes.',
    });
  } else if (extracted.hasLocationGrounding && hasEvidence) {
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
      : 'clear Ontario context (such as the province’s name or its regulations)';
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
  if (isLegal) {
    aiItems.push({
      id: 'ai-scannable',
      category: 'ai',
      status: 'good',
      label: 'Policy layout',
      detail: 'Legal documents don’t need to be broken into marketing lists or shorter sections.',
    });
  } else if (extracted.listItemCount >= 2 && avgWordsPerSection <= 320) {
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
  } else if (extracted.jobState === 'missing-required') {
    aiItems.push({
      id: 'ai-trust',
      category: 'ai',
      status: 'bad',
      label: 'Job posting needs a date and description',
      detail: 'Set “Date posted” and write a job description — Google and AI job search skip listings without both.',
    });
  } else if (extracted.jobState === 'closed') {
    aiItems.push({
      id: 'ai-trust',
      category: 'ai',
      status: 'ok',
      label: 'Job applications have closed',
      detail: 'JobPosting structured data turns off automatically once the closing date passes.',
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

  // 6. Structured data emitted on the live page (or ready for next publish)
  const schemaList = extracted.schemas.join(', ');
  if (extracted.schemas.length >= 2) {
    aiItems.push({
      id: 'ai-schema',
      category: 'ai',
      status: 'good',
      label: `Structured data (${schemaList})`,
      detail: published
        ? 'Published automatically as machine-readable JSON-LD (draft additions take effect when you publish).'
        : 'Will be published automatically as machine-readable JSON-LD once you click Publish changes.',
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
  if (extracted.jobState === 'hidden-by-feed') {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: 'ok',
      label: 'Replaced by FileDrop job listings',
      detail: 'Excluded from /sitemap.xml and /llms.txt while FileDrop supplies the site’s open jobs.',
    });
  } else if (extracted.jobState === 'closed') {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: 'ok',
      label: 'Closed job left out of AI & search indexes',
      detail: 'Closed postings drop out of /sitemap.xml and /llms.txt automatically.',
    });
  } else if (!published) {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: noindex ? 'bad' : 'ok',
      label: noindex ? 'Draft & hidden from AI search indexes' : 'Draft — not in /sitemap.xml or /llms.txt yet',
      detail: noindex
        ? 'Not published yet, and “Hide from search engines” is ticked.'
        : 'Once published, this server-rendered page will appear in /sitemap.xml and /llms.txt for AI crawlers.',
    });
  } else if (noindexPending) {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: 'ok',
      label: liveNoindex ? 'Not in /sitemap.xml or /llms.txt until published' : 'Still in /sitemap.xml & /llms.txt until published',
      detail: liveNoindex
        ? 'The live page is still hidden from search. Click Publish changes to include it in /sitemap.xml and /llms.txt.'
        : 'The live page is still open to crawlers. Click Publish changes to remove it from /sitemap.xml and /llms.txt.',
    });
  } else if (effectiveNoindex) {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: isThankYou ? 'good' : 'bad',
      label: isThankYou ? 'Excluded from AI indexes on purpose' : 'Blocked from AI search indexes (noindex)',
      detail: isThankYou
        ? 'Confirmation pages stay out of /sitemap.xml and /llms.txt intentionally.'
        : 'Pages marked “Hide from search engines” are left out of /sitemap.xml and /llms.txt until made public.',
    });
  } else if (input.kind === 'article' && input.article?.indexOrder === null && !input.article.featured) {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: 'ok',
      label: 'Reachable by AI bots, but off the Resources list',
      detail: 'Included in /sitemap.xml and /llms.txt, but “Place in the list” is blank so visitors won’t see it on /resources.',
    });
  } else {
    aiItems.push({
      id: 'ai-crawlers',
      category: 'ai',
      status: 'good',
      label: 'Open to AI bots & eligible for indexing',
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
    noindex: effectiveNoindex,
    headings: [...extracted.h1s, ...extracted.subheadings],
  };
}

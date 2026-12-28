// Schema.org JSON-LD builders for search engines and AI answer engines.
// Pure functions — no Worker bindings, so they can be unit-tested cleanly.
// References:
//   https://developers.google.com/search/docs/appearance/structured-data/organization
//   https://developers.google.com/search/docs/appearance/structured-data/article
//   https://developers.google.com/search/docs/appearance/structured-data/faqpage
//   https://developers.google.com/search/docs/appearance/structured-data/breadcrumb
import { decodeHTML } from 'entities';
import { site } from '../data/site';
import { cleanDate, type KindAndBody } from './blocks';
import { isRecord } from './plain-object';
import { toPlainText } from './sanitize';

const ORIGIN = site.url.replace(/\/$/, '');

/** Canonical @id for Safe Harbours as an Organization entity across all page schemas. */
export const ORG_ID = `${ORIGIN}/#organization`;

/** Default share/organization image as an absolute URL. */
export const DEFAULT_OG_IMAGE = `${ORIGIN}/images/og-default.jpg`;

/** Resolve a site-relative image path or https URL to an absolute image URL, else the site default. */
export function resolveAbsoluteImage(src: string | undefined): string {
  const trimmed = (src ?? '').trim();
  if (/^\/(?!\/)[^\t\r\n\\]*$/.test(trimmed)) return `${ORIGIN}${trimmed}`;
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  return DEFAULT_OG_IMAGE;
}

/** Site-wide Organization structured data (included on every public page). */
export function organizationSchema(description: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    '@id': ORG_ID,
    name: site.name,
    legalName: site.legalName,
    url: site.url,
    logo: DEFAULT_OG_IMAGE,
    image: DEFAULT_OG_IMAGE,
    description,
    telephone: site.phoneHref.replace('tel:', ''),
    email: site.email,
    areaServed: { '@type': 'State', name: 'Ontario, Canada' },
    address: {
      '@type': 'PostalAddress',
      streetAddress: `${site.address.street}, 1st Floor`,
      addressLocality: site.address.city,
      addressRegion: 'ON',
      postalCode: site.address.postal,
      addressCountry: 'CA',
    },
    sameAs: [site.social.facebook, site.social.instagram, site.social.linkedin],
  };
}

function cleanSchemaText(htmlOrText: unknown): string {
  if (typeof htmlOrText !== 'string') return '';
  return decodeHTML(toPlainText(htmlOrText)).replace(/\s+/g, ' ').trim();
}

/**
 * FAQPage JSON-LD extracted from all `faqs` blocks on a page.
 * Returns null when the page has no complete question/answer pairs.
 */
export function faqPageSchema(blocks: KindAndBody[]): Record<string, unknown> | null {
  const entities: Record<string, unknown>[] = [];
  for (const block of blocks) {
    if (block.kind !== 'faqs') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(block.body);
    } catch {
      continue;
    }
    if (!isRecord(parsed) || !Array.isArray(parsed.items)) continue;
    for (const item of parsed.items) {
      if (!isRecord(item)) continue;
      const q = cleanSchemaText(item.q);
      const a = cleanSchemaText(item.a);
      if (!q || !a) continue;
      entities.push({
        '@type': 'Question',
        name: q,
        acceptedAnswer: {
          '@type': 'Answer',
          text: a,
        },
      });
    }
  }
  if (entities.length === 0) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: entities,
  };
}

export interface ArticleSchemaInput {
  slug: string;
  title: string;
  description: string;
  author: string;
  datePublished: string;
  dateModified?: string;
  image?: string;
  category?: string;
  wordCount?: number;
}

/** Article JSON-LD for a resource article page. */
export function articleSchema(input: ArticleSchemaInput): Record<string, unknown> {
  const url = `${ORIGIN}/resources/${encodeURIComponent(input.slug)}`;
  const published = cleanDate(input.datePublished);
  const modified = input.dateModified ? cleanDate(input.dateModified) : '';
  const authorName = cleanSchemaText(input.author);
  const isOrgAuthor = !authorName || /^safe harbours\b/i.test(authorName);
  const author = isOrgAuthor
    ? { '@type': 'Organization', '@id': ORG_ID, name: authorName || site.name, url: site.url }
    : { '@type': 'Person', name: authorName };
  const category = cleanSchemaText(input.category);

  return {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: cleanSchemaText(input.title),
    ...(cleanSchemaText(input.description) ? { description: cleanSchemaText(input.description) } : {}),
    url,
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    image: resolveAbsoluteImage(input.image),
    inLanguage: 'en-CA',
    ...(published ? { datePublished: published } : {}),
    ...(modified && (!published || modified >= published) ? { dateModified: modified } : {}),
    author,
    publisher: {
      '@type': 'Organization',
      '@id': ORG_ID,
      name: site.legalName,
      url: site.url,
      logo: { '@type': 'ImageObject', url: DEFAULT_OG_IMAGE },
    },
    ...(category ? { articleSection: category } : {}),
    ...(input.wordCount && input.wordCount > 0 ? { wordCount: input.wordCount } : {}),
  };
}

export interface BreadcrumbItem {
  name: string;
  /** Site-relative path (e.g. '/resources'). Omit on the final (current) item if desired. */
  path?: string;
}

/**
 * BreadcrumbList JSON-LD. Google requires at least 2 ListItem entries with
 * sequential 1-based positions. Returns null when fewer than 2 valid entries exist.
 */
export function breadcrumbSchema(items: BreadcrumbItem[]): Record<string, unknown> | null {
  const clean = items
    .map((item) => ({ name: cleanSchemaText(item.name), path: item.path?.trim() }))
    .filter((item) => item.name.length > 0);
  if (clean.length < 2) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: clean.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      ...(item.path ? { item: item.path === '/' ? `${ORIGIN}/` : `${ORIGIN}${item.path.startsWith('/') ? item.path : `/${item.path}`}` } : {}),
    })),
  };
}

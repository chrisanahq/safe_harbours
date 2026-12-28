// What /sitemap.xml says, given the site's pages. Kept apart from the endpoint
// (pages/sitemap.xml.ts, which reads D1 and the page files) so it can be tested.
// https://www.sitemaps.org/protocol.html
import { escapeUTF8 } from 'entities';
import { site } from '../data/site';
import type { Article } from './articles';
import { cleanDate } from './blocks';
import { isoDate } from './dates';
import { isReservedSlug, isSlugSegment } from './reserved-slugs';

const origin = site.url.replace(/\/$/, '');

/**
 * A page file under src/pages, as Vite's glob names it ('./our-story.astro'), to
 * its address ('/our-story'), or null for a file that doesn't belong in the sitemap.
 */
export function staticPagePath(file: string): string | null {
  let p = file.replace(/^\.\//, '').replace(/\.astro$/, '');
  if (p.startsWith('admin/')) return null; // the editors' screens, behind sign-in
  if (p === '404') return null; // the "page not found" page
  if (p === 'thank-you-fostering') return null; // shown after the form is sent; marked noindex
  if (p.includes('[')) return null; // pages built from D1 are added from the database
  if (p === 'index') return '/';
  if (p.endsWith('/index')) p = p.slice(0, -'/index'.length);
  return `/${p}`;
}

export interface SitemapInput {
  /** The page files under src/pages, as Vite's glob names them. */
  staticFiles: string[];
  /** Published pages not hidden from search engines; a job page lives under /careers. */
  campaignPages: { slug: string; job: boolean; lastmod?: string }[];
  feed?: boolean;
  articles: Pick<Article, 'slug' | 'date'>[];
}

export function sitemapXml({ staticFiles, campaignPages, articles, feed }: SitemapInput): string {
  // lastmod is left out when a date is invalid (isoDate / cleanDate gives '').
  const entries: { loc: string; lastmod?: string }[] = [
    ...staticFiles
      .map(staticPagePath)
      .filter((p): p is string => p !== null)
      .map((path) => ({ loc: path === '/' ? origin : `${origin}${path}` })),
    // A page can't normally take a reserved address, but the public routes refuse
    // one too, so the sitemap must never list an address that would not be found.
    ...campaignPages
      .filter((p) => feed && p.job ? isSlugSegment(p.slug) : !isReservedSlug(p.slug))
      .map((p) => ({ loc: p.job ? `${origin}/careers/${p.slug}` : `${origin}/${p.slug}`, lastmod: p.lastmod ? cleanDate(p.lastmod) : '' })),
    ...articles.map((a) => ({ loc: `${origin}/resources/${a.slug}`, lastmod: isoDate(a.date) })),
  ];

  // One entry per address, in a stable order for crawlers.
  const seen = new Map<string, (typeof entries)[number]>();
  for (const e of entries) if (!seen.has(e.loc)) seen.set(e.loc, e);
  const urls = [...seen.values()].sort((a, b) => a.loc.localeCompare(b.loc));

  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${escapeUTF8(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`;
}

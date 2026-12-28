// The site's sitemap, built live from D1 on request (SSR). What it says is in
// lib/sitemap.ts; this endpoint gathers the pages and answers.
//
// Why this isn't the @astrojs/sitemap integration: that integration can only
// enumerate routes that exist at BUILD time. Our content routes —
// CMS pages (`[...slug].astro`) and resource articles (`resources/[slug].astro`)
// — are `prerender = false`
// and served on demand from D1, so a build-time crawl sees none of them. Worse,
// editors publish without a rebuild, so any build-time snapshot goes stale the
// moment content changes. A live endpoint is the only way to keep the sitemap
// both fulsome and current.
//
// Resilience: every list function below wraps its own D1 access and returns an
// empty array on any failure, so this endpoint can degrade to "just the static
// pages" but can never 500.
import type { APIRoute } from 'astro';
import { listArticles } from '../lib/articles';
import { listIndexablePublishedPages } from '../lib/landing-pages';
import { jobPages, usesJobFeed } from '../lib/careers';
import { todayInOrg } from '../lib/dates';
import { openings } from '../lib/job-pages';
import { sitemapXml } from '../lib/sitemap';

export const prerender = false;

// Auto-discover the hand-authored static pages so this list never drifts when
// someone adds a new .astro page. Only the file paths (keys) are used — the
// modules themselves are never imported — so Vite inlines the key set at build
// and nothing here touches the filesystem at runtime.
const STATIC_PAGE_FILES = Object.keys(import.meta.glob('./**/*.astro'));

export const GET: APIRoute = async () => {
  const feed = usesJobFeed();
  const [pages, articles, jobs] = await Promise.all([
    listIndexablePublishedPages(), listArticles(), feed ? jobPages().catch(() => null) : [],
  ]);
  const campaignPages = feed
    ? [...pages.filter((p) => !p.job), ...openings(jobs ?? [], todayInOrg()).map(({ slug, posted }) => ({ slug, job: true, lastmod: posted || undefined }))]
    : pages;
  return new Response(sitemapXml({ staticFiles: STATIC_PAGE_FILES, campaignPages, articles, feed }), {
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
      // Crawlers may cache for an hour; content is live from D1 on a miss.
      'Cache-Control': jobs === null ? 'no-store' : feed ? 'public, max-age=30' : 'public, max-age=3600',
    },
  });
};

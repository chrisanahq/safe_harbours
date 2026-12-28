// Guards the slug namespace for DB-driven campaign pages (the catch-all route
// src/pages/[...slug].astro and the /api/admin/pages write endpoint).
//
// Astro's router already ranks static + named-dynamic routes ABOVE the [...slug]
// catch-all, so a DB page can't actually override /our-story or /resources/x at
// request time. This is defence-in-depth + an authoring guard: it stops an editor
// from creating a page whose slug *looks* like it owns a real URL (which would be
// confusing dead content), and it blocks asset / system / redirect-alias prefixes
// so a campaign page can never sit where a redirect or static asset is expected.
import { EDITABLE_PAGES } from './pages';

/**
 * A web address as typed, in the form it is checked and stored in: lowercase,
 * no spaces around it, no slash at either end. Store what this returns, never
 * the raw text: an address saved with its leading slash matches no route, so the
 * page could be neither opened nor deleted.
 */
export function normalizeSlug(slug: string): string {
  return slug.trim().toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
}
const norm = normalizeSlug;

// The addresses the site itself owns. Shared with the redirect screen
// (lib/redirect-target.ts), which must not let an editor take these over either.

/** First path segments that belong to the app, its files or the platform: everything under them is the site's own. */
export const SYSTEM_PREFIXES: ReadonlySet<string> = new Set([
  'admin',
  'api',
  'media',
  'assets',
  'images',
  'fonts',
  'wp',
  'wp-content',
  'wp-includes',
  'wp-json',
  'wp-admin',
  'cdn-cgi',
  '_astro',
  '_image',
  '_server-islands',
  '_actions',
]);

/** Files at the root of the site, served before the site's code runs (and sitemap.xml and llms.txt, which the code serves). */
export const ROOT_FILES: ReadonlySet<string> = new Set([
  'index.html',
  'robots.txt',
  'sitemap.xml',
  'sitemap-index.xml',
  'site.webmanifest',
  'llms.txt',
  'favicon.ico',
  'favicon.svg',
  'favicon-16x16.png',
  'favicon-32x32.png',
  'apple-touch-icon.png',
  'android-chrome-192x192.png',
  'android-chrome-512x512.png',
  'safari-pinned-tab.svg',
]);

/** The old addresses public/_redirects sends on, before the site's code runs (keep in sync with that file). */
export const STATIC_REDIRECT_SOURCES: ReadonlySet<string> = new Set(['home', 'contact', 'complaints', 'blog', 'thank-you']);

/** The pages whose addresses are in the code: every main page, and the ones the site draws itself. */
export const FIXED_PAGES: ReadonlySet<string> = new Set([
  'resources',
  'careers',
  'feed', // the articles' feed (pages/feed.ts)
  '404', // the "page not found" page (pages/404.astro)
  // Every editable fixed page path (e.g. "our-story", "program-description/complaints").
  ...EDITABLE_PAGES.map((p) => norm(p.path)),
]);

// A campaign slug under any of these is reserved no matter how deep it goes.
const RESERVED_PREFIXES = new Set([
  ...SYSTEM_PREFIXES,
  'careers', // the careers page; addresses under it are job pages (pages/careers/[slug].astro)
  'resources', // articles dynamic route tree
]);

// Exact paths that already resolve to something: the root files, the fixed
// redirects, and every fixed page path.
const RESERVED_EXACT = new Set<string>([
  '',
  'index',
  ...ROOT_FILES,
  ...STATIC_REDIRECT_SOURCES,
  ...FIXED_PAGES,
]);

/** True if `slug` collides with an app route, asset prefix, redirect alias, or fixed page. */
export function isReservedSlug(slug: string): boolean {
  const s = norm(slug);
  if (s === '') return true; // the home page is not a campaign slug
  if (RESERVED_EXACT.has(s)) return true;
  const firstSegment = s.split('/')[0];
  return RESERVED_PREFIXES.has(firstSegment);
}

// A campaign slug an editor may create: lowercase words of [a-z0-9] joined by
// single dashes, in ONE part. No slash inside: the editor's own address is
// /admin/pages/<slug>, which can only hold one part, so a page at "a/b" could be
// created but never opened again. It also can't smuggle in ".." or encoded chars.
const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** A single URL segment, including job addresses under /careers/. */
export function isSlugSegment(slug: string): boolean {
  return slug.length <= 120 && SLUG_SHAPE.test(slug);
}

/** True if `slug` is a well-formed, non-reserved campaign slug. */
export function isValidCampaignSlug(slug: string): boolean {
  const s = norm(slug);
  return isSlugSegment(s) && !isReservedSlug(s);
}

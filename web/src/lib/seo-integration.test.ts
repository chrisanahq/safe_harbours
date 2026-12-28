// End-to-end SSR + SQLite tests for the Search & AI feature:
//   • main-page SEO overrides from settings.seo_meta render in ThemeLayout
//   • Our Impact no longer borrows Our Story's WordPress description
//   • FAQPage, Article, and BreadcrumbList JSON-LD + per-article OG tags emit on real pages
//   • site-wide audit runs over real D1 tables and detects duplicates
//   • changing an article/campaign address carries over its saved focus phrase
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
// @ts-expect-error -- jsdom comes without types
import { JSDOM } from 'jsdom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { saveArticleDraft } from './articles';
import { getSettingsStrict, replaceBlocks, setSettings } from './content';
import { savePageDraft } from './landing-pages';
import { changeAddress } from './page-actions';
import { publishDraft } from './publish';
import { runSiteSeoAuditStrict } from './seo-audit';
import { safeSeoMeta, SEO_META_KEY } from './seo-meta';

const read = (html: string): Document => new (JSDOM as new (html: string) => { window: { document: Document } })(html).window.document;
type Component = Parameters<AstroContainer['renderToResponse']>[0];
const fixedPages = import.meta.glob<Component>('../pages/{about-fostering,our-impact}.astro', { import: 'default' });
const articleRoute = import.meta.glob<Component>('../pages/resources/[[]slug[]].astro', { import: 'default' });

let db: ReturnType<typeof testDb>;
beforeEach(() => {
  db = testDb();
  Object.assign(env, { DB: db.d1, ADMIN_TOKEN: 'pw' });
});
afterEach(() => {
  for (const k of ['DB', 'ADMIN_TOKEN']) Reflect.deleteProperty(env, k);
});

function jsonLdBlocks(doc: Document): Record<string, unknown>[] {
  return [...doc.querySelectorAll('script[type="application/ld+json"]')].map((s) => JSON.parse(s.textContent || '{}') as Record<string, unknown>);
}

describe('public SEO & AI signals on rendered pages', () => {
  it('applies main-page title/description overrides from settings.seo_meta and emits FAQPage + BreadcrumbList', async () => {
    await replaceBlocks('about-fostering', 'main', [
      { kind: 'hero', body: JSON.stringify({ heading: 'About Fostering', intro: '<p>Ontario treatment foster care.</p>' }) },
      { kind: 'faqs', body: JSON.stringify({ heading: 'FAQs', items: [{ q: 'Who can foster?', a: '<p>Adults 21+ in Ontario.</p>' }] }) },
    ]);
    await publishDraft('page', 'about-fostering', '');
    await setSettings({
      [SEO_META_KEY]: JSON.stringify({
        'page:about-fostering': {
          title: 'Custom About Fostering | Safe Harbours',
          description: 'Custom complete description about Ontario fostering.',
        },
      }),
    });

    const container = await AstroContainer.create();
    const res = await container.renderToResponse(await fixedPages['../pages/about-fostering.astro'](), {
      request: new Request('https://www.safeharbours.ca/about-fostering'),
    });
    const doc = read(await res.text());
    expect(doc.querySelector('title')?.textContent).toBe('Custom About Fostering | Safe Harbours');
    expect(doc.querySelector('meta[name="description"]')?.getAttribute('content')).toBe('Custom complete description about Ontario fostering.');

    const schemas = jsonLdBlocks(doc);
    const types = schemas.map((s) => s['@type']);
    expect(types).toContain('Organization');
    expect(types).toContain('FAQPage');
    expect(types).toContain('BreadcrumbList');
  });

  it('does not leak Our Story’s mirrored description onto Our Impact', async () => {
    await replaceBlocks('our-impact', 'main', [
      { kind: 'hero', body: JSON.stringify({ heading: 'Our Impact', intro: '<p>Stories and outcomes.</p>' }) },
    ]);
    await publishDraft('page', 'our-impact', '');

    const container = await AstroContainer.create();
    const res = await container.renderToResponse(await fixedPages['../pages/our-impact.astro'](), {
      request: new Request('https://www.safeharbours.ca/our-impact'),
    });
    const doc = read(await res.text());
    const desc = doc.querySelector('meta[name="description"]')?.getAttribute('content') ?? '';
    expect(desc).toMatch(/^Safe Harbours is an Ontario treatment foster care agency/);
    expect(desc).not.toContain('…');
  });

  it('emits Article JSON-LD, BreadcrumbList, og:type=article, and hero og:image on resource articles', async () => {
    await saveArticleDraft({
      slug: 'ontario-guide',
      title: 'Ontario Fostering Guide',
      heroImage: '/assets/uploads/2026/02/best_foster1.jpg',
      thumbnail: '',
      excerpt: 'Clear guide to becoming a foster parent in Ontario.',
      author: 'Safe Harbours',
      date: new Date('2026-03-03'),
      category: 'Getting Started',
      related: [],
      indexOrder: 1,
      featured: false,
      body: '<p>Safe Harbours supports foster families across Ontario with 24/7 care.</p>',
    });
    await publishDraft('article', 'ontario-guide', '');

    const [loadArticle] = Object.values(articleRoute);
    const container = await AstroContainer.create();
    const res = await container.renderToResponse(await loadArticle(), {
      request: new Request('https://www.safeharbours.ca/resources/ontario-guide'),
      params: { slug: 'ontario-guide' },
    });
    const doc = read(await res.text());
    expect(doc.querySelector('meta[property="og:type"]')?.getAttribute('content')).toBe('article');
    expect(doc.querySelector('meta[property="og:image"]')?.getAttribute('content')).toBe('https://www.safeharbours.ca/assets/uploads/2026/02/best_foster1.jpg');
    expect(doc.querySelector('meta[property="article:published_time"]')?.getAttribute('content')).toBe('2026-03-03');

    const schemas = jsonLdBlocks(doc);
    const articleLd = schemas.find((s) => s['@type'] === 'Article');
    expect(articleLd?.headline).toBe('Ontario Fostering Guide');
    expect(articleLd?.datePublished).toBe('2026-03-03');
    expect(schemas.some((s) => s['@type'] === 'BreadcrumbList')).toBe(true);
  });
});

describe('site-wide audit & address moves', () => {
  it('audits all main pages, campaign pages, and articles and detects shared focus phrases', async () => {
    await savePageDraft({
      slug: 'spring-foster',
      title: 'Spring Fostering',
      description: 'Learn about fostering this spring in Ontario with Safe Harbours.',
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Spring Fostering', intro: '<p>Join our Hamilton session.</p>' }) }],
      noindex: false,
      inNav: false,
    });
    await saveArticleDraft({
      slug: 'spring-guide',
      title: 'Spring Guide',
      heroImage: '',
      thumbnail: '',
      excerpt: 'A complete guide to fostering in Ontario this spring.',
      author: 'Safe Harbours',
      date: new Date('2026-04-01'),
      category: 'Guides',
      related: [],
      indexOrder: 1,
      featured: false,
      body: '<p>Details for Ontario families.</p>',
    });
    await setSettings({
      [SEO_META_KEY]: JSON.stringify({
        'campaign:spring-foster': { focusPhrase: 'foster in Ontario' },
        'article:spring-guide': { focusPhrase: 'Foster in Ontario' },
      }),
    });

    const audit = await runSiteSeoAuditStrict();
    expect(audit.total).toBeGreaterThanOrEqual(16); // 14 main pages + 1 campaign + 1 article
    expect(audit.duplicateFocusCount).toBe(2);
    const camp = audit.rows.find((r) => r.key === 'campaign:spring-foster');
    expect(camp?.duplicateFocusPeers).toEqual(['Spring Guide']);

    // Changing the article's address carries its saved focus phrase along.
    const moved = await changeAddress('article', 'spring-guide', 'spring-guide-2026');
    expect(moved.ok).toBe(true);
    const stored = safeSeoMeta((await getSettingsStrict())[SEO_META_KEY]);
    expect(stored['article:spring-guide']).toBeUndefined();
    expect(stored['article:spring-guide-2026']).toEqual({ focusPhrase: 'Foster in Ontario' });
  });
});

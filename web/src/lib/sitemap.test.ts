import { describe, expect, it } from 'vitest';
import { sitemapXml, staticPagePath } from './sitemap';

const ORIGIN = 'https://www.safeharbours.ca';
const locs = (xml: string) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);

// The real page files, named the way the endpoint's glob names them.
const PAGE_FILES = Object.keys(import.meta.glob('../pages/**/*.astro')).map((f) => f.replace('../pages/', './'));

describe('the sitemap', () => {
  it('turns a page file into its address', () => {
    expect(staticPagePath('./index.astro')).toBe('/');
    expect(staticPagePath('./our-story.astro')).toBe('/our-story');
    expect(staticPagePath('./careers/index.astro')).toBe('/careers');
    expect(staticPagePath('./program-description/complaints.astro')).toBe('/program-description/complaints');
  });

  it('leaves out the editors’ screens, the not-found page, the thank-you page and pages built from D1', () => {
    for (const f of ['./admin/index.astro', './admin/pages/[slug].astro', './404.astro', './thank-you-fostering.astro', './[...slug].astro', './resources/[slug].astro', './careers/[slug].astro']) {
      expect(staticPagePath(f), f).toBeNull();
    }
  });

  it('lists the real site’s fixed pages, with the home page and without the thank-you page', () => {
    const paths = PAGE_FILES.map(staticPagePath).filter((p) => p !== null);
    expect(paths).toContain('/');
    expect(paths).toContain('/contact-us');
    expect(paths).toContain('/careers');
    expect(paths).not.toContain('/thank-you-fostering');
    expect(paths.some((p) => p.startsWith('/admin'))).toBe(false);
  });

  it('lists pages, job pages and articles once each, in order, with the articles’ dates', () => {
    const xml = sitemapXml({
      staticFiles: ['./index.astro', './our-story.astro', './our-story.astro'],
      campaignPages: [
        { slug: 'summer-campaign', job: false },
        { slug: 'cook', job: true },
        { slug: 'admin', job: false }, // a reserved address is never listed
      ],
      articles: [
        { slug: 'b-article', date: new Date('2026-03-03T12:00:00Z') },
        { slug: 'a-article', date: new Date('not a date') },
      ],
    });
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true);
    expect(locs(xml)).toEqual([
      ORIGIN,
      `${ORIGIN}/careers/cook`,
      `${ORIGIN}/our-story`,
      `${ORIGIN}/resources/a-article`,
      `${ORIGIN}/resources/b-article`,
      `${ORIGIN}/summer-campaign`,
    ]);
    expect(xml).toContain(`<loc>${ORIGIN}/resources/b-article</loc><lastmod>2026-03-03</lastmod>`);
    expect(xml).toContain(`<loc>${ORIGIN}/resources/a-article</loc></url>`);
  });

  it('escapes an address for XML', () => {
    const xml = sitemapXml({ staticFiles: [], campaignPages: [], articles: [{ slug: `a&b<c>"d'`, date: new Date('2026-01-01') }] });
    expect(locs(xml)).toEqual([`${ORIGIN}/resources/a&amp;b&lt;c&gt;&quot;d&apos;`]);
  });

  it('includes valid lastmod dates on campaign pages and skips invalid ones', () => {
    const xml = sitemapXml({
      staticFiles: [],
      campaignPages: [
        { slug: 'spring-drive', job: false, lastmod: '2026-04-12' },
        { slug: 'bad-date', job: false, lastmod: 'not-a-date' },
      ],
      articles: [],
    });
    expect(xml).toContain(`<loc>${ORIGIN}/spring-drive</loc><lastmod>2026-04-12</lastmod>`);
    expect(xml).toContain(`<loc>${ORIGIN}/bad-date</loc></url>`);
  });
});

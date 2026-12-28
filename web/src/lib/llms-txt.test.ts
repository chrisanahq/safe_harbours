import { describe, expect, it } from 'vitest';
import { JOB_KIND } from './job-pages';
import { llmsItem, llmsTxt } from './llms-txt';
import { staticPagePath } from './sitemap';

const ORIGIN = 'https://www.safeharbours.ca';
// Not today's date, so a test fails if llmsTxt reads the clock instead of `today`.
const TODAY = '2026-06-01';

const jobPage = (slug: string, job: object, noindex = false) => ({
  slug,
  title: 'Page title',
  noindex,
  blocks: [{ kind: JOB_KIND, body: JSON.stringify({ title: 'Child and Youth Worker', city: 'Hamilton', posted: '2026-08-19', closes: '', ...job }) }],
});
const article = (slug: string, title: string, excerpt = '') => ({ slug, title, excerpt });
const headings = (txt: string) => txt.split('\n').filter((l) => l.startsWith('#'));

describe('llms.txt', () => {
  it('has the shape llmstxt.org asks for: a title, a summary, then sections of links', () => {
    const txt = llmsTxt({ articles: [article('a', 'An article')], jobPages: [jobPage('cyw', {})], today: TODAY });
    const lines = txt.split('\n');
    expect(lines[0]).toBe('# Safe Harbours');
    expect(lines[2].startsWith('> Safe Harbours (Safe Harbours Family Treatment Homes)')).toBe(true);
    expect(headings(txt)).toEqual(['# Safe Harbours', '## Main pages', '## Current openings', '## Resources & articles', '## Optional']);
    expect(txt).toContain(`- [Home](${ORIGIN}/): `);
    expect(txt).toContain(`- [Sitemap](${ORIGIN}/sitemap.xml)`);
    expect(txt.endsWith('\n')).toBe(true);
  });

  it('links its main pages to pages the site really has', () => {
    const real = new Set(Object.keys(import.meta.glob('../pages/**/*.astro')).map((f) => staticPagePath(f.replace('../pages/', './'))));
    const main = llmsTxt({ articles: [], jobPages: [], today: TODAY }).split('## Main pages\n\n')[1].split('\n\n')[0].split('\n');
    expect(main.length).toBeGreaterThan(5);
    for (const line of main) {
      const path = /\]\(https:\/\/www\.safeharbours\.ca([^)]*)\)/.exec(line)?.[1];
      expect(real.has(path === '/' ? '/' : path ?? null), line).toBe(true);
    }
  });

  it('puts an address-safe slug in each link', () => {
    expect(llmsTxt({ articles: [article('a b', 'Odd slug')], jobPages: [], today: TODAY })).toContain(`- [Odd slug](${ORIGIN}/resources/a%20b)`);
  });

  it('leaves out a section with nothing in it', () => {
    expect(headings(llmsTxt({ articles: [], jobPages: [], today: TODAY }))).toEqual(['# Safe Harbours', '## Main pages', '## Optional']);
  });

  it('lists every article, in the order given, with its excerpt', () => {
    const txt = llmsTxt({ articles: [article('second', 'Second', 'Why.'), article('first', 'First')], jobPages: [], today: TODAY });
    const list = txt.split('## Resources & articles\n\n')[1].split('\n\n')[0];
    expect(list).toBe(`- [Second](${ORIGIN}/resources/second): Why.\n- [First](${ORIGIN}/resources/first)`);
  });

  it('lists open jobs only: not closed ones, ones hidden from search, or reserved addresses', () => {
    const txt = llmsTxt({
      articles: [],
      jobPages: [jobPage('cyw', {}), jobPage('last-day', { closes: TODAY }), jobPage('closed', { closes: '2026-05-31' }), jobPage('hidden', {}, true), jobPage('admin', {})],
      today: TODAY,
    });
    expect(txt).toContain(`- [Child and Youth Worker](${ORIGIN}/careers/cyw): Hamilton, ON`);
    expect(txt).toContain(`${ORIGIN}/careers/last-day`); // open through its closing day
    for (const slug of ['closed', 'hidden', 'admin']) expect(txt).not.toContain(`/careers/${slug}`);
  });

  it('leaves out the openings section when every job is closed or hidden', () => {
    const txt = llmsTxt({ articles: [], jobPages: [jobPage('closed', { closes: '2026-05-31' }), jobPage('hidden', {}, true)], today: TODAY });
    expect(headings(txt)).not.toContain('## Current openings');
  });

  it('keeps every item on one line, whatever the title or excerpt holds', () => {
    const txt = llmsTxt({ articles: [article('x', 'Two\nlines', 'An excerpt\nwith a break\r\nand a tab\t.')], jobPages: [], today: TODAY });
    expect(txt).toContain(`- [Two lines](${ORIGIN}/resources/x): An excerpt with a break and a tab .`);
  });

  it('includes indexable non-job campaign pages and custom main-page descriptions', () => {
    const txt = llmsTxt({
      articles: [],
      jobPages: [],
      campaignPages: [
        { slug: 'hamilton-foster', title: 'Foster in Hamilton', description: 'Local info for Hamilton families.', noindex: false },
        { slug: 'private-lp', title: 'Hidden', description: 'Private', noindex: true },
        { slug: 'admin', title: 'Reserved', description: 'Nope', noindex: false },
      ],
      mainDescriptions: { 'about-fostering': 'Custom description for About Fostering.' },
      today: TODAY,
    });
    expect(headings(txt)).toContain('## Additional pages');
    expect(txt).toContain(`- [Foster in Hamilton](${ORIGIN}/hamilton-foster): Local info for Hamilton families.`);
    expect(txt).not.toContain('private-lp');
    expect(txt).not.toContain(`${ORIGIN}/admin`);
    expect(txt).toContain(`- [About Fostering](${ORIGIN}/about-fostering): Custom description for About Fostering.`);
  });
});

describe('an llms.txt list line', () => {
  it('drops brackets, backticks and a trailing backslash from the name, so the link stays whole', () => {
    expect(llmsItem('A [bracketed] `code` name', 'https://x.ca/a')).toBe('- [A bracketed code name](https://x.ca/a)');
    expect(llmsItem('Ends with a slash \\\\ ', 'https://x.ca/a')).toBe('- [Ends with a slash](https://x.ca/a)');
  });

  it('falls back to the slug, then the address, for an empty name', () => {
    expect(llmsItem('', 'https://x.ca/a', '', 'my-slug')).toBe('- [my-slug](https://x.ca/a)');
    expect(llmsItem('[]', 'https://x.ca/a')).toBe('- [https://x.ca/a](https://x.ca/a)');
  });

  it('caps long text and trims what is left', () => {
    const line = llmsItem(`${'a'.repeat(199)} b`, 'https://x.ca/a', `${'n'.repeat(299)} more`);
    expect(line).toBe(`- [${'a'.repeat(199)}](https://x.ca/a): ${'n'.repeat(299)}`);
  });
});

import { describe, expect, it } from 'vitest';
import { pageIssues, siteFixes, siteOutline, sitePaths, type AuditRow } from './seo-audit';
import { evaluateSeo, scoreWords, type CategorySummary, type CheckStatus, type SeoCheckId } from './seo-check';

const items = (checks: Partial<Record<SeoCheckId, CheckStatus>>, category: 'search' | 'ai') =>
  Object.entries(checks).map(([id, status]) => ({ id: id as SeoCheckId, category, status, label: `${id} is ${status}`, detail: '' }));
const page = (checks: Partial<Record<SeoCheckId, CheckStatus>>, duplicateTitlePeers: string[] = []): Pick<AuditRow, 'report' | 'duplicateTitlePeers'> => {
  const report = evaluateSeo({ kind: 'page', item: 'home', path: '/', title: '', description: '', today: '2026-12-28', blocks: [] });
  return { report: { ...report, search: { ...report.search, items: items(checks, 'search') }, ai: { ...report.ai, items: [] } }, duplicateTitlePeers };
};

describe('The site’s other pages, for Claude', () => {
  it('lists what the public can find, without the page itself', () => {
    const row = (path: string, over: Partial<AuditRow> = {}) => ({
      path, published: true, noindex: false, ...over,
      report: evaluateSeo({ kind: 'page', item: 'x', path, title: `T ${path}`, description: path === '/b' ? '' : 'About it.', usingFallbackDesc: path === '/b', today: '2026-12-28', blocks: [
        { kind: 'hero', body: '{"heading":"Main"}' }, { kind: 'heading', body: '{"text":"First part"}' }, { kind: 'heading', body: '{"text":"Second part"}' },
      ] }),
    });
    expect(siteOutline([row('/a'), row('/b'), row('/here'), row('/draft', { published: false }), row('/hidden', { noindex: true })], '/here').split('\n')).toEqual([
      '- /a: T /a. About it. Headings: Main; First part; Second part', '- /b: T /b. Headings: Main; First part; Second part',
    ]);
    const closedJob = {
      path: '/careers/closed-job',
      published: true,
      noindex: false,
      report: evaluateSeo({
        kind: 'campaign',
        item: 'closed-job',
        path: '/careers/closed-job',
        title: 'Closed Job | Safe Harbours',
        description: 'Closed role.',
        noindex: false,
        published: true,
        today: '2026-12-28',
        blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Closed', city: 'Hamilton', posted: '2026-01-01', closes: '2026-02-01', intro: '<p>Closed role.</p>' }) }],
      }),
    };
    const hiddenByFeed = {
      path: '/careers/feed-hidden',
      published: true,
      noindex: false,
      report: evaluateSeo({
        kind: 'campaign',
        item: 'feed-hidden',
        path: '/careers/feed-hidden',
        title: 'Feed Job | Safe Harbours',
        description: 'Hidden by feed.',
        noindex: false,
        published: true,
        jobsFromFeed: true,
        today: '2026-12-28',
        blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Feed', city: 'Hamilton', posted: '2026-12-01', intro: '<p>Role.</p>' }) }],
      }),
    };
    const rows = [row('/a'), row('/b'), row('/here'), row('/draft', { published: false }), row('/hidden', { noindex: true }), closedJob, hiddenByFeed];
    expect(sitePaths(rows, '/here')).toEqual(new Set(['/a', '/b']));
    expect(siteOutline(rows, '/here')).not.toContain('/careers/closed-job');
    expect(siteOutline(rows, '/here')).not.toContain('/careers/feed-hidden');
  });
});

describe('What to fix first on /admin/seo', () => {
  it('lists each problem once, with its number of pages, the ones that hold pages back first', () => {
    const fixes = siteFixes([
      page({ images: 'ok', description: 'bad', title: 'good' }),
      page({ images: 'ok', description: 'ok' }),
      page({ images: 'ok', headings: 'bad' }, ['Home']),
    ]);
    expect(fixes.map((f) => [f.id, f.pages, f.worst])).toEqual([
      ['description', 2, 'bad'],
      ['headings', 1, 'bad'],
      ['images', 3, 'ok'],
      ['same-title', 1, 'ok'],
    ]);
    expect(fixes.every((f) => f.label !== '')).toBe(true);
  });

  it('names a page’s own problems worst first', () => {
    const issues = pageIssues(page({ links: 'ok', description: 'bad', length: 'good' }, ['Home']));
    expect(issues.map((i) => i.id)).toEqual(['description', 'same-title', 'links']);
    expect(issues[1].label).toBe('Same search title as Home');
  });

  it('counts a page hidden from search once, as serious as the worse of its two checks', () => {
    const report = evaluateSeo({ kind: 'campaign', item: 'spring', path: '/spring', title: 'Spring', description: '', today: '2026-12-28', noindex: true, published: true, blocks: [] });
    expect(report.search.items.find((i) => i.id === 'visibility')?.status).toBe('ok');
    expect(report.ai.items.find((i) => i.id === 'ai-crawlers')?.status).toBe('bad');
    const issues = pageIssues({ report, duplicateTitlePeers: [] });
    expect(issues.filter((i) => i.id === 'visibility' || i.id === 'ai-crawlers')).toEqual([{ id: 'visibility', status: 'bad', label: 'Hidden from search engines' }]);
  });

  it('says so when a published article is not on the Resources page', () => {
    const article = { title: 'Guide', excerpt: 'A guide.', body: '<p>Text.</p>', heroImage: '', author: 'Safe Harbours', date: '2026-03-03', category: 'Guides', related: [], indexOrder: null, featured: false };
    const report = evaluateSeo({ kind: 'article', item: 'guide', path: '/resources/guide', title: 'Guide', description: 'A guide.', today: '2026-12-28', published: true, article });
    expect(pageIssues({ report, duplicateTitlePeers: [] })).toContainEqual({ id: 'ai-crawlers', status: 'ok', label: 'Reachable by AI bots, but off the Resources list' });
  });

  it('leaves out nothing that a page’s scores count', () => {
    const report = evaluateSeo({ kind: 'page', item: 'home', path: '/', title: '', description: '', today: '2026-12-28', blocks: [] });
    const open = [...report.search.items, ...report.ai.items].filter((i) => i.status !== 'good').map((i) => i.id);
    expect(pageIssues({ report, duplicateTitlePeers: [] }).map((i) => i.id).sort()).toEqual(open.sort());
  });
});

describe('scoreWords', () => {
  const score = (status: CheckStatus, checks: Partial<Record<SeoCheckId, CheckStatus>>): Pick<CategorySummary, 'status' | 'items'> => ({ status, items: items(checks, 'search') });
  it('counts only what gives the page its score', () => {
    expect(scoreWords(score('bad', { title: 'bad', images: 'ok', links: 'good' }))).toBe('1 to fix');
    expect(scoreWords(score('ok', { title: 'ok', images: 'ok' }))).toBe('2 to improve');
    expect(scoreWords(score('good', { title: 'good', images: 'ok' }))).toBe('Good');
  });
});

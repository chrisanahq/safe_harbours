import { describe, expect, it } from 'vitest';
import { pageIssues, siteFixes, type AuditRow } from './seo-audit';
import { evaluateSeo, scoreWords, type CategorySummary, type CheckStatus, type SeoCheckId } from './seo-check';

const items = (checks: Partial<Record<SeoCheckId, CheckStatus>>, category: 'search' | 'ai') =>
  Object.entries(checks).map(([id, status]) => ({ id: id as SeoCheckId, category, status, label: `${id} is ${status}`, detail: '' }));
const page = (checks: Partial<Record<SeoCheckId, CheckStatus>>, duplicateTitlePeers: string[] = []): Pick<AuditRow, 'report' | 'duplicateTitlePeers'> => {
  const report = evaluateSeo({ kind: 'page', item: 'home', path: '/', title: '', description: '', today: '2026-12-28', blocks: [] });
  return { report: { ...report, search: { ...report.search, items: items(checks, 'search') }, ai: { ...report.ai, items: [] } }, duplicateTitlePeers };
};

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

  it('names a page’s own problems worst first, and leaves out what the site looks after by itself', () => {
    const issues = pageIssues(page({ links: 'ok', description: 'bad', 'ai-schema': 'ok', 'ai-crawlers': 'bad', length: 'good' }, ['Home']));
    expect(issues.map((i) => i.id)).toEqual(['description', 'same-title', 'links']);
    expect(issues[1].label).toBe('Same search title as Home');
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

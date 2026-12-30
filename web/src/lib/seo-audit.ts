// Server-side SEO & AI audit aggregator for /admin/seo and duplicate focus-phrase
// lookup inside the three editors. Uses strict D1 reads and strict seo_meta parsing
// so a failed or unreadable read never presents an empty audit or overwrites settings.
import { listAdminArticlesStrict, listArticlesForAuditStrict } from './articles';
import { usesJobFeed } from './careers';
import { getSettingsStrict, listAllMainBlocksForAuditStrict } from './content';
import { isoDate, todayInOrg } from './dates';
import { listAdminPagesStrict, listPagesForAuditStrict } from './landing-pages';
import { resolvedMainPageMeta } from './main-page-meta';
import { EDITABLE_PAGES } from './pages';
import { evaluateSeo, type CheckStatus, type SeoCheckId, type SeoReport } from './seo-check';
import { findDuplicatePhrases, getSeoEntry, parseSeoMetaStrict, SEO_META_KEY, seoKey, type PhraseOwner, type SeoKind, type SeoMetaMap } from './seo-meta';

export interface OtherPhraseEntry {
  key: string;
  label: string;
  phrase: string;
}

export interface AuditRow {
  kind: SeoKind;
  item: string;
  key: string;
  name: string;
  path: string;
  editHref: string;
  published: boolean;
  noindex: boolean;
  job: boolean;
  focusPhrase: string;
  duplicateFocusPeers: string[];
  duplicateTitlePeers: string[];
  report: SeoReport;
  worst: CheckStatus;
}

export interface SiteAuditSummary {
  total: number;
  bad: number;
  ok: number;
  good: number;
  fixes: SiteFix[];
  rows: AuditRow[];
}

/** A check, or the one problem only the whole site can show: two pages with the same search title. */
export type FixId = SeoCheckId | 'same-title';

/** One thing to fix, and how many pages ask for it. */
export interface SiteFix {
  id: FixId;
  label: string;
  pages: number;
  worst: Exclude<CheckStatus, 'good'>;
}

/**
 * How "What to fix first" on /admin/seo names each check. One name covers everything
 * that check can find: `images` is also an article without a main photo.
 */
const FIX_LABELS: Record<FixId, string> = {
  description: 'Write a complete search description',
  title: 'Adjust the search title',
  'same-title': 'Give each page its own search title',
  images: 'Add or describe pictures',
  headings: 'Tidy up the headings',
  length: 'Add more text',
  readability: 'Shorten long paragraphs and sentences',
  links: 'Link to other pages on the site',
  'focus-placement': 'Use the focus phrase in the key spots',
  'focus-density': 'Use the focus phrase a natural amount',
  'focus-duplicate': 'Give each page its own focus phrase',
  'ai-lead': 'Open with a clear, short summary',
  'ai-questions': 'Answer questions people ask',
  'ai-facts': 'Add facts and Ontario details',
  'ai-scannable': 'Break up the text with lists and sections',
  'ai-trust': 'Review the page’s details and dates',
  visibility: 'Check pages hidden from search or not published',
  'ai-crawlers': 'Put the article on the Resources page', // all that is left of it: see pageIssues
  'ai-schema': 'Add an FAQ section',
};

/**
 * What one page still asks for, worst first: the lines under its name on /admin/seo.
 * A page that is hidden or not published fails two checks, one for search engines and one
 * for AI. That is one thing to fix, as serious as the worse of the two.
 */
export function pageIssues(row: Pick<AuditRow, 'report' | 'duplicateTitlePeers'>): { id: FixId; status: SiteFix['worst']; label: string }[] {
  const issues: ReturnType<typeof pageIssues> = [];
  if (row.duplicateTitlePeers.length > 0) {
    issues.push({ id: 'same-title', status: 'ok', label: `Same search title as ${row.duplicateTitlePeers[0]}` });
  }
  for (const { id, status, label } of [...row.report.search.items, ...row.report.ai.items]) {
    if (status === 'good') continue;
    const visibility = id === 'ai-crawlers' && issues.find((i) => i.id === 'visibility');
    if (visibility) {
      if (status === 'bad') visibility.status = 'bad';
    } else issues.push({ id, status, label });
  }
  return issues.sort((a, b) => Number(b.status === 'bad') - Number(a.status === 'bad'));
}

/** Every problem on the site, the ones that hold back the most pages first. */
export function siteFixes(rows: Pick<AuditRow, 'report' | 'duplicateTitlePeers'>[]): SiteFix[] {
  const found = new Map<FixId, { pages: number; bad: number }>();
  for (const { id, status } of rows.flatMap(pageIssues)) {
    const seen = found.get(id) ?? { pages: 0, bad: 0 };
    found.set(id, { pages: seen.pages + 1, bad: seen.bad + Number(status === 'bad') });
  }
  return [...found]
    .sort(([, a], [, b]) => b.bad - a.bad || b.pages - a.pages)
    .map(([id, { pages, bad }]) => ({ id, label: FIX_LABELS[id], pages, worst: bad > 0 ? 'bad' : 'ok' }));
}

const MAIN_AUDIT_PAGES = EDITABLE_PAGES.filter((p) => p.key !== 'menu');

function worstOf(a: CheckStatus, b: CheckStatus): CheckStatus {
  if (a === 'bad' || b === 'bad') return 'bad';
  if (a === 'ok' || b === 'ok') return 'ok';
  return 'good';
}

/**
 * Load all OTHER existing pages/articles that have a saved focus phrase,
 * reading only lightweight page/article metadata (never full bodies).
 */
export async function loadSeoContextStrict(excludeKey: string): Promise<{
  seoMeta: SeoMetaMap;
  otherPhrases: OtherPhraseEntry[];
  publishedArticleSlugs: string[];
}> {
  const [settings, pages, articles] = await Promise.all([
    getSettingsStrict(),
    listAdminPagesStrict(),
    listAdminArticlesStrict(),
  ]);
  const seoMeta = parseSeoMetaStrict(settings[SEO_META_KEY]);
  const existing = new Map<string, string>();
  for (const p of MAIN_AUDIT_PAGES) existing.set(seoKey('page', p.key), p.name);
  for (const p of pages) existing.set(seoKey('campaign', p.slug), p.title || p.slug);
  for (const a of articles) existing.set(seoKey('article', a.slug), a.title || a.slug);

  const otherPhrases: OtherPhraseEntry[] = [];
  for (const [key, label] of existing) {
    if (key === excludeKey) continue;
    const phrase = Object.hasOwn(seoMeta, key) ? (seoMeta[key].focusPhrase ?? '') : '';
    if (phrase) otherPhrases.push({ key, label, phrase });
  }
  const publishedArticleSlugs = articles.filter((a) => a.published).map((a) => a.slug);
  return { seoMeta, otherPhrases, publishedArticleSlugs };
}

/**
 * Run the full Search & AI audit across all fixed pages, campaign pages, and articles: of
 * their newest version, or with `live` of the one visitors see.
 */
export async function runSiteSeoAuditStrict(live = false): Promise<SiteAuditSummary> {
  const mainKeys = MAIN_AUDIT_PAGES.map((p) => p.key);
  const [settings, mainBlocks, campaignPages, articles] = await Promise.all([
    getSettingsStrict(),
    listAllMainBlocksForAuditStrict(mainKeys, live),
    listPagesForAuditStrict(live),
    listArticlesForAuditStrict(live),
  ]);

  const seoMeta = parseSeoMetaStrict(settings[SEO_META_KEY]);
  const today = todayInOrg();
  const jobsFromFeed = usesJobFeed();
  const publishedArticleSlugs = articles.filter((a) => a.published).map((a) => a.slug);

  // First pass: collect focus phrases and effective titles to flag site-wide duplicates.
  const phraseOwners: PhraseOwner[] = [];
  const titleGroups = new Map<string, { key: string; label: string }[]>();

  const recordTitle = (key: string, label: string, title: string) => {
    const norm = title.trim().toLowerCase();
    if (!norm) return;
    const list = titleGroups.get(norm) ?? [];
    list.push({ key, label });
    titleGroups.set(norm, list);
  };

  for (const p of MAIN_AUDIT_PAGES) {
    const key = seoKey('page', p.key);
    const meta = resolvedMainPageMeta(p.key, seoMeta);
    if (meta.focusPhrase) phraseOwners.push({ key, label: p.name, phrase: meta.focusPhrase });
    recordTitle(key, p.name, meta.title);
  }
  for (const p of campaignPages) {
    const key = seoKey('campaign', p.slug);
    const entry = getSeoEntry(seoMeta, 'campaign', p.slug);
    const label = p.title || p.slug;
    if (entry.focusPhrase) phraseOwners.push({ key, label, phrase: entry.focusPhrase });
    recordTitle(key, label, p.title || 'Safe Harbours');
  }
  for (const a of articles) {
    const key = seoKey('article', a.slug);
    const entry = getSeoEntry(seoMeta, 'article', a.slug);
    const label = a.title || a.slug;
    if (entry.focusPhrase) phraseOwners.push({ key, label, phrase: entry.focusPhrase });
    recordTitle(key, label, `${a.title} | Safe Harbours`);
  }

  const dupPhrases = findDuplicatePhrases(phraseOwners);
  const dupTitles = new Map<string, string[]>();
  for (const group of titleGroups.values()) {
    if (group.length < 2) continue;
    for (const member of group) {
      dupTitles.set(member.key, group.filter((o) => o.key !== member.key).map((o) => o.label));
    }
  }

  const rows: AuditRow[] = [];

  for (const p of MAIN_AUDIT_PAGES) {
    const key = seoKey('page', p.key);
    const meta = resolvedMainPageMeta(p.key, seoMeta);
    const blocks = mainBlocks.get(p.key) ?? [];
    const peers = (dupPhrases.get(key) ?? []).map((x) => x.label);
    const report = evaluateSeo({
      kind: 'page',
      item: p.key,
      path: p.path,
      title: meta.title,
      description: meta.description,
      usingFallbackDesc: meta.usingSiteFallbackDesc,
      focusPhrase: meta.focusPhrase,
      duplicateFocusPeers: peers,
      noindex: meta.noindex,
      published: true,
      today,
      ...(p.key === 'resources' ? { publishedArticleSlugs } : {}),
      blocks,
    });
    rows.push({
      kind: 'page',
      item: p.key,
      key,
      name: p.name,
      path: p.path,
      editHref: `/admin/edit/${p.key}`,
      published: true,
      noindex: meta.noindex,
      job: false,
      focusPhrase: meta.focusPhrase,
      duplicateFocusPeers: peers,
      duplicateTitlePeers: dupTitles.get(key) ?? [],
      report,
      worst: worstOf(report.search.status, report.ai.status),
    });
  }

  for (const p of campaignPages) {
    const key = seoKey('campaign', p.slug);
    const entry = getSeoEntry(seoMeta, 'campaign', p.slug);
    const path = p.job ? `/careers/${p.slug}` : `/${p.slug}`;
    const peers = (dupPhrases.get(key) ?? []).map((x) => x.label);
    const report = evaluateSeo({
      kind: 'campaign',
      item: p.slug,
      path,
      title: p.title,
      description: p.description,
      usingFallbackDesc: p.description.trim() === '',
      focusPhrase: entry.focusPhrase ?? '',
      duplicateFocusPeers: peers,
      noindex: p.noindex,
      liveNoindex: p.liveNoindex,
      published: p.published,
      jobsFromFeed,
      today,
      blocks: p.blocks,
    });
    rows.push({
      kind: 'campaign',
      item: p.slug,
      key,
      name: p.title || p.slug,
      path,
      editHref: `/admin/pages/${p.slug}`,
      published: p.published,
      noindex: p.noindex,
      job: p.job,
      focusPhrase: entry.focusPhrase ?? '',
      duplicateFocusPeers: peers,
      duplicateTitlePeers: dupTitles.get(key) ?? [],
      report,
      worst: worstOf(report.search.status, report.ai.status),
    });
  }

  for (const a of articles) {
    const key = seoKey('article', a.slug);
    const entry = getSeoEntry(seoMeta, 'article', a.slug);
    const path = `/resources/${a.slug}`;
    const peers = (dupPhrases.get(key) ?? []).map((x) => x.label);
    const dateStr = isoDate(a.date);
    const report = evaluateSeo({
      kind: 'article',
      item: a.slug,
      path,
      title: a.title ? `${a.title} | Safe Harbours` : '',
      description: a.excerpt,
      usingFallbackDesc: a.excerpt.trim() === '',
      focusPhrase: entry.focusPhrase ?? '',
      duplicateFocusPeers: peers,
      noindex: false,
      published: a.published,
      today,
      publishedArticleSlugs,
      article: {
        title: a.title,
        excerpt: a.excerpt,
        body: a.body,
        heroImage: a.heroImage,
        author: a.author,
        date: dateStr,
        category: a.category,
        related: a.related,
        indexOrder: a.indexOrder,
        featured: a.featured,
      },
    });
    rows.push({
      kind: 'article',
      item: a.slug,
      key,
      name: a.title || a.slug,
      path,
      editHref: `/admin/articles/${a.slug}`,
      published: a.published,
      noindex: false,
      job: false,
      focusPhrase: entry.focusPhrase ?? '',
      duplicateFocusPeers: peers,
      duplicateTitlePeers: dupTitles.get(key) ?? [],
      report,
      worst: worstOf(report.search.status, report.ai.status),
    });
  }

  const bad = rows.filter((r) => r.worst === 'bad').length;
  const ok = rows.filter((r) => r.worst === 'ok').length;
  const good = rows.filter((r) => r.worst === 'good').length;

  return {
    total: rows.length,
    bad,
    ok,
    good,
    fixes: siteFixes(rows),
    rows,
  };
}

const OUTLINE_HEADINGS = 12;

const isPubliclyLinkable = (r: Pick<AuditRow, 'path' | 'published' | 'noindex' | 'report'>, exceptPath: string): boolean =>
  r.published && !r.noindex && !r.report.noindex && r.path !== exceptPath;

/** The site's other public pages, one line each, so that Claude knows what is covered where. */
export function siteOutline(rows: Pick<AuditRow, 'path' | 'published' | 'noindex' | 'report'>[], exceptPath: string): string {
  return rows
    .filter((r) => isPubliclyLinkable(r, exceptPath))
    .map(({ path, report: { snippet, headings } }) => {
      const about = snippet.usingFallbackDesc ? '' : ` ${snippet.description}`;
      const parts = headings.slice(0, OUTLINE_HEADINGS).join('; ');
      return `- ${path}: ${snippet.title}.${about}${parts ? ` Headings: ${parts}` : ''}`;
    })
    .join('\n');
}

/** The exact public paths Claude may link to on other pages of this site. */
export function sitePaths(rows: Pick<AuditRow, 'path' | 'published' | 'noindex' | 'report'>[], exceptPath: string): Set<string> {
  return new Set(
    rows
      .filter((r) => isPubliclyLinkable(r, exceptPath))
      .map((r) => r.path),
  );
}

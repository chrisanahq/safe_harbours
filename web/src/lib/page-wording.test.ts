// The Careers and Resources pages, drawn by the real page files on a real SQLite
// database with the site's own tables: the words editors can change, and the jobs,
// articles and forms that must be there whatever is stored.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { openPage, readHtml as read } from '../../test/dom';
import { saveArticleDraft } from './articles';
import { BLOCK_SPECS, cleanBlocks, storedValues } from './blocks';
import { getBlocksForEditing, hasUnpublishedChanges, kindAndBody, replaceBlocks, type CareersData, type ResourcesData } from './content';
import { discardDraft } from './history';
import { getPageStrict, savePageDraft } from './landing-pages';
import { copyItem } from './page-actions';
import { ALL_KINDS, EDITABLE_PAGES } from './pages';
import { publishDraft } from './publish';
import { seededPages } from './seed-rows';
import { startingBlocks } from './starting-blocks';
import { getVersion, listVersions } from './versions';

type Key = 'careers' | 'resources';
type Component = Parameters<AstroContainer['renderToResponse']>[0];
const pages = import.meta.glob<Component>('../pages/{careers,resources}.astro', { import: 'default' });
const anyPage = import.meta.glob<Component>('../pages/[[]...slug[]].astro', { import: 'default' });
const start: { careers: CareersData; resources: ResourcesData } = { careers: BLOCK_SPECS.careers.defaults, resources: BLOCK_SPECS.resources.defaults };

let db: ReturnType<typeof testDb>;
beforeEach(() => {
  db = testDb();
  Object.assign(env, { DB: db.d1, ADMIN_TOKEN: 'pw' });
});
afterEach(() => { for (const k of ['DB', 'ADMIN_TOKEN', 'FILEDROP_JOB_POSTINGS']) Reflect.deleteProperty(env, k); vi.restoreAllMocks(); });

/** The page as a visitor gets it, or its draft as a signed-in editor sees it. */
async function open(page: Key, { preview = false } = {}) {
  const container = await AstroContainer.create();
  const request = new Request(`https://x.example/${page}${preview ? '?preview=1' : ''}`, { headers: preview ? { cookie: 'sh_admin=pw' } : {} });
  const res = await container.renderToResponse(await pages[`../pages/${page}.astro`](), { request });
  const document = read(await res.text());
  const all = (sel: string) => [...document.querySelectorAll(`#content ${sel}`)].map((el) => el.textContent.replace(/\s+/g, ' ').trim());
  return { status: res.status, document, all, text: all('.cms-block-wrap').join() };
}
const save = (page: Key, body: object) => replaceBlocks(page, 'main', [{ kind: page, body: JSON.stringify(body) }]);
const goLive = async (page: Key, body: object) => { await save(page, body); await publishDraft('page', page, ''); };

it('describes a copy of a main page in its own words, or in general, never in those of the original', async () => {
  await replaceBlocks('terms-conditions', 'main', seededPages()['terms-conditions']);
  const copy = await copyItem('page', 'terms-conditions');
  if (!copy.ok) throw new Error(copy.error);
  const described = async (description: string) => {
    const page = await getPageStrict(copy.item, 'draft');
    if (page) await savePageDraft({ ...page, description });
    await publishDraft('campaign', copy.item, '');
    const [load] = Object.values(anyPage);
    const res = await (await AstroContainer.create()).renderToResponse(await load(), { request: new Request(`https://x.example/${copy.item}`), params: { slug: copy.item } });
    const document = read(await res.text());
    return ['meta[name="description"]', 'meta[property="og:description"]'].map((sel) => document.querySelector(sel)?.getAttribute('content'));
  };
  for (const words of await described('')) expect(words).toMatch(/^Safe Harbours is an Ontario treatment foster care agency/);
  expect(await described('Our spring event')).toEqual(['Our spring event', 'Our spring event']);
});

const saveJob = async () => {
  const blocks = [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Night cook', city: 'Hamilton' }) }];
  await savePageDraft({ slug: 'night-cook', title: 'Night cook', description: '', noindex: false, inNav: false, blocks });
  await publishDraft('campaign', 'night-cook', '');
};
const saveArticle = async () => {
  await saveArticleDraft({ slug: 'a', title: 'An article', heroImage: '', thumbnail: '', excerpt: '', author: '', date: new Date('2026-12-01'), category: '', body: '<p>x</p>', related: [], indexOrder: 1, featured: false });
  await publishDraft('article', 'a', '');
};

/** Every text of a section, its list items' too. */
const wordsOf = (body: object): string[] =>
  Object.values(body).flatMap((v: unknown) => (typeof v === 'string' ? (/^(url\(|\/)/.test(v) ? [] : [v.replace(/<[^>]+>/g, '')]) : Array.isArray(v) ? v.flatMap((i: object) => wordsOf(i)) : []));

describe.each(['careers', 'resources'] as const)('the words of the %s page', (page) => {
  it('are the ones in the code while nothing is stored', async () => {
    const { status, text, document } = await open(page);
    expect(status).toBe(200);
    expect(wordsOf(start[page]).length).toBeGreaterThan(4);
    for (const words of wordsOf(start[page])) expect(text).toContain(words);
    expect(document.querySelector('#content')?.innerHTML).toContain(page === 'careers' ? 'Hero-Section-scaled-1920.webp' : 'blog-hero-scaled-1920.webp');
    expect(kindAndBody(await getBlocksForEditing(page, 'main'))).toEqual(startingBlocks(page));
    expect(await hasUnpublishedChanges(page, 'main')).toBe(false);
  });

  it('are those too when the database can’t be read, but the editor doesn’t open on them', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await goLive(page, { ...start[page], heading: 'Changed' });
    db.sqlite.exec('DROP TABLE content_blocks');
    expect((await open(page)).all('h1')).toEqual([start[page].heading]);
    await expect(getBlocksForEditing(page, 'main')).rejects.toThrow();
  });

  it('are the stored ones once published, and only an editor sees a draft', async () => {
    await save(page, { ...start[page], heading: 'New title' });
    expect((await open(page)).all('h1')).toEqual([start[page].heading]);
    expect((await open(page, { preview: true })).all('h1')).toEqual(['New title']);
    await publishDraft('page', page, '');
    expect((await open(page)).all('h1')).toEqual(['New title']);
    await save(page, { ...start[page], heading: 'Another idea' });
    await discardDraft('page', page, '');
    expect((await open(page, { preview: true })).all('h1')).toEqual(['New title']);
  });

  it('are kept as the first old version by the first publish', async () => {
    await goLive(page, { ...start[page], heading: 'New title' });
    const versions = (await listVersions('page', page)) ?? [];
    expect(versions).toHaveLength(2);
    expect((await getVersion(versions[1].id))?.body).toEqual(startingBlocks(page));
  });

  it('are saved back exactly when nothing was changed', () => {
    const [stored] = startingBlocks(page);
    expect(cleanBlocks([stored], storedValues([stored]))).toEqual({ ok: true, blocks: [stored], notes: [] });
    // And nothing in them is something an editor could not have saved.
    const cleaned = cleanBlocks([stored], new Set());
    expect(cleaned.ok && JSON.parse(cleaned.blocks[0].body)).toEqual(start[page]);
  });

  it('are offered on that page only', () => {
    expect(ALL_KINDS).not.toContain(page);
    expect(EDITABLE_PAGES.filter((p) => p.single === page || p.palette.includes(page)).map((p) => p.key)).toEqual([page]);
  });
});

// Boxes left empty, a section from before a field existed, and rows edited by hand.
const ODD: [string, string][] = [['nothing in it', '{}'], ['a title only', '{"heading":"Just this"}'], ['a body that can’t be read', '{"heading": "Bro'], ['a body of another shape', '[1]']];

describe.each(ODD)('a stored section with %s', (_what, body) => {
  it('still lists the jobs, at the address links lead to', async () => {
    await saveJob();
    await replaceBlocks('careers', 'main', [{ kind: 'careers', body }]);
    await publishDraft('page', 'careers', '');
    const page = await open('careers');
    expect(page.status).toBe(200);
    expect(page.all('#job_list li h3')).toEqual(['Night cook']);
  });

  it('still lists the articles, with the search and the sign-up form', async () => {
    await saveArticle();
    await replaceBlocks('resources', 'main', [{ kind: 'resources', body }]);
    await publishDraft('page', 'resources', '');
    const { status, all } = await open('resources');
    expect(status).toBe(200);
    expect(all('[data-res-card] h2')).toEqual(['An article']);
    expect(all('#res-search')).toHaveLength(1);
    expect(all('form[data-endpoint="/api/subscribe"]')).toHaveLength(1);
  });
});

describe('the job list on the Careers page', () => {
  it('is there even when the page’s section is not', async () => {
    await saveJob();
    await replaceBlocks('careers', 'main', [{ kind: 'heading', body: '{"text":"Stray"}' }]);
    await publishDraft('page', 'careers', '');
    expect((await open('careers')).all('#job_list li h3')).toEqual(['Night cook']);
  });

  it('says so in the editors’ words when there are no openings, with the email link', async () => {
    await goLive('careers', { ...start.careers, noJobs: 'Nothing today, but', noJobsLink: 'write to us', noJobsAfter: '.' });
    const { all, document } = await open('careers');
    expect(all('#job_list .notice')).toEqual(['Nothing today, but write to us.']);
    expect(document.querySelector('#job_list .notice a')?.getAttribute('href')).toMatch(/^mailto:/);
    // Without words the link shows its address: it is never a link nobody can see.
    await goLive('careers', { ...start.careers, noJobsLink: '' });
    expect((await open('careers')).all('#job_list .notice a')[0]).toContain('@');
  });

  it('keeps its own message when the jobs can’t be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    env.FILEDROP_JOB_POSTINGS = 'on'; // and no connection
    const { status, all } = await open('careers');
    expect(status).toBe(503);
    expect(all('#job_list .notice')[0]).toContain('We couldn’t load the openings.');
    expect(all('h1')).toEqual([start.careers.heading]);
  });
});

it.each([['points', null], ['img', null], ['collegeImg', null]])('draws the Careers page when its %s is stored as nothing', async (field, value) => {
  expect(start.careers).toHaveProperty(field);
  await saveJob();
  await goLive('careers', { ...start.careers, [field]: value });
  expect((await open('careers')).all('#job_list li h3')).toEqual(['Night cook']);
});

it('numbers the points on the Careers page by itself', async () => {
  await goLive('careers', { ...start.careers, points: [{ title: 'One' }, { text: 'Two' }] });
  expect((await open('careers')).all('.whywork__num')).toEqual(['01', '02']);
});

it('offers only listed guides as starting points and keeps the search and reset working', async () => {
  const slug = 'how-much-does-fostering-a-child-cost-in-ontario';
  await saveArticleDraft({ slug, title: 'Costs', heroImage: '', thumbnail: '', excerpt: '', author: '', date: new Date('2026-12-01'), category: 'Costs and Pay', body: '<p>x</p>', related: [], indexOrder: 1, featured: false });
  expect((await open('resources')).all('.starting-points a')).toHaveLength(0);
  await publishDraft('article', slug, '');
  const { document } = await open('resources');
  const win = openPage(document.documentElement.outerHTML, () => undefined);
  const questions = win.document.querySelector<HTMLElement>('.starting-points');
  expect(questions?.querySelectorAll('a')).toHaveLength(1);
  expect(questions?.querySelector('a')?.getAttribute('href')).toBe('/resources/' + slug);
  const search = win.document.querySelector<HTMLInputElement>('#res-search');
  if (!search) throw new Error('Missing search');
  search.value = 'no matches';
  search.dispatchEvent(new win.Event('input'));
  expect(questions?.hidden).toBe(true);
  expect(win.document.querySelector('#res-count')?.textContent).toBe('0 resources');
  win.document.querySelector<HTMLButtonElement>('#res-clear')?.click();
  expect(questions?.hidden).toBe(false);
  expect(win.document.querySelector('#res-count')?.textContent).toBe('1 resource');
  win.close();
});

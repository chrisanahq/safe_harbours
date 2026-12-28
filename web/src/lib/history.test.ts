// Old versions, the trash and "changed since you opened it", on a real SQLite
// database with the site's own tables.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { POST as saveBlocks } from '../pages/api/admin/blocks';
import { getArticleStrict, saveArticleDraft, type Article } from './articles';
import { getBlocksStrict, kindAndBody, replaceBlocks } from './content';
import { bringBack, changedElsewhere, CHANGED_ELSEWHERE, currentStamp, deleteItem, discardDraft, GONE_ELSEWHERE, restoreVersion } from './history';
import { getPageStrict, savePageDraft, type Page } from './landing-pages';
import { publishDraft } from './publish';
import { saveRedirect } from './redirects';
import { getVersion, listTrash, listVersions } from './versions';

const BY = 'editor@example.org';
let db: ReturnType<typeof testDb>;

beforeEach(() => {
  db = testDb();
  env.DB = db.d1;
  vi.useFakeTimers({ now: new Date('2026-12-27T15:00:00Z') });
});
afterEach(() => { delete env.DB; delete env.ADMIN_TOKEN; vi.useRealTimers(); vi.restoreAllMocks(); });

/** Each write gets its own time, as in life. */
const tick = () => vi.advanceTimersByTime(1000);
const text = (t: string) => [{ kind: 'heading', body: JSON.stringify({ text: t }) }];
const draftPage = async (t: string) => { tick(); return replaceBlocks('our-story', 'main', text(t)); };
const publishStory = async (t: string) => { await draftPage(t); tick(); expect(await publishDraft('page', 'our-story', BY)).toMatchObject({ ok: true }); };
const story = async (state: 'draft' | 'published') => kindAndBody(await getBlocksStrict('our-story', 'main', state)).map((b) => (JSON.parse(b.body) as { text: string }).text);
const kept = async (kind: 'page' | 'campaign' | 'article', item: string) => (await listVersions(kind, item)) ?? [];

const article = (over: Partial<Article> = {}): Article => ({
  slug: 'a', title: 'A', heroImage: '', thumbnail: '', excerpt: '', author: 'Safe Harbours', date: new Date('2026-12-01'),
  category: '', related: ['b'], indexOrder: 3, featured: false, body: '<p>One</p>', ...over,
});
const campaign = (over: Partial<Page> = {}): Page => ({ slug: 'spring', title: 'Spring', description: 'd', blocks: text('One'), noindex: true, inNav: false, ...over });

describe('keeping versions', () => {
  it('keeps a copy of every publish, with who and when, newest first', async () => {
    await publishStory('One');
    await publishStory('Two');
    const versions = await kept('page', 'our-story');
    expect(versions.map((v) => [v.reason, v.by, v.title])).toEqual([['published', BY, 'Our Story'], ['published', BY, 'Our Story']]);
    expect((await getVersion(versions[1].id))?.body).toEqual(text('One'));
  });

  it('also keeps what was live before this existed, at the first publish', async () => {
    await publishStory('Old site');
    db.sqlite.exec('DELETE FROM versions');
    await publishStory('New');
    const versions = await kept('page', 'our-story');
    // With the day it really went live, not the day of this publish.
    expect(versions.map((v) => [v.by, v.at])).toEqual([[BY, '2026-12-27T15:00:04.000Z'], ['', '2026-12-27T15:00:02.000Z']]);
    expect((await getVersion(versions[1].id))?.body).toEqual(text('Old site'));
  });

  it('does not make up a date for a page the seed files put in', async () => {
    await publishStory('Old site');
    db.sqlite.exec("DELETE FROM versions; UPDATE content_blocks SET updated_at = ''");
    await publishStory('New');
    expect((await kept('page', 'our-story')).map((v) => v.at)).toEqual(['2026-12-27T15:00:04.000Z', '']);
  });

  it('keeps the last 50 of each page, and leaves other pages alone', async () => {
    await saveArticleDraft(article());
    await publishDraft('article', 'a', BY);
    for (let i = 1; i <= 53; i++) await publishStory(`v${i}`);
    const versions = await kept('page', 'our-story');
    expect(versions).toHaveLength(50);
    expect((await getVersion(versions[49].id))?.body).toEqual(text('v4'));
    expect(await kept('article', 'a')).toHaveLength(1);
  });

  it('still publishes when the table has not been made in this database yet', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    db.sqlite.exec('DROP TABLE versions');
    await publishStory('Works');
    expect(await story('published')).toEqual(['Works']);
    expect(await listVersions('page', 'our-story')).toBeNull();
    expect(await listTrash('article')).toEqual([]);
  });
});

describe('putting a version back', () => {
  it('changes only the draft, and keeps the draft it replaces', async () => {
    await publishStory('One');
    await publishStory('Two');
    await draftPage('Half-written');
    const [, one] = await kept('page', 'our-story');
    expect(await restoreVersion(one.id, BY)).toEqual({ ok: true, item: 'our-story' });
    expect(await story('draft')).toEqual(['One']);
    expect(await story('published')).toEqual(['Two']);
    const [replaced] = await kept('page', 'our-story');
    expect(replaced.reason).toBe('draft');
    expect((await getVersion(replaced.id))?.body).toEqual(text('Half-written'));
  });

  it('gives an article back its text and day, but not its old place on the Resources page', async () => {
    await saveArticleDraft(article({ featured: true }));
    await publishDraft('article', 'a', BY);
    await saveArticleDraft(article({ body: '<p>Two</p>', date: new Date('2026-12-20'), indexOrder: 9, featured: false }));
    await publishDraft('article', 'a', BY);
    const [, first] = await kept('article', 'a');
    await restoreVersion(first.id, BY);
    expect(await getArticleStrict('a', 'draft')).toEqual(article({ indexOrder: 9, featured: false }));
  });

  it('names an article’s related ones by the address they have now, also when it comes out of the trash', async () => {
    await saveArticleDraft(article({ related: ['b', 'c', 'd'] }));
    await publishDraft('article', 'a', BY);
    await saveArticleDraft(article({ related: [] }));
    // Since then "b" moved twice, "c" became "d", and "d" is where it was.
    await saveRedirect('/resources/b', '/resources/b-2?from=b', 301);
    await saveRedirect('/resources/b-2', '/resources/b-3', 301);
    await saveRedirect('/resources/c', '/resources/d', 301);
    const [first] = await kept('article', 'a');
    await restoreVersion(first.id, BY);
    expect((await getArticleStrict('a', 'draft'))?.related).toEqual(['b-3', 'd']);
    // One that was merged into this article is not listed under it.
    await saveRedirect('/resources/b-3', '/resources/a', 301);
    await restoreVersion(first.id, BY);
    expect((await getArticleStrict('a', 'draft'))?.related).toEqual(['d']);
    await saveRedirect('/resources/b-3', '/resources/b-4', 301);
    await restoreVersion(first.id, BY);
    await deleteItem('article', 'a', BY);
    await saveRedirect('/resources/d', '/resources', 301); // gone: there is no article to name instead
    const [trashed] = await listTrash('article');
    await bringBack(trashed.id);
    expect((await getArticleStrict('a', 'draft'))?.related).toEqual(['b-4', 'd']);
  });

  it('leaves "hide from search engines" as it is now', async () => {
    await savePageDraft(campaign({ noindex: true }));
    await publishDraft('campaign', 'spring', BY);
    await savePageDraft(campaign({ title: 'Two', noindex: false }));
    await publishDraft('campaign', 'spring', BY);
    const [, first] = await kept('campaign', 'spring');
    await restoreVersion(first.id, BY);
    expect(await getPageStrict('spring', 'draft')).toEqual(campaign({ noindex: false }));
  });

  it('refuses a version that is gone', async () => {
    expect(await restoreVersion(999, BY)).toMatchObject({ ok: false });
  });
});

describe('throwing a draft away', () => {
  it('goes back to what is live, and keeps the draft', async () => {
    await savePageDraft(campaign());
    await publishDraft('campaign', 'spring', BY);
    await savePageDraft(campaign({ title: 'Changed' }));
    expect(await discardDraft('campaign', 'spring', BY)).toMatchObject({ ok: true });
    expect(await getPageStrict('spring', 'draft')).toBeNull();
    expect((await kept('campaign', 'spring'))[0]).toMatchObject({ reason: 'draft', title: 'Changed' });
  });

  it('does nothing to a page that was never published', async () => {
    await savePageDraft(campaign());
    expect(await discardDraft('campaign', 'spring', BY)).toMatchObject({ ok: false });
    expect(await getPageStrict('spring', 'draft')).toEqual(campaign());
  });
});

describe('the trash', () => {
  it('brings a deleted page back as a draft, not live', async () => {
    await savePageDraft(campaign());
    await publishDraft('campaign', 'spring', BY);
    await deleteItem('campaign', 'spring', BY);
    expect(await getPageStrict('spring', 'published')).toBeNull();
    const [item] = await listTrash('campaign');
    expect(item).toMatchObject({ item: 'spring', title: 'Spring', by: BY });
    expect(await restoreVersion(item.id, BY)).toMatchObject({ ok: false });
    expect(await bringBack(item.id)).toEqual({ ok: true, item: 'spring' });
    expect(await getPageStrict('spring', 'draft')).toEqual(campaign());
    expect(await getPageStrict('spring', 'published')).toBeNull();
    expect(await listTrash('campaign')).toEqual([]);
    expect(await kept('campaign', 'spring')).toHaveLength(1);
  });

  it('never loses what visitors were reading, even if it was published before versions were kept', async () => {
    await saveArticleDraft(article({ body: '<p>Live since October</p>' }));
    await publishDraft('article', 'a', BY);
    db.sqlite.exec('DELETE FROM versions');
    await saveArticleDraft(article({ body: '<p>Half a sentence</p>' }));
    await deleteItem('article', 'a', BY);
    const [item] = await listTrash('article');
    await bringBack(item.id);
    expect((await getArticleStrict('a', 'draft'))?.body).toBe('<p>Half a sentence</p>');
    const [was] = await kept('article', 'a');
    expect((await getVersion(was.id))?.body).toMatchObject({ body: '<p>Live since October</p>' });
  });

  it('keeps a deleted page’s old versions apart from a new page at its address, and gives them back', async () => {
    await savePageDraft(campaign({ title: 'Spring 2025' }));
    await publishDraft('campaign', 'spring', BY);
    await deleteItem('campaign', 'spring', BY);
    await savePageDraft(campaign({ title: 'Spring 2026' }));
    expect(await kept('campaign', 'spring')).toEqual([]);
    tick();
    await deleteItem('campaign', 'spring', BY);
    const old = (await listTrash('campaign')).find((v) => v.title === 'Spring 2025');
    await bringBack(old?.id ?? 0);
    expect((await kept('campaign', 'spring')).map((v) => v.title)).toEqual(['Spring 2025']);
  });

  it('does not take the Featured place back from another article', async () => {
    await saveArticleDraft(article({ featured: true }));
    await deleteItem('article', 'a', BY);
    const [item] = await listTrash('article');
    await bringBack(item.id);
    expect((await getArticleStrict('a', 'draft'))?.featured).toBe(false);
  });

  it('does not replace a newer page at the same address', async () => {
    await saveArticleDraft(article());
    await deleteItem('article', 'a', BY);
    await saveArticleDraft(article({ title: 'Newer' }));
    const [item] = await listTrash('article');
    expect(await bringBack(item.id)).toMatchObject({ ok: false });
    expect((await getArticleStrict('a', 'draft'))?.title).toBe('Newer');
  });

  it('empties itself after 30 days', async () => {
    await saveArticleDraft(article());
    await publishDraft('article', 'a', BY);
    await deleteItem('article', 'a', BY);
    vi.advanceTimersByTime(31 * 24 * 60 * 60_000);
    expect(await listTrash('article')).toEqual([]);
    await saveArticleDraft(article({ slug: 'z' }));
    await deleteItem('article', 'z', BY);
    expect(db.sqlite.prepare('SELECT item FROM versions').all()).toEqual([{ item: 'z' }]); // nothing of the first is left
  });

  it('deletes nothing it could not keep', async () => {
    await saveArticleDraft(article());
    db.sqlite.exec('DROP TABLE versions');
    await expect(deleteItem('article', 'a', BY)).rejects.toThrow('versions');
    expect(await getArticleStrict('a', 'draft')).not.toBeNull();
  });
});

describe('a page someone else has changed', () => {
  const story_ = ['page', 'our-story'] as const;
  const check = (base: unknown, mine?: string[]) => changedElsewhere(...story_, { base, mine });

  it('is noticed after a save, a publish, a discarded draft and a delete elsewhere', async () => {
    await publishStory('v1');
    await discardDraft('page', 'our-story', BY);
    const opened = await currentStamp(...story_);
    expect(await check(opened)).toBeNull();
    await draftPage('Theirs');
    expect(await check(opened)).toBe(CHANGED_ELSEWHERE);
    tick();
    await publishDraft('page', 'our-story', BY);
    await draftPage('Another idea');
    await discardDraft('page', 'our-story', BY);
    expect(await story('draft')).toEqual([]);
    expect(await check(opened)).toBe(CHANGED_ELSEWHERE);
    expect(await check(undefined)).toBeNull();
    await savePageDraft(campaign());
    const spring = await currentStamp('campaign', 'spring');
    await deleteItem('campaign', 'spring', BY);
    expect(await changedElsewhere('campaign', 'spring', { base: spring })).toBe(GONE_ELSEWHERE);
  });

  it('tells a page whose date was never written down from one that is gone', async () => {
    // A fixed page from the seed files: someone throws away the draft over it.
    await publishStory('Old site');
    db.sqlite.exec("UPDATE content_blocks SET updated_at = ''");
    const undated = await currentStamp(...story_);
    expect(undated).not.toBe('');
    expect(await changedElsewhere(...story_, { base: undated })).toBeNull();
    await draftPage('Mine');
    const base = await currentStamp(...story_);
    await discardDraft(...story_, BY);
    expect(await changedElsewhere(...story_, { base })).toBe(CHANGED_ELSEWHERE);
    // An article with no date, deleted while it was open: a save must not make it again.
    await saveArticleDraft(article());
    await publishDraft('article', 'a', BY);
    db.sqlite.exec("DELETE FROM articles WHERE state = 'draft'; UPDATE articles SET updated_at = ''");
    const opened = await currentStamp('article', 'a');
    await deleteItem('article', 'a', BY);
    expect(await changedElsewhere('article', 'a', { base: opened })).toBe(GONE_ELSEWHERE);
  });

  it('also guards putting a version back and throwing a draft away', async () => {
    await publishStory('v1');
    const base = await currentStamp(...story_);
    await draftPage('An hour of their work');
    const [v] = await kept(...story_);
    expect(await restoreVersion(v.id, BY, { base })).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
    expect(await discardDraft('page', 'our-story', BY, { base })).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
    expect(await story('draft')).toEqual(['An hour of their work']);
  });

  it('is not overwritten by a save, while an editor’s own unanswered save is let through', async () => {
    env.ADMIN_TOKEN = 'pw';
    const save = async (blocks: ReturnType<typeof text>, about: { base: string; saveId?: string; mine?: string[] }) => {
      tick();
      const request = new Request('https://x.example/api/admin/blocks', { method: 'POST', headers: { cookie: 'sh_admin=pw' }, body: JSON.stringify({ page: 'our-story', slot: 'main', blocks, ...about }) });
      const res = await saveBlocks({ request } as Parameters<typeof saveBlocks>[0]);
      return { status: res.status, ...(await res.json<{ base: string; error: string }>()) };
    };
    const id = crypto.randomUUID();
    const first = await save(text('Mine'), { base: '', saveId: id });
    expect(first.status).toBe(200);
    // Its answer was lost, so the next one still says the old base, and names it.
    const again = await save(text('Mine again'), { base: '', saveId: crypto.randomUUID(), mine: [id] });
    expect(again.status).toBe(200);
    expect(await save(text('Late'), { base: first.base })).toMatchObject({ status: 409, error: CHANGED_ELSEWHERE });
    expect(await story('draft')).toEqual(['Mine again']);
    // Every section removed: no draft row is left, and the next save still goes through.
    const empty = await save([], { base: again.base });
    expect((await save(text('Back'), { base: empty.base })).status).toBe(200);
  });
});

// Old versions, the trash and "changed since you opened it", on a real SQLite
// database with the site's own tables.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { POST as saveBlocks } from '../pages/api/admin/blocks';
import { getArticleStrict, publishArticle, saveArticleDraft, type Article } from './articles';
import { getBlocksStrict, kindAndBody, publish, replaceBlocks } from './content';
import { bringBack, changedSince, deleteItem, discardDraft, draftStamp, restoreVersion } from './history';
import { getPageStrict, publishPage, savePageDraft, type Page } from './landing-pages';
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
const publishStory = async (t: string) => { await draftPage(t); tick(); expect(await publish('our-story', 'main', 'Our Story', BY)).toBe(true); };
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
    expect(versions.map((v) => v.by)).toEqual([BY, '']);
    expect((await getVersion(versions[1].id))?.body).toEqual(text('Old site'));
  });

  it('keeps the last 50 of each page, and leaves other pages alone', async () => {
    await saveArticleDraft(article());
    await publishArticle('a', BY);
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
    await publishArticle('a', BY);
    await saveArticleDraft(article({ body: '<p>Two</p>', date: new Date('2026-12-20'), indexOrder: 9, featured: false }));
    await publishArticle('a', BY);
    const [, first] = await kept('article', 'a');
    await restoreVersion(first.id, BY);
    expect(await getArticleStrict('a', 'draft')).toEqual(article({ indexOrder: 9, featured: false }));
  });

  it('refuses a version that is gone', async () => {
    expect(await restoreVersion(999, BY)).toMatchObject({ ok: false });
  });
});

describe('throwing a draft away', () => {
  it('goes back to what is live, and keeps the draft', async () => {
    await savePageDraft(campaign());
    await publishPage('spring', BY);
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
    await publishPage('spring', BY);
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
    await deleteItem('article', 'a', BY);
    vi.advanceTimersByTime(31 * 24 * 60 * 60_000);
    expect(await listTrash('article')).toEqual([]);
    await saveArticleDraft(article({ slug: 'z' }));
    await deleteItem('article', 'z', BY);
    expect(db.sqlite.prepare("SELECT item FROM versions WHERE reason = 'deleted'").all()).toEqual([{ item: 'z' }]);
  });

  it('deletes nothing it could not keep', async () => {
    await saveArticleDraft(article());
    db.sqlite.exec('DROP TABLE versions');
    await expect(deleteItem('article', 'a', BY)).rejects.toThrow('versions');
    expect(await getArticleStrict('a', 'draft')).not.toBeNull();
  });
});

describe('a page someone else has changed', () => {
  it('is noticed from when the draft was last saved', async () => {
    const mine = await draftPage('One');
    expect(await draftStamp('page', 'our-story')).toBe(mine);
    expect(await changedSince('page', 'our-story', mine)).toBe(false);
    await draftPage('Theirs');
    expect(await changedSince('page', 'our-story', mine)).toBe(true);
    expect(await changedSince('page', 'our-story', '')).toBe(true);
    expect(await changedSince('page', 'our-story', undefined)).toBe(false);
    expect(await changedSince('page', 'contact-us', '')).toBe(false);
  });

  it('is not overwritten by a save, and a save says what to send next time', async () => {
    env.ADMIN_TOKEN = 'pw';
    const save = async (t: string, base: string) => {
      tick();
      const request = new Request('https://x.example/api/admin/blocks', { method: 'POST', headers: { cookie: 'sh_admin=pw' }, body: JSON.stringify({ page: 'our-story', slot: 'main', blocks: text(t), base }) });
      const res = await saveBlocks({ request } as Parameters<typeof saveBlocks>[0]);
      return { status: res.status, body: await res.json<{ base: string; error: string }>() };
    };
    const first = await save('Mine', '');
    expect(first.status).toBe(200);
    expect((await save('Mine again', first.body.base)).status).toBe(200);
    const late = await save('Late', first.body.base);
    expect(late.status).toBe(409);
    expect(late.body.error).toContain('changed this since you opened it');
    expect(await story('draft')).toEqual(['Mine again']);
  });
});

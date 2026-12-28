// "Publish later", on a real SQLite database with the site's own tables.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env, settled } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { POST as publishArticle } from '../pages/api/admin/articles/publish';
import { POST } from '../pages/api/admin/later';
import { POST as publishPage } from '../pages/api/admin/pages/publish';
import { POST as publishMain } from '../pages/api/admin/publish';
import { getArticleStrict, saveArticleDraft, type Article } from './articles';
import { getBlocksStrict, kindAndBody, replaceBlocks } from './content';
import { bringBack, CHANGED_ELSEWHERE, currentStamp, deleteItem, discardDraft, restoreVersion } from './history';
import { getPageStrict, savePageDraft, type Page } from './landing-pages';
import { cancelLater, changeTime, lookForDue, publishDue, publishLater, useNewer, waitingFor, waitingLabels } from './later';
import { changeAddress, takeOffline } from './page-actions';
import { usesOf } from './pictures';
import { publishCopy, publishDraft } from './publish';
import { deleteRedirect, saveRedirect } from './redirects';
import { getVersion, listTrash, listVersions, listWaiting, onlyIfWaiting, readWaiting } from './versions';

const BY = 'editor@example.org';
const SITE = 'https://x.example';
let db: ReturnType<typeof testDb>;
/** Tuesday January 5, 9:00 in Ontario. */
const DUE = '2027-01-05T14:00:00.000Z';

beforeEach(() => {
  db = testDb();
  Object.assign(env, { DB: db.d1, ADMIN_TOKEN: 'pw' });
  vi.useFakeTimers({ now: new Date('2026-12-28T15:00:00Z') });
});
afterEach(() => {
  for (const k of ['DB', 'ADMIN_TOKEN']) Reflect.deleteProperty(env, k);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const text = (t: string) => [{ kind: 'heading', body: JSON.stringify({ text: t }) }];
const campaign = (over: Partial<Page> = {}): Page => ({ slug: 'spring', title: 'Spring', description: '', blocks: text('One'), noindex: false, inNav: false, ...over });
const article = (over: Partial<Article> = {}): Article => ({
  slug: 'a', title: 'A', heroImage: '', thumbnail: '', excerpt: '', author: 'Someone', date: new Date('2026-12-01'),
  category: '', related: [], indexOrder: 1, featured: false, body: '<p>One</p>', ...over,
});
const story = async (state: 'draft' | 'published') => kindAndBody(await getBlocksStrict('our-story', 'main', state));
const title = async (slug = 'spring') => (await getPageStrict(slug, 'published'))?.title;
const plan = (kind: 'page' | 'campaign' | 'article' = 'campaign', item = 'spring') => publishLater(kind, item, '2027-01-05', '09:00', BY);
const at = (iso: string) => vi.setSystemTime(new Date(iso));
const theOne = async () => { const [w] = await listWaiting(); return w; };

describe('a copy that waits for its time', () => {
  it('goes live as it was when the time was picked, and later changes stay in the draft', async () => {
    await replaceBlocks('our-story', 'main', text('Ready'));
    expect(await plan('page', 'our-story')).toEqual({ ok: true, item: 'our-story' });
    await replaceBlocks('our-story', 'main', text('Half-wri'));

    at('2027-01-05T13:59:59Z');
    expect(await publishDue(SITE)).toBe(DUE);
    expect(await story('published')).toEqual([]);

    at(DUE);
    expect(await publishDue(SITE)).toBeUndefined();
    expect(await story('published')).toEqual(text('Ready'));
    expect(await story('draft')).toEqual(text('Half-wri'));
    expect(await listWaiting()).toEqual([]);
    // Kept like any publish, under the name of who picked the time.
    expect(await listVersions('page', 'our-story')).toMatchObject([{ reason: 'published', title: 'Our Story', by: BY, at: DUE }]);
  });

  it('works for a campaign page and an article too, and changes nothing until then', async () => {
    await savePageDraft(campaign());
    await saveArticleDraft(article({ featured: true }));
    await plan();
    await plan('article', 'a');
    await saveArticleDraft(article({ slug: 'b', featured: true }));
    await publishDraft('article', 'b', BY);
    expect(await title()).toBeUndefined();
    expect(await getArticleStrict('a', 'published')).toBeNull();
    at(DUE);
    await publishDue(SITE);
    expect(await getPageStrict('spring', 'published')).toEqual(campaign());
    expect(await getArticleStrict('a', 'published')).toEqual(article({ featured: true }));
    expect((await getArticleStrict('b', 'published'))?.featured).toBe(false); // one is featured at a time
  });

  it('is never seen among the old versions or in the trash', async () => {
    await savePageDraft(campaign());
    await plan();
    expect(await listVersions('campaign', 'spring')).toEqual([]);
    expect(await listTrash('campaign')).toEqual([]);
  });

  it('can be looked at, and put back in the draft', async () => {
    await savePageDraft(campaign());
    await plan();
    await savePageDraft(campaign({ title: 'Changed' }));
    const { id } = await theOne();
    expect(await getVersion(id)).toMatchObject({ kind: 'campaign', item: 'spring', body: campaign() });
    expect(await restoreVersion(id, BY)).toEqual({ ok: true, item: 'spring' });
    expect((await getPageStrict('spring', 'draft'))?.title).toBe('Spring');
  });

  it('goes live once when many visits find it due together', async () => {
    await savePageDraft(campaign());
    await plan();
    at(DUE);
    await Promise.all([publishDue(SITE), publishDue(SITE), publishDue(SITE)]);
    expect(await listVersions('campaign', 'spring')).toHaveLength(1);
    expect(await title()).toBe('Spring');
  });

  it.each([
    ['cancelled', async (id: number) => cancelLater('campaign', 'spring', id, BY)],
    ['given another time', async (id: number) => changeTime('campaign', 'spring', id, '2027-01-06', '09:00')],
    ['moved', async () => changeAddress('campaign', 'spring', 'summer')],
    ['replaced by a newer one', async (id: number) => { await savePageDraft(campaign({ title: 'Newer' })); return useNewer('campaign', 'spring', id, BY); }],
    ['overtaken by a publish', async () => { await savePageDraft(campaign({ title: 'By hand' })); return publishDraft('campaign', 'spring', BY); }],
  ])('does not go live when it is %s after a visit has read it', async (_how, change) => {
    await savePageDraft(campaign());
    await plan();
    const waiting = await theOne();
    const copy = await readWaiting(waiting);
    expect(await change(waiting.id)).toMatchObject({ ok: true });
    const before = await title();
    await expect(publishCopy('campaign', 'spring', { title: 'Spring', body: campaign() }, BY, [onlyIfWaiting(waiting, copy?.body ?? '')])).rejects.toThrow(/NOT NULL/);
    expect(await title()).toBe(before);
    expect(await getPageStrict('spring', 'published')).toEqual(before === undefined ? null : campaign({ title: before }));
  });

  it('is taken away by publishing by hand, going offline and deleting, and stays when the draft is thrown away', async () => {
    const ready = async () => { await savePageDraft(campaign({ title: 'Next' })); await plan(); expect(await listWaiting()).toHaveLength(1); };
    await savePageDraft(campaign());
    await publishDraft('campaign', 'spring', BY);
    await ready();
    expect(await discardDraft('campaign', 'spring', BY)).toMatchObject({ ok: true });
    expect(await listWaiting()).toHaveLength(1);
    await savePageDraft(campaign({ title: 'By hand' }));
    await publishDraft('campaign', 'spring', BY);
    expect(await listWaiting()).toEqual([]);
    await ready();
    expect(await takeOffline('campaign', 'spring', BY)).toMatchObject({ ok: true });
    expect(await listWaiting()).toEqual([]);
    await ready();
    await deleteItem('campaign', 'spring', BY);
    expect(await listWaiting()).toEqual([]);
    at(DUE);
    await publishDue(SITE);
    expect(await title()).toBeUndefined();
  });

  it.each([
    ['“Don’t publish it”', async (id: number) => cancelLater('campaign', 'spring', id, BY)],
    ['“Use what’s here now”', async (id: number) => useNewer('campaign', 'spring', id, BY)],
    ['publishing by hand', async () => publishDraft('campaign', 'spring', BY)],
    ['taking it offline', async () => takeOffline('campaign', 'spring', BY)],
    ['moving it, then deleting it', async () => { await changeAddress('campaign', 'spring', 'summer'); await deleteItem('campaign', 'summer', BY); expect(await listVersions('campaign', 'summer')).toEqual([]); const [t] = await listTrash('campaign'); return bringBack(t.id); }],
  ])('keeps the text that waited as an old version after %s, when the draft is another text by then', async (_how, act) => {
    for (const [title, kept] of [['Ready', 0], ['Next', 1]] as const) {
      db.sqlite.exec('DELETE FROM versions; DELETE FROM pages; DELETE FROM redirects');
      await savePageDraft(campaign({ title: 'Live' }));
      await publishDraft('campaign', 'spring', BY);
      await savePageDraft(campaign({ title: 'Ready' }));
      await plan();
      await savePageDraft(campaign({ title }));
      expect(await act((await theOne()).id)).toMatchObject({ ok: true });
      const item = (await getPageStrict('summer', 'draft')) ? 'summer' : 'spring';
      // With who did it, also when it was taken offline.
      expect((await listVersions('campaign', item))?.filter((v) => v.reason === 'draft').map((v) => [v.title, v.by])).toEqual(Array.from({ length: kept }, () => ['Ready', BY]));
    }
  });

  it('keeps it once when the draft it came from was thrown away before', async () => {
    await savePageDraft(campaign({ title: 'Live' }));
    await publishDraft('campaign', 'spring', BY);
    await savePageDraft(campaign({ title: 'Ready' }));
    await plan();
    await discardDraft('campaign', 'spring', BY);
    await cancelLater('campaign', 'spring', (await theOne()).id, BY);
    expect((await listVersions('campaign', 'spring'))?.map((v) => v.title)).toEqual(['Ready', 'Live']);
  });

  it('keeps nothing twice when it goes live at its time', async () => {
    await savePageDraft(campaign());
    await plan();
    await savePageDraft(campaign({ title: 'Next' }));
    at(DUE);
    await publishDue(SITE);
    expect((await listVersions('campaign', 'spring'))?.map((v) => [v.reason, v.title])).toEqual([['published', 'Spring']]);
  });

  it('does not take the Featured place back from an article that was featured since', async () => {
    await saveArticleDraft(article({ featured: true }));
    await publishDraft('article', 'a', BY);
    await saveArticleDraft(article({ featured: true, body: '<p>Two</p>' }));
    await plan('article', 'a');
    await saveArticleDraft(article({ slug: 'b', featured: true }));
    await publishDraft('article', 'b', BY);
    at(DUE);
    await publishDue(SITE);
    expect(await getArticleStrict('a', 'published')).toEqual(article({ featured: false, body: '<p>Two</p>' }));
    expect((await getArticleStrict('b', 'published'))?.featured).toBe(true);
  });

  it('becomes featured at its time, in its draft as well, though another was featured since', async () => {
    await saveArticleDraft(article({ featured: true }));
    await plan('article', 'a');
    await saveArticleDraft(article({ slug: 'b', featured: true }));
    await saveArticleDraft(article({ slug: 'c', featured: true }));
    await publishDraft('article', 'b', BY);
    expect((await getArticleStrict('c', 'draft'))?.featured).toBe(false);
    at(DUE);
    await publishDue(SITE);
    expect(await getArticleStrict('a', 'published')).toEqual(article({ featured: true }));
    expect(await getArticleStrict('a', 'draft')).toEqual(article({ featured: true })); // so the next publish keeps it
    expect((await getArticleStrict('b', 'published'))?.featured).toBe(false);
  });

  it('leaves the copies of other pages alone', async () => {
    await savePageDraft(campaign());
    await savePageDraft(campaign({ slug: 'spring-2' }));
    await saveArticleDraft(article({ slug: 'spring' }));
    await plan();
    await plan('campaign', 'spring-2');
    await plan('article', 'spring');
    await publishDraft('campaign', 'spring', BY);
    expect((await listWaiting()).map((w) => `${w.kind} ${w.item}`)).toEqual(['campaign spring-2', 'article spring']);
  });

  it('follows its page to a new address, and what it links to as well', async () => {
    await savePageDraft(campaign());
    await saveArticleDraft(article());
    await saveArticleDraft(article({ slug: 'b', related: ['a', 'c'], title: 'a' }));
    await replaceBlocks('menu', 'main', [{ kind: 'menu', body: JSON.stringify({ main: [{ label: 'Spring', href: '/spring#form' }], footer: [] }) }]);
    await plan();
    await plan('article', 'b');
    await plan('page', 'menu');
    expect(await changeAddress('campaign', 'spring', 'summer')).toMatchObject({ ok: true });
    expect(await changeAddress('article', 'a', 'z')).toMatchObject({ ok: true });
    at(DUE);
    await publishDue(SITE);
    expect(await title('spring')).toBeUndefined();
    expect(await getPageStrict('summer', 'published')).toEqual(campaign({ slug: 'summer' }));
    expect(await getArticleStrict('b', 'published')).toEqual(article({ slug: 'b', related: ['z', 'c'], title: 'a' }));
    expect((await getBlocksStrict('menu', 'main', 'published'))[0].body).toContain('"/summer#form"');
  });

  it('waits on, and says why, while a redirect would hide the page', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await savePageDraft(campaign());
    await plan();
    await saveRedirect('/spring', '/our-story', 301);
    at(DUE);
    await publishDue(SITE);
    expect(await title()).toBeUndefined();
    expect((await waitingFor('campaign', 'spring', SITE))?.late).toContain('/spring, sends visitors to /our-story');
    expect((await waitingLabels(SITE))('campaign', 'spring')).toBe('Late: was due January 5 at 9:00 a.m.');
    await deleteRedirect('/spring');
    expect(await waitingFor('campaign', 'spring', SITE)).toBeNull(); // live as soon as its editor opens
    expect(await title()).toBe('Spring');
  });

  it('does not stop the others when one can’t go live, and tries that one again', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await saveArticleDraft(article());
    await savePageDraft(campaign());
    await plan('article', 'a');
    await plan();
    db.sqlite.exec("CREATE TRIGGER broken BEFORE INSERT ON articles WHEN NEW.state = 'published' BEGIN SELECT RAISE(ABORT, 'broken'); END");
    at(DUE);
    await publishDue(SITE);
    expect(await title()).toBe('Spring');
    expect(await listVersions('article', 'a')).toEqual([]); // nothing half done
    expect((await waitingFor('article', 'a', SITE))?.late).toBe('The site keeps trying.');
    db.sqlite.exec('DROP TRIGGER broken');
    await publishDue(SITE);
    expect(await getArticleStrict('a', 'published')).toEqual(article());
  });

  it('keeps a picture it shows from being deleted', async () => {
    const src = '/media/uploads/0b7f6c1e-1111-4222-8333-444455556666-1600.jpg';
    await savePageDraft(campaign({ blocks: [{ kind: 'text', body: JSON.stringify({ html: `<img src="${src}">` }) }] }));
    await plan();
    await savePageDraft(campaign());
    expect(await usesOf(src)).toEqual({ on: ['Spring (waiting to go live)'], old: 0 });
  });
});

describe('picking the time', () => {
  it('is told what is wrong with it', async () => {
    await savePageDraft(campaign());
    const pick = (day: string, time: string) => publishLater('campaign', 'spring', day, time, BY);
    expect(await pick('', '09:00')).toMatchObject({ error: 'Choose a day and a time.' });
    expect(await pick('2026-12-28', '10:00')).toMatchObject({ error: expect.stringContaining('has passed') as string }); // 10:00 there is now
    expect(await pick('2028-01-05', '09:00')).toMatchObject({ error: expect.stringContaining('less than a year') as string });
    expect(await listWaiting()).toEqual([]);
    expect(await pick('2026-12-28', '10:30')).toMatchObject({ ok: true });
  });

  it('needs something new, seen as it is now, at an address nothing hides', async () => {
    await savePageDraft(campaign());
    const seen = await currentStamp('campaign', 'spring');
    vi.advanceTimersByTime(1000);
    await publishDraft('campaign', 'spring', BY);
    expect(await plan()).toMatchObject({ ok: false, error: 'There is nothing new to publish.' });
    await savePageDraft(campaign({ title: 'Theirs' }));
    expect(await publishLater('campaign', 'spring', '2027-01-05', '09:00', BY, { base: seen })).toMatchObject({ ok: false, error: expect.stringContaining('Someone else') as string });
    await saveRedirect('/spring', '/our-story', 301);
    expect(await plan()).toMatchObject({ ok: false, error: expect.stringContaining('Remove that redirect') as string });
    expect(await listWaiting()).toEqual([]);
  });

  it('is not replaced from an editor that was opened before it was picked', async () => {
    await savePageDraft(campaign());
    await plan();
    expect(await publishLater('campaign', 'spring', '2027-02-10', '09:00', BY)).toMatchObject({ ok: false, error: expect.stringContaining('already picked') as string });
    expect((await listWaiting()).map((w) => w.due)).toEqual([DUE]);
  });

  it('can be changed without changing what goes live, and what goes live without changing the time', async () => {
    await savePageDraft(campaign());
    await plan();
    await savePageDraft(campaign({ title: 'Two' }));
    const { id } = await theOne();
    expect(await changeTime('campaign', 'spring', id, '2027-07-05', '09:00')).toMatchObject({ ok: true });
    expect(await theOne()).toMatchObject({ id, due: '2027-07-05T13:00:00.000Z' }); // summer time
    expect(await getVersion(id)).toMatchObject({ title: 'Spring' });
    expect(await useNewer('campaign', 'spring', id, BY)).toMatchObject({ ok: true });
    const newer = await theOne();
    expect(newer.due).toBe('2027-07-05T13:00:00.000Z');
    expect(await getVersion(newer.id)).toMatchObject({ title: 'Two' });
    expect(await listWaiting()).toHaveLength(1);
    // The first copy is gone: a window left open on it can do nothing to the second.
    for (const r of [await useNewer('campaign', 'spring', id, BY), await changeTime('campaign', 'spring', id, '2027-01-05', '09:00'), await cancelLater('campaign', 'spring', id, BY)]) {
      expect(r).toMatchObject({ ok: false, error: expect.stringContaining('no longer waiting') as string });
    }
    expect(await cancelLater('campaign', 'spring', newer.id, BY)).toMatchObject({ ok: true });
    expect(await listWaiting()).toEqual([]);
    expect((await getPageStrict('spring', 'draft'))?.title).toBe('Two');
  });
});

describe('looking for what is due', () => {
  it('happens on a visit, at most once a minute, and just when the next one is due', async () => {
    await savePageDraft(campaign());
    at('2027-01-05T13:59:30Z');
    await plan();
    const asked = vi.spyOn(db.d1, 'prepare');
    const visit = async () => { lookForDue(SITE); await settled(); };
    await visit();
    expect(await title()).toBeUndefined();
    asked.mockClear();
    vi.advanceTimersByTime(20_000);
    await visit();
    expect(asked).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10_000); // 9:00, half a minute after the last look
    await visit();
    expect(await title()).toBe('Spring');
    asked.mockClear();
    await visit();
    expect(asked).not.toHaveBeenCalled();
  });

  it('never gets in the way of a visit', async () => {
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.advanceTimersByTime(10 * 24 * 60 * 60_000);
    db.sqlite.exec('DROP TABLE versions');
    lookForDue(SITE);
    await settled();
    expect(said).not.toHaveBeenCalled(); // no table yet: nothing waits
    vi.advanceTimersByTime(61_000);
    vi.spyOn(db.d1, 'prepare').mockImplementation(() => { throw new Error('down'); });
    lookForDue(SITE);
    await settled();
    expect(said).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(61_000);
    delete env.DB;
    expect(() => { lookForDue(SITE); }).not.toThrow();
  });
});

describe('the endpoint', () => {
  const ask = async (body: object, signedIn = true, route = POST) => {
    const request = new Request(`${SITE}/api/admin/later`, { method: 'POST', headers: signedIn ? { cookie: 'sh_admin=pw' } : {}, body: JSON.stringify(body) });
    const res = await route({ request } as Parameters<typeof POST>[0]);
    return { status: res.status, ...(await res.json<{ ok: boolean; error?: string }>()) };
  };

  it('of a publish by hand says that something was to go live later, and when; once, and for that page only', async () => {
    const publish = async () => [await ask({ page: 'our-story', slot: 'main' }, true, publishMain), await ask({ slug: 'spring' }, true, publishPage), await ask({ slug: 'a' }, true, publishArticle)];
    await replaceBlocks('our-story', 'main', text('One'));
    await savePageDraft(campaign());
    await saveArticleDraft(article());
    await savePageDraft(campaign({ slug: 'a' }));
    await plan('campaign', 'a'); // the page "a", not the article
    expect(await publish()).toEqual(Array.from({ length: 3 }, () => ({ status: 200, ok: true })));
    await replaceBlocks('our-story', 'main', text('Two'));
    await savePageDraft(campaign({ title: 'Two' }));
    await saveArticleDraft(article({ title: 'Two' }));
    await plan('page', 'our-story');
    await plan();
    await plan('article', 'a');
    expect(await publish()).toEqual(Array.from({ length: 3 }, () => ({ status: 200, ok: true, cancelled: 'Tuesday, January 5 at 9:00 a.m.' })));
    expect((await listWaiting()).map((w) => `${w.kind} ${w.item}`)).toEqual(['campaign a']);
    expect((await publish())[1]).toEqual({ status: 200, ok: true });
  });

  it('needs a sign-in and a page there is', async () => {
    const set = { action: 'set', kind: 'page', item: 'our-story', day: '2027-01-05', time: '09:00' };
    await replaceBlocks('our-story', 'main', text('One'));
    expect(await ask(set, false)).toMatchObject({ status: 401 });
    expect(await ask({ ...set, item: 'nothing' })).toMatchObject({ status: 400 });
    expect(await ask({ ...set, kind: 'waiting' })).toMatchObject({ status: 400 });
    expect(await ask({ ...set, action: 'publish' })).toMatchObject({ status: 400 });
    expect(await ask({ ...set, base: 'old' })).toMatchObject({ status: 409, error: CHANGED_ELSEWHERE });
    expect(await listWaiting()).toEqual([]);
    expect(await ask(set)).toMatchObject({ status: 200, ok: true });
    expect(await ask({ ...set, day: '2020-01-01' })).toMatchObject({ status: 409 });
    const { id } = await theOne();
    expect(await ask({ action: 'time', kind: 'page', item: 'our-story', id, day: '2027-01-06', time: '09:30' })).toMatchObject({ ok: true });
    expect((await theOne()).due).toBe('2027-01-06T14:30:00.000Z');
    expect(await ask({ action: 'newer', kind: 'page', item: 'our-story', id, base: 'old' })).toMatchObject({ status: 409, error: CHANGED_ELSEWHERE });
    expect(await ask({ action: 'newer', kind: 'page', item: 'our-story', id })).toMatchObject({ ok: true });
    expect(await ask({ action: 'cancel', kind: 'page', item: 'our-story', id: (await theOne()).id })).toMatchObject({ ok: true });
    expect(await listWaiting()).toEqual([]);
  });
});

// Copy, "Take offline" and "Change the address", on a real SQLite database with the
// site's own tables.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import type { MenuData } from '../data/nav';
import { POST as saveArticle } from '../pages/api/admin/articles';
import { GET, POST } from '../pages/api/admin/page-actions';
import { DELETE as deletePage, POST as savePage } from '../pages/api/admin/pages';
import { POST as publishRoute } from '../pages/api/admin/pages/publish';
import { POST as addRedirect } from '../pages/api/admin/redirects';
import { getArticleStrict, listArticles, resourcesListing, saveArticleDraft, uniqueSlug, type Article } from './articles';
import { withLook } from './blocks';
import { getBlocksStrict, getSettings, kindAndBody, replaceBlocks, setSettings, thankYouPathFor } from './content';
import { FOSTER_PARENT_ROLE } from './enquiry';
import { rssFeed } from './feed';
import { bringBack, changedElsewhere, CHANGED_ELSEWHERE, currentStamp, deleteItem, discardDraft, GONE_ELSEWHERE, restoreVersion } from './history';
import { getPageStrict, getPublishedPageCached, listIndexablePublishedPages, savePageDraft, uniquePageSlug, type Page } from './landing-pages';
import { getMenus } from './menu';
import { beforeOffline, changeAddress, copyItem, takeOffline } from './page-actions';
import { publishDraft } from './publish';
import { listRedirectsStrict, lookupRedirect, saveRedirect } from './redirects';
import { seededPages } from './seed-rows';
import { getVersion, listTrash, listVersions } from './versions';

const BY = 'editor@example.org';
let db: ReturnType<typeof testDb>;

beforeEach(() => {
  db = testDb();
  Object.assign(env, { DB: db.d1, ADMIN_TOKEN: 'pw' });
  vi.useFakeTimers({ now: new Date('2026-12-28T15:00:00Z') });
});
afterEach(() => {
  for (const k of ['DB', 'ADMIN_TOKEN', 'FILEDROP_JOB_POSTINGS']) Reflect.deleteProperty(env, k);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Each write gets its own time, as in life; past the minute that redirects and pages are remembered. */
const tick = () => vi.advanceTimersByTime(61_000);
const text = (t: string) => [{ kind: 'heading', body: JSON.stringify({ text: t }) }];
const linkTo = (href: string) => [{ kind: 'text', body: JSON.stringify({ html: `<p><a href="${href}">Read</a></p>` }) }];
const campaign = (over: Partial<Page> = {}): Page => ({ slug: 'spring', title: 'Spring', description: 'About spring', blocks: text('One'), noindex: false, inNav: true, ...over });
const article = (over: Partial<Article> = {}): Article => ({
  slug: 'a', title: 'A', heroImage: '/assets/uploads/a.jpg', thumbnail: '/assets/uploads/b.jpg', excerpt: 'Short', author: 'Someone', date: new Date('2026-11-01'),
  category: 'Training', related: ['b'], indexOrder: 3, featured: true, body: '<p>One</p>', ...over,
});
const draft = async (over?: Partial<Page>) => { tick(); await savePageDraft(campaign(over)); };
const live = async (over?: Partial<Page>) => { await draft(over); await publishDraft('campaign', over?.slug ?? 'spring', BY); };
const draftArticle = async (over?: Partial<Article>) => { tick(); await saveArticleDraft(article(over)); };
const liveArticle = async (over?: Partial<Article>) => { await draftArticle(over); await publishDraft('article', over?.slug ?? 'a', BY); };
/** Only what is live, as after a publish that nobody has edited since a draft was thrown away. */
const noDraft = (table: 'pages' | 'articles') => { db.sqlite.exec(`DELETE FROM ${table} WHERE state = 'draft'`); };
const redirects = async () => Object.fromEntries((await listRedirectsStrict()).map((r) => [r.from, r.to]));
const menu = async (data: Partial<MenuData>) => { await replaceBlocks('menu', 'main', [{ kind: 'menu', body: JSON.stringify(data) }]); await publishDraft('page', 'menu', BY); };
const inMenu = async () => (await getMenus(false)).main.map((i) => i.href);
const thankYou = (path: string) => setSettings({ form_conversions: JSON.stringify({ [FOSTER_PARENT_ROLE]: { event: 'foster_lead', thankYou: path } }) });
/** Everything in the database, to see that nothing changed. */
const everything = () => ['pages', 'articles', 'content_blocks', 'redirects', 'settings', 'versions'].map((t) => db.sqlite.prepare(`SELECT * FROM ${t}`).all());

type Route = typeof POST;
const ask = async (route: Route, body: object | null, { signedIn = true, query = '' } = {}) => {
  const url = new URL(`https://x.example/api${query}`);
  const request = new Request(url, { method: body ? 'POST' : 'GET', headers: signedIn ? { cookie: 'sh_admin=pw' } : {}, ...(body && { body: JSON.stringify(body) }) });
  const res = await route({ request, url } as Parameters<Route>[0]);
  return { status: res.status, ...(await res.json<{ ok: boolean; error?: string; open?: string; blocks?: unknown }>()) };
};

describe('copying', () => {
  it('makes a hidden draft of what the editor sees, at an address of its own', async () => {
    await live();
    await draft({ title: 'Spring 2027', blocks: text('Two') });
    expect(await copyItem('campaign', 'spring')).toEqual({ ok: true, item: 'spring-2027-copy' });
    expect(await getPageStrict('spring-2027-copy', 'draft')).toEqual({ slug: 'spring-2027-copy', title: 'Spring 2027 (copy)', description: '', blocks: text('Two'), noindex: true, inNav: false });
    expect(await getPageStrict('spring-2027-copy', 'published')).toBeNull();
    expect(await copyItem('campaign', 'spring')).toEqual({ ok: true, item: 'spring-2027-copy-2' });
  });

  it('shares nothing with the original', async () => {
    await live();
    await copyItem('campaign', 'spring');
    expect(await listVersions('campaign', 'spring-copy')).toEqual([]);
    const before = [await getPageStrict('spring', 'draft'), await getPageStrict('spring', 'published')];
    await savePageDraft(campaign({ slug: 'spring-copy', blocks: text('Changed') }));
    await publishDraft('campaign', 'spring-copy', BY);
    await deleteItem('campaign', 'spring-copy', BY);
    expect([await getPageStrict('spring', 'draft'), await getPageStrict('spring', 'published')]).toEqual(before);
    expect(await listVersions('campaign', 'spring')).toHaveLength(1);
  });

  it('makes an article that is dated today and first in the list, and leaves the rest the same', async () => {
    await liveArticle();
    expect(await copyItem('article', 'a')).toEqual({ ok: true, item: 'a-copy' });
    expect(await getArticleStrict('a-copy', 'draft')).toEqual(article({ slug: 'a-copy', title: 'A (copy)', date: new Date('2026-12-28'), featured: false, indexOrder: 2 }));
    expect(await getArticleStrict('a-copy', 'published')).toBeNull();
    expect((await getArticleStrict('a', 'published'))?.featured).toBe(true);
  });

  it('makes a campaign page of every main page, and a save there keeps every section as it was', async () => {
    const read = (blocks: { kind: string; body: string }[] = []) => blocks.map((b) => [b.kind, JSON.parse(b.body) as unknown]);
    for (const [page, blocks] of Object.entries(seededPages())) {
      await replaceBlocks(page, 'main', blocks);
      const copy = await copyItem('page', page);
      if (!copy.ok) throw new Error(copy.error);
      const copied = withLook(blocks, page);
      expect(await getPageStrict(copy.item, 'draft')).toMatchObject({ blocks: copied, noindex: true, inNav: false, description: '' });
      expect(await ask(savePage, { slug: copy.item, blocks: copied, base: await currentStamp('campaign', copy.item) })).toMatchObject({ ok: true, notes: [] });
      expect(read((await getPageStrict(copy.item, 'draft'))?.blocks), page).toEqual(read(copied));
      expect(kindAndBody(await getBlocksStrict(page, 'main', 'draft'))).toEqual(blocks);
    }
  });

  it('does not copy the menu, or a page as someone else has just changed it', async () => {
    expect(await copyItem('page', 'menu')).toMatchObject({ ok: false });
    await live();
    const base = await currentStamp('campaign', 'spring');
    await draft({ title: 'Theirs' });
    expect(await copyItem('campaign', 'spring', { base })).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
  });

  it('gives a very long title an address that can be saved', async () => {
    await draft({ slug: 'long', title: `${'a'.repeat(79)} b` });
    const copy = await copyItem('campaign', 'long');
    expect(copy).toEqual({ ok: true, item: 'a'.repeat(79) });
  });
});

describe('taking a page offline', () => {
  it('leaves it as a draft that can be published again, and keeps what was live', async () => {
    await live();
    noDraft('pages');
    db.sqlite.exec('DELETE FROM versions'); // published before versions were kept
    expect(await takeOffline('campaign', 'spring', BY)).toEqual({ ok: true, item: 'spring' });
    expect(await getPageStrict('spring', 'published')).toBeNull();
    expect(await getPageStrict('spring', 'draft')).toEqual(campaign());
    const [kept] = (await listVersions('campaign', 'spring')) ?? [];
    expect((await getVersion(kept.id))?.body).toEqual(campaign());
    expect(await publishDraft('campaign', 'spring', BY)).toMatchObject({ ok: true });
    expect(await getPageStrict('spring', 'published')).toEqual(campaign());
  });

  it('leaves unpublished changes as they are', async () => {
    await liveArticle();
    await draftArticle({ body: '<p>Half a sentence</p>' });
    expect(await takeOffline('article', 'a', BY)).toMatchObject({ ok: true });
    expect(await getArticleStrict('a', 'published')).toBeNull();
    expect((await getArticleStrict('a', 'draft'))?.body).toBe('<p>Half a sentence</p>');
    const [kept] = (await listVersions('article', 'a')) ?? [];
    expect((await getVersion(kept.id))?.body).toMatchObject({ body: '<p>One</p>' });
  });

  it('takes it out of the sitemap, the Resources page, the feed, the menu and what is remembered', async () => {
    await live();
    await liveArticle();
    await menu({ main: [{ label: 'Spring', href: '/spring' }, { label: 'A', href: '/resources/a' }, { label: 'Careers', href: '/careers' }] });
    expect(await getPublishedPageCached('spring')).not.toBeNull();
    expect(await inMenu()).toEqual(['/spring', '/resources/a', '/careers']);
    await takeOffline('campaign', 'spring', BY);
    await takeOffline('article', 'a', BY);
    expect(await getPublishedPageCached('spring')).toBeNull();
    expect(await listIndexablePublishedPages()).toEqual([]);
    const listed = await listArticles();
    expect(resourcesListing(listed)).toEqual({ featured: undefined, grid: [] });
    expect(rssFeed(listed)).not.toContain('<item>');
    expect(await inMenu()).toEqual(['/careers']);
  });

  it('is refused for the thank-you page of a form, and for a page that is not live', async () => {
    await live();
    await thankYou('/spring/?from=form');
    const refused = await takeOffline('campaign', 'spring', BY);
    expect(refused).toMatchObject({ ok: false });
    expect(refused).toEqual(await beforeOffline('campaign', 'spring'));
    expect(await getPageStrict('spring', 'published')).not.toBeNull();
    await thankYou('/spring-2');
    expect(await takeOffline('campaign', 'spring', BY)).toMatchObject({ ok: true });
    expect(await takeOffline('campaign', 'spring', BY)).toMatchObject({ ok: false });
  });

  it('tells which live pages link to it, matching the whole address only', async () => {
    await live();
    await live({ slug: 'one', title: 'One', blocks: linkTo('/spring?from=one') });
    await live({ slug: 'two', title: 'Two', blocks: linkTo('https://www.safeharbours.ca/Spring/') });
    for (const [i, href] of ['/spring-2', '/springs', '/resources/spring', '/spring/more', 'https://example.org/spring'].entries()) await live({ slug: `no-${i}`, title: 'No', blocks: linkTo(href) });
    await draft({ slug: 'later', title: 'Later', blocks: linkTo('/spring') });
    await liveArticle({ title: 'An article', body: '<p>Go to <a href="/spring">it</a></p>' });
    await replaceBlocks('our-story', 'main', linkTo('/spring'));
    await publishDraft('page', 'our-story', BY);
    expect(await beforeOffline('campaign', 'spring')).toEqual({ ok: true, links: ['Our Story', 'One', 'Two', 'An article'], inMenu: false });
    await menu({ main: [{ label: 'Spring', href: '/spring' }] });
    expect(await beforeOffline('campaign', 'spring')).toMatchObject({ inMenu: true });
  });

  it('also counts what still uses an older address, which leads to it', async () => {
    await live();
    await live({ slug: 'one', title: 'One', blocks: linkTo('/spring') });
    await changeAddress('campaign', 'spring', 'summer');
    tick();
    expect(await beforeOffline('campaign', 'summer')).toMatchObject({ links: ['One'] });
    await thankYou('/spring');
    expect(await takeOffline('campaign', 'summer', BY)).toMatchObject({ ok: false });
  });

  it('is told to someone else who has it open, whose next save does not go through', async () => {
    await live();
    noDraft('pages');
    const base = await currentStamp('campaign', 'spring');
    await takeOffline('campaign', 'spring', BY, { base });
    expect(await ask(savePage, { slug: 'spring', blocks: text('Late'), base })).toMatchObject({ status: 409, error: CHANGED_ELSEWHERE });
    expect(await getPageStrict('spring', 'draft')).toEqual(campaign());
    expect(await getPageStrict('spring', 'published')).toBeNull();
    // And the other way round: a change made since is not taken down unseen.
    await publishDraft('campaign', 'spring', BY);
    const seen = await currentStamp('campaign', 'spring');
    await draft({ title: 'Theirs' });
    expect(await takeOffline('campaign', 'spring', BY, { base: seen })).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
    expect(await getPageStrict('spring', 'published')).not.toBeNull();
  });

  it('changes nothing when one of its writes fails', async () => {
    await live();
    db.sqlite.exec("DELETE FROM versions; CREATE TRIGGER broken BEFORE DELETE ON pages BEGIN SELECT RAISE(ABORT, 'broken'); END");
    const before = everything();
    await expect(takeOffline('campaign', 'spring', BY)).rejects.toThrow('broken');
    expect(everything()).toEqual(before);
  });

  it('does not say of an offline page that it was never published', async () => {
    await live();
    await takeOffline('campaign', 'spring', BY);
    const answer = await discardDraft('campaign', 'spring', BY);
    expect(answer).toMatchObject({ ok: false });
    expect(JSON.stringify(answer)).not.toMatch(/never/);
    expect(await getPageStrict('spring', 'draft')).toEqual(campaign());
  });
});

describe('changing the address', () => {
  it('moves the draft, the live page and the old versions, and the old address leads to the new one at once', async () => {
    await live();
    await draft({ title: 'Changed' });
    await lookupRedirect('/spring'); // remembered: no redirect there
    expect(await getPublishedPageCached('summer')).toBeNull();
    expect(await changeAddress('campaign', 'spring', ' /Summer/ ')).toEqual({ ok: true, item: 'summer' });
    expect(await getPageStrict('summer', 'published')).toEqual(campaign({ slug: 'summer' }));
    expect(await getPageStrict('summer', 'draft')).toEqual(campaign({ slug: 'summer', title: 'Changed' }));
    expect(await getPageStrict('spring', 'draft')).toBeNull();
    expect(await getPageStrict('spring', 'published')).toBeNull();
    expect(await lookupRedirect('/spring')).toEqual({ to: '/summer', status: 301 });
    expect(await getPublishedPageCached('summer')).not.toBeNull();
    // A version from before the move goes back into the page where it is now.
    const [version] = (await listVersions('campaign', 'summer')) ?? [];
    expect(await restoreVersion(version.id, BY)).toEqual({ ok: true, item: 'summer' });
    expect(await getPageStrict('summer', 'draft')).toEqual(campaign({ slug: 'summer' }));
    expect(await getPageStrict('spring', 'draft')).toBeNull();
  });

  it('leaves what is in the trash where it was', async () => {
    await live({ title: 'Spring 2025' });
    await deleteItem('campaign', 'spring', BY);
    await live({ title: 'Spring 2026' });
    await changeAddress('campaign', 'spring', 'summer');
    expect((await listVersions('campaign', 'summer'))?.map((v) => v.title)).toEqual(['Spring 2026']);
    const [trashed] = await listTrash('campaign');
    expect(trashed).toMatchObject({ item: 'spring', title: 'Spring 2025' });
    // Its address now leads to the moved page.
    expect(await bringBack(trashed.id)).toMatchObject({ ok: false, error: expect.stringContaining('/summer') as string });
    db.sqlite.exec('DELETE FROM redirects');
    expect(await bringBack(trashed.id)).toEqual({ ok: true, item: 'spring' });
    expect((await listVersions('campaign', 'spring'))?.map((v) => v.title)).toEqual(['Spring 2025']);
  });

  it('adds no redirect for a page visitors never saw, but does for one that is offline', async () => {
    await draft();
    await changeAddress('campaign', 'spring', 'summer');
    expect(await redirects()).toEqual({});
    await publishDraft('campaign', 'summer', BY);
    await takeOffline('campaign', 'summer', BY);
    await changeAddress('campaign', 'summer', 'autumn');
    expect(await redirects()).toEqual({ '/summer': '/autumn' });
  });

  it('leaves the redirect an editor put on the old address while the page was offline', async () => {
    await live({ slug: 'winter' });
    await changeAddress('campaign', 'winter', 'spring');
    await takeOffline('campaign', 'spring', BY);
    await saveRedirect('/spring', '/contact-us', 301);
    await menu({ main: [{ label: 'Spring', href: '/spring' }] });
    await thankYou('/spring');
    expect(await changeAddress('campaign', 'spring', 'spring-2027')).toMatchObject({ ok: true });
    // An older address, the menu and a form went there too, by way of it, and still do.
    expect(await redirects()).toEqual({ '/winter': '/spring', '/spring': '/contact-us' });
    expect(await inMenu()).toEqual(['/spring']);
    expect(await thankYouPathFor(FOSTER_PARENT_ROLE)).toBe('/spring');
  });

  it('leaves links to a job that was at its address under /careers before', async () => {
    await saveRedirect('/careers/spring', '/careers/cook', 301);
    await live();
    await menu({ main: [{ label: 'Spring', href: '/spring' }, { label: 'Cook', href: '/careers/spring' }] });
    await live({ slug: 'cook', blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Cook' }) }] });
    expect(await changeAddress('campaign', 'spring', 'summer')).toMatchObject({ ok: true });
    expect(await inMenu()).toEqual(['/summer', '/careers/spring']);
  });

  it('goes there and back, with no loop and no chain', async () => {
    await live();
    await changeAddress('campaign', 'spring', 'summer');
    await changeAddress('campaign', 'summer', 'spring');
    expect(await redirects()).toEqual({ '/summer': '/spring' });
    await changeAddress('campaign', 'spring', 'autumn');
    await changeAddress('campaign', 'autumn', 'winter');
    expect(await redirects()).toEqual({ '/spring': '/winter', '/summer': '/winter', '/autumn': '/winter' });
    await changeAddress('campaign', 'winter', 'summer');
    expect(await redirects()).toEqual({ '/spring': '/summer', '/autumn': '/summer', '/winter': '/summer' });
    expect(await getPageStrict('summer', 'published')).toEqual(campaign({ slug: 'summer' }));
  });

  it('points older redirects at the new address, with their query, their part and their kind', async () => {
    await live();
    await saveRedirect('/ad', '/spring?utm_source=ad#form', 302);
    await saveRedirect('/other', '/spring-2', 301);
    await changeAddress('campaign', 'spring', 'summer');
    expect(await listRedirectsStrict()).toEqual([
      { from: '/ad', to: '/summer?utm_source=ad#form', status: 302 },
      { from: '/other', to: '/spring-2', status: 301 },
      { from: '/spring', to: '/summer', status: 301 },
    ]);
  });

  it('takes the menu, live and draft, and the forms’ thank-you pages along', async () => {
    await live();
    await menu({ main: [{ label: 'Spring', href: '/spring' }, { label: 'Other', href: '/careers' }] });
    await thankYou('/spring?sent=1');
    await changeAddress('campaign', 'spring', 'summer');
    expect(await inMenu()).toEqual(['/summer', '/careers']);
    expect((await getMenus(true)).main.map((i) => i.href)).toEqual(['/summer', '/careers']);
    expect(await thankYouPathFor(FOSTER_PARENT_ROLE)).toBe('/summer?sent=1');
    expect(JSON.parse((await getSettings()).form_conversions)).toEqual({ [FOSTER_PARENT_ROLE]: { event: 'foster_lead', thankYou: '/summer?sent=1' } });
  });

  it('takes other articles’ “related” lists along, live and draft', async () => {
    await liveArticle();
    await liveArticle({ slug: 'b', related: ['a', 'a-2', 'c'] });
    await draftArticle({ slug: 'b', related: ['c', 'a'] });
    await liveArticle({ slug: 'c', related: ['a-2'] });
    const c = await currentStamp('article', 'c');
    expect(await changeAddress('article', 'a', 'new-a')).toEqual({ ok: true, item: 'new-a' });
    expect((await getArticleStrict('b', 'published'))?.related).toEqual(['new-a', 'a-2', 'c']);
    expect((await getArticleStrict('b', 'draft'))?.related).toEqual(['c', 'new-a']);
    expect((await getArticleStrict('c', 'published'))?.related).toEqual(['a-2']);
    expect(await currentStamp('article', 'c')).toBe(c);
    expect(await redirects()).toEqual({ '/resources/a': '/resources/new-a' });
  });

  it('is refused for an address that is taken, reserved, malformed or redirected elsewhere', async () => {
    await live();
    await draft({ slug: 'taken' });
    await saveRedirect('/gone', '/our-story', 301);
    const before = everything();
    for (const to of ['taken', 'gone', 'spring', 'our-story', 'careers', 'admin', 'blog', '', 'two words', 'a/b', 'é', 'a--b', 'x'.repeat(121)]) {
      expect(await changeAddress('campaign', 'spring', to), to).toMatchObject({ ok: false });
    }
    expect(await changeAddress('campaign', 'spring', 'gone')).toMatchObject({ error: expect.stringContaining('/our-story') as string });
    expect(everything()).toEqual(before);
    await liveArticle();
    await draftArticle({ slug: 'b' });
    await saveRedirect('/resources/gone', '/resources', 301);
    for (const to of ['b', 'gone', 'a', 'two words', 'x/y', '']) expect(await changeAddress('article', 'a', to), to).toMatchObject({ ok: false });
    // An article may have a name that a page at the top of the site may not.
    expect(await changeAddress('article', 'a', 'careers')).toMatchObject({ ok: true });
  });

  it('redirects a job page’s address under /careers too, unless those are FileDrop’s', async () => {
    const job = [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Worker', city: 'Hamilton' }) }];
    await live({ blocks: job });
    await saveRedirect('/hiring', '/careers/spring', 301);
    await changeAddress('campaign', 'spring', 'summer');
    expect(await redirects()).toEqual({ '/hiring': '/careers/summer', '/spring': '/summer', '/careers/spring': '/careers/summer' });
    await changeAddress('campaign', 'summer', 'spring');
    expect(await redirects()).toEqual({ '/hiring': '/careers/spring', '/summer': '/spring', '/careers/summer': '/careers/spring' });
    db.sqlite.exec('DELETE FROM redirects');
    env.FILEDROP_JOB_POSTINGS = 'on';
    await changeAddress('campaign', 'spring', 'autumn');
    expect(await redirects()).toEqual({ '/spring': '/autumn' });
  });

  it('is told to everyone who has it, or something it changed, open, and a late save brings nothing back', async () => {
    await liveArticle();
    noDraft('articles');
    await liveArticle({ slug: 'b', related: ['a'] });
    await menu({ main: [{ label: 'A', href: '/resources/a' }] });
    const [a, b, m] = [await currentStamp('article', 'a'), await currentStamp('article', 'b'), await currentStamp('page', 'menu')];
    await changeAddress('article', 'a', 'new-a', { base: a });
    const late = await ask(saveArticle, { action: 'save', slug: 'a', title: 'Late', body: '<p>Late</p>', base: a });
    expect(late).toMatchObject({ status: 409, error: GONE_ELSEWHERE });
    expect(await getArticleStrict('a', 'draft')).toBeNull();
    expect(await changedElsewhere('article', 'b', { base: b })).toBe(CHANGED_ELSEWHERE);
    expect(await changedElsewhere('page', 'menu', { base: m })).toBe(CHANGED_ELSEWHERE);
    // Moved back: the address is the same again, and it is still told.
    await changeAddress('article', 'new-a', 'a');
    expect(await changedElsewhere('article', 'a', { base: a })).toBe(CHANGED_ELSEWHERE);
    // And a change someone else made since is not moved unseen.
    const seen = await currentStamp('article', 'a');
    await draftArticle({ title: 'Theirs' });
    expect(await changeAddress('article', 'a', 'new-a', { base: seen })).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
  });

  it('keeps the day a page went live, for the first copy kept of it', async () => {
    await live();
    const at = await currentStamp('campaign', 'spring');
    noDraft('pages');
    db.sqlite.exec('DELETE FROM versions');
    const wentLive = await currentStamp('campaign', 'spring');
    await changeAddress('campaign', 'spring', 'summer');
    await live({ slug: 'summer', title: 'New' });
    expect(wentLive >= at).toBe(true);
    expect((await listVersions('campaign', 'summer'))?.at(-1)?.at).toBe(wentLive);
  });

  it('changes nothing when one of its writes fails', async () => {
    await liveArticle();
    await liveArticle({ slug: 'b', related: ['a'] });
    await menu({ main: [{ label: 'A', href: '/resources/a' }] });
    await thankYou('/resources/a');
    await saveRedirect('/ad', '/resources/a', 301);
    db.sqlite.exec("CREATE TRIGGER broken BEFORE UPDATE OF related ON articles BEGIN SELECT RAISE(ABORT, 'broken'); END"); // the last write
    const before = everything();
    await expect(changeAddress('article', 'a', 'new-a')).rejects.toThrow('broken');
    expect(everything()).toEqual(before);
  });
});

describe('two people on one page in the same moment', () => {
  /** Someone else's change, made after everything was looked at and just before it is written. */
  const meanwhile = (theirs: () => Promise<unknown>) => {
    const write = db.d1.batch;
    let after: unknown;
    vi.spyOn(db.d1, 'batch').mockImplementationOnce(async (writes) => { await theirs(); after = everything(); return write(writes); });
    return () => { expect(after).toBeDefined(); expect(everything()).toEqual(after); };
  };
  const theirDraft = () => draft({ title: 'Theirs' });

  it.each<[string, () => Promise<unknown>, () => Promise<unknown>]>([
    ['putting an old version back', async () => restoreVersion((await listVersions('campaign', 'spring'))?.at(-1)?.id ?? 0, BY), theirDraft],
    ['throwing the draft away', () => discardDraft('campaign', 'spring', BY), theirDraft],
    ['deleting', () => deleteItem('campaign', 'spring', BY), theirDraft],
    ['taking offline', () => takeOffline('campaign', 'spring', BY), theirDraft],
    ['taking offline a page that is published', () => takeOffline('campaign', 'spring', BY), () => publishDraft('campaign', 'spring', BY)],
    ['changing the address', () => changeAddress('campaign', 'spring', 'summer'), theirDraft],
    ['changing the address of a page that moves', () => changeAddress('campaign', 'spring', 'summer'), () => changeAddress('campaign', 'spring', 'autumn')],
    ['changing the address of a page that is deleted', () => changeAddress('campaign', 'spring', 'summer'), () => deleteItem('campaign', 'spring', BY)],
    ['deleting a page that moves', () => deleteItem('campaign', 'spring', BY), () => changeAddress('campaign', 'spring', 'autumn')],
    ['changing the address to one that is taken', () => changeAddress('campaign', 'spring', 'summer'), () => live({ slug: 'summer', title: 'Another page' })],
  ])('%s changes nothing, and says so', async (_what, mine, theirs) => {
    await live();
    await draft({ title: 'Changed' });
    await menu({ main: [{ label: 'Spring', href: '/spring' }] });
    const nothingElse = meanwhile(theirs);
    expect(await mine()).toEqual({ ok: false, error: expect.stringMatching(/^Someone (else|changed)/) as string });
    nothingElse();
  });

  it('does not mix a page with one that was just begun at its new address', async () => {
    await live();
    noDraft('pages'); // so nothing in the table itself stands in the way
    const nothingElse = meanwhile(() => draft({ slug: 'summer', title: 'Another page' }));
    expect(await changeAddress('campaign', 'spring', 'summer')).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
    nothingElse();
  });

  it('counts a main page’s sections and an article as well', async () => {
    await replaceBlocks('our-story', 'main', [...text('One'), ...text('Two')]);
    await publishDraft('page', 'our-story', BY);
    tick();
    const story = meanwhile(() => replaceBlocks('our-story', 'main', text('Theirs')));
    expect(await discardDraft('page', 'our-story', BY)).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
    story();
    await liveArticle();
    const kept = meanwhile(() => draftArticle({ title: 'Theirs' }));
    expect(await takeOffline('article', 'a', BY)).toEqual({ ok: false, error: CHANGED_ELSEWHERE });
    kept();
  });

  it('is told to who deletes it, and asking again deletes it', async () => {
    await live();
    await liveArticle();
    for (const [route, body, theirs] of [[deletePage, { slug: 'spring' }, theirDraft], [saveArticle, { action: 'delete', slug: 'a' }, () => draftArticle({ title: 'Theirs' })]] as const) {
      const nothingElse = meanwhile(theirs);
      expect(await ask(route, body)).toMatchObject({ status: 409, ok: false, error: expect.stringContaining('wasn’t deleted') as string });
      nothingElse();
      expect(await ask(route, body)).toEqual({ status: 200, ok: true });
    }
    expect([await getPageStrict('spring', 'published'), await getArticleStrict('a', 'published')]).toEqual([null, null]);
  });
});

describe('a redirect and a page at one address', () => {
  it('is avoided when a page or article is made', async () => {
    await saveRedirect('/spring', '/our-story', 301);
    await saveRedirect('/resources/tips', '/resources', 301);
    expect(await uniquePageSlug('spring')).toBe('spring-2');
    expect(await uniquePageSlug('tips')).toBe('tips');
    expect(await uniqueSlug('tips')).toBe('tips-2');
    expect(await uniqueSlug('spring')).toBe('spring');
  });

  it('is refused when the redirect is added, while the page is live', async () => {
    await live();
    await liveArticle();
    await live({ slug: 'cook', title: 'Cook', blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Cook' }) }] });
    for (const from of ['/spring', '/spring/', '/resources/a', '/careers/cook', '/our-story', '/careers', '/resources', '/program-description/complaints']) {
      const answer = await ask(addRedirect, { from, to: '/contact-us' });
      expect(answer, from).toMatchObject({ status: 400 });
    }
    expect(await ask(addRedirect, { from: '/spring', to: '/contact-us' })).toMatchObject({ error: expect.stringContaining('“Spring”') as string });
    expect(await redirects()).toEqual({});
    await takeOffline('campaign', 'spring', BY);
    expect(await ask(addRedirect, { from: '/spring', to: '/contact-us' })).toMatchObject({ ok: true });
  });

  it('counts under /careers for a job page only', async () => {
    const job = [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Worker' }) }];
    await saveRedirect('/careers/spring', '/our-story', 301);
    await live();
    expect((await getPageStrict('spring', 'published'))?.title).toBe('Spring');
    await deleteItem('campaign', 'spring', BY);
    expect(await bringBack((await listTrash('campaign'))[0].id)).toMatchObject({ ok: true });
    await draft({ blocks: job });
    expect(await ask(publishRoute, { slug: 'spring' })).toMatchObject({ status: 400, error: expect.stringContaining('/careers/spring, sends visitors to /our-story') as string });
    expect(await getPageStrict('spring', 'published')).toBeNull();
    await deleteItem('campaign', 'spring', BY);
    expect(await bringBack((await listTrash('campaign'))[0].id)).toMatchObject({ ok: false });
  });

  it('is refused when the page is published again', async () => {
    await live();
    await takeOffline('campaign', 'spring', BY);
    await saveRedirect('/spring', '/contact-us', 301);
    expect(await ask(publishRoute, { slug: 'spring' })).toMatchObject({ status: 400, error: expect.stringContaining('/contact-us') as string });
    expect(await getPageStrict('spring', 'published')).toBeNull();
  });
});

describe('the endpoint', () => {
  it('needs a sign-in, and never moves or takes down a main page', async () => {
    await live();
    await replaceBlocks('our-story', 'main', text('One'));
    const before = everything();
    expect(await ask(POST, { action: 'offline', kind: 'campaign', item: 'spring' }, { signedIn: false })).toMatchObject({ status: 401 });
    expect(await ask(GET, null, { signedIn: false, query: '?kind=campaign&item=spring' })).toMatchObject({ status: 401 });
    for (const action of ['offline', 'move', 'other']) expect(await ask(POST, { action, kind: 'page', item: 'our-story', to: 'x' })).toMatchObject({ status: 400 });
    expect(everything()).toEqual(before);
  });

  it('answers with the editor to open next', async () => {
    await live();
    await liveArticle();
    await replaceBlocks('our-story', 'main', text('One'));
    expect(await ask(POST, { action: 'copy', kind: 'page', item: 'our-story' })).toEqual({ status: 200, ok: true, open: '/admin/pages/our-story-copy' });
    expect(await ask(POST, { action: 'copy', kind: 'article', item: 'a' })).toEqual({ status: 200, ok: true, open: '/admin/articles/a-copy' });
    expect(await ask(POST, { action: 'move', kind: 'campaign', item: 'spring', to: 'summer' })).toEqual({ status: 200, ok: true, open: '/admin/pages/summer' });
    expect(await ask(GET, null, { query: '?kind=article&item=a' })).toEqual({ status: 200, ok: true, links: [], inMenu: false });
    expect(await ask(POST, { action: 'offline', kind: 'article', item: 'a' })).toEqual({ status: 200, ok: true, open: '/admin/articles/a' });
  });
});

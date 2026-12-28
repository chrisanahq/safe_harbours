// The menus on a real SQLite database with the site's own tables: what they start
// from, what an editor's change does, and what follows a page that moves or goes.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { startingMenu, type MenuData, type NavItem } from '../data/nav';
import { getBlocksForEditing, hasUnpublishedChanges, replaceBlocks } from './content';
import { discardDraft, restoreVersion } from './history';
import { savePageDraft } from './landing-pages';
import { getMenus, menusFrom, moveInMenu } from './menu';
import { changeAddress, takeOffline } from './page-actions';
import { publishDraft } from './publish';
import { invalidateRedirectCache, lookupRedirect, saveRedirect } from './redirects';
import { listVersions } from './versions';

let db: ReturnType<typeof testDb>;
beforeEach(() => { db = testDb(); Object.assign(env, { DB: db.d1 }); });
afterEach(() => { for (const k of ['DB', 'FILEDROP_JOB_POSTINGS']) Reflect.deleteProperty(env, k); invalidateRedirectCache(); vi.useRealTimers(); vi.restoreAllMocks(); });

const store = (data: Partial<MenuData>) => replaceBlocks('menu', 'main', [{ kind: 'menu', body: JSON.stringify(data) }]);
const live = () => publishDraft('page', 'menu', 'someone');
/** "Our Story(Our Impact)", for each item. */
const words = (items: NavItem[]) => items.map((i) => i.label + (i.children ? `(${i.children.map((c) => c.label).join()})` : ''));
const page = (slug: string) => savePageDraft({ slug, title: slug, description: '', blocks: [], noindex: true, inNav: false });

describe('the menus', () => {
  it('start from the ones in the code, also when the database can’t be read', async () => {
    const start = await getMenus(false);
    expect(words(start.main)).toEqual(['About Fostering', 'Become a Foster Parent', 'Our Story(Our Impact)', 'Careers', 'Program Description(Complaints)', 'Resources', 'Contact Us']);
    expect(await hasUnpublishedChanges('menu', 'main')).toBe(false);
    expect(JSON.parse((await getBlocksForEditing('menu', 'main'))[0].body)).toEqual(startingMenu);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    Reflect.deleteProperty(env, 'DB');
    expect(await getMenus(false)).toEqual(start);
    // Damaged data is not a reason to have no menu.
    expect(words((await menusFrom([{ kind: 'menu', body: 'not json' }])).main)).toEqual(words(start.main));
  });

  it('show a change to visitors once it is published, and keep the one from the code to go back to', async () => {
    await store({ main: [{ label: 'Careers', href: '/careers' }], footer: [] });
    expect(words((await getMenus(false)).main)).toHaveLength(7);
    expect(words((await getMenus(true)).main)).toEqual(['Careers']);
    await live();
    expect(await getMenus(false)).toMatchObject({ main: [{ label: 'Careers' }], footer: [] });
    const versions = await listVersions('page', 'menu');
    expect(versions?.map((v) => v.by)).toEqual(['someone', '']);
    expect(await restoreVersion(versions?.at(-1)?.id ?? 0, 'someone')).toMatchObject({ ok: true });
    expect(words((await getMenus(true)).main)).toHaveLength(7);
    expect(await discardDraft('page', 'menu', 'someone')).toMatchObject({ ok: true });
    expect(words((await getMenus(true)).main)).toEqual(['Careers']);
  });

  it('put an item under the one above, never under nothing, and leave out one without words or a link, with what sits under it', async () => {
    const { main } = await menusFrom([{ kind: 'menu', body: JSON.stringify({ main: [{ label: 'A', href: '/our-story', under: true }, { label: 'B', href: '/careers', under: true }, { label: '', href: '/x' }, { label: 'C', href: '' }, { label: 'Under C', href: '/careers', under: true }, { label: 'D', href: 'https://example.org' }] }) }]);
    expect(words(main)).toEqual(['A(B)', 'D']);
    expect(main.map((i) => i.liClass.includes('has-children'))).toEqual([true, false]);
  });

  it('survive values of the wrong kind', async () => {
    const menus = await menusFrom([{ kind: 'menu', body: JSON.stringify({ main: [null, 3, { label: 'A', href: 5 }, { label: {}, href: '/x' }, { label: 'B', href: '/careers' }], footer: 'x' }) }]);
    expect(menus).toMatchObject({ main: [{ label: 'B' }], footer: [] });
  });

  it('hide what leads to an offline page, with what sits under it, and show it again once it is live', async () => {
    await page('spring');
    await saveRedirect('/flyer', '/careers', 301);
    await store({ main: [{ label: 'Story', href: '/our-story' }, { label: 'Spring', href: '/spring' }, { label: 'Under', href: '/careers', under: true }, { label: 'Flyer', href: '/flyer/' }], footer: [{ label: 'Gone', href: '/resources/no-such-article' }] });
    expect(await getMenus(true)).toMatchObject({ main: [{ label: 'Story' }, { label: 'Flyer' }], footer: [] });
    await publishDraft('campaign', 'spring', 'someone');
    expect(words((await getMenus(true)).main)).toEqual(['Story', 'Spring(Under)', 'Flyer']);
  });

  it('go by the page an older address leads to: hidden while that one is offline', async () => {
    const shown = async () => (await getMenus(true)).main.map((i) => i.href);
    await page('spring');
    await publishDraft('campaign', 'spring', 'someone');
    await changeAddress('campaign', 'spring', 'summer');
    await saveRedirect('/flyer', '/Spring?from=flyer', 302); // by way of another one
    await saveRedirect('/story', '/our-story', 301);
    await store({ main: ['/flyer', '/spring', '/summer', '/story'].map((href) => ({ label: href, href })) });
    expect(await shown()).toEqual(['/flyer', '/spring', '/summer', '/story']);
    await takeOffline('campaign', 'summer', 'someone');
    expect(await shown()).toEqual(['/story']);
    await publishDraft('campaign', 'summer', 'someone');
    expect(await shown()).toEqual(['/flyer', '/spring', '/summer', '/story']);
  });

  it('hide a page’s address under /careers with the page, but never a job of FileDrop’s', async () => {
    await page('cook');
    await store({ main: [{ label: 'Cook', href: '/careers/cook' }] });
    expect(words((await getMenus(true)).main)).toEqual([]);
    await publishDraft('campaign', 'cook', 'someone');
    expect(words((await getMenus(true)).main)).toEqual(['Cook']);
    await takeOffline('campaign', 'cook', 'someone');
    expect(words((await getMenus(true)).main)).toEqual([]);
    env.FILEDROP_JOB_POSTINGS = 'on';
    expect(words((await getMenus(true)).main)).toEqual(['Cook']);
  });

  it('show a link within 5 seconds of its redirect being made in another copy of the Worker', async () => {
    vi.useFakeTimers({ now: new Date('2027-01-01T15:00:00Z') });
    await lookupRedirect('/flyer'); // remembered: no redirect there
    db.sqlite.exec("INSERT INTO redirects (from_path, to_path) VALUES ('/flyer', '/careers')");
    await store({ main: [{ label: 'Flyer', href: '/flyer' }] });
    vi.advanceTimersByTime(5000);
    expect(words((await getMenus(true)).main)).toEqual(['Flyer']);
  });

  it('show a page that moved back a moment ago in another copy of the Worker', async () => {
    await page('spring');
    await publishDraft('campaign', 'spring', 'someone');
    await store({ main: [{ label: 'Spring', href: '/spring' }] });
    await changeAddress('campaign', 'spring', 'summer');
    await store({ main: [{ label: 'Spring', href: '/spring' }] });
    await lookupRedirect('/spring'); // remembered: it leads to /summer
    db.sqlite.exec("UPDATE pages SET slug = 'spring'; DELETE FROM redirects");
    expect(words((await getMenus(true)).main)).toEqual(['Spring']);
  });

  it('know a page of this site however its link was typed or pasted', async () => {
    const spellings = ['/spring', '/spring/', '/Spring', '/spring?utm_source=menu', '/spring#form', 'https://www.safeharbours.ca/spring', 'http://safeharbours.ca/spring?a=1'];
    await store({ main: [...spellings, 'https://example.org/spring', 'https://www.safeharbours.ca/careers', 'https://www.safeharbours.ca'].map((href) => ({ label: href, href })), footer: [] });
    // Its own pages are drawn as paths, so that the current one is marked.
    expect((await getMenus(true)).main.map((i) => i.href)).toEqual(['https://example.org/spring', '/careers', '/']);
    await page('spring');
    await publishDraft('campaign', 'spring', 'someone');
    expect((await getMenus(true)).main).toHaveLength(10);
    await db.d1.batch((await moveInMenu(new Map([['/spring', '/summer']]))) as never);
    const stored = JSON.parse((await getBlocksForEditing('menu', 'main'))[0].body) as MenuData;
    expect(stored.main.map((e) => e.href).slice(0, 8)).toEqual(['/summer', '/summer', '/summer', '/summer?utm_source=menu', '/summer#form', '/summer', '/summer?a=1', 'https://example.org/spring']);
  });

  it('draw a link as it was typed, apart from this site’s name', async () => {
    await saveRedirect('/Flyer', '/careers', 301);
    const links = ['https://www.safeharbours.ca/assets/uploads/2024/10/FamilyIcon.svg', '/Flyer', 'https://www.safeharbours.ca//example.org/x', 'https://safeharbours.ca.example.org/', 'mailto:someone@example.org'];
    const { main } = await menusFrom([{ kind: 'menu', body: JSON.stringify({ main: links.map((href) => ({ label: href, href })) }) }]);
    expect(main.map((i) => i.href)).toEqual(['/assets/uploads/2024/10/FamilyIcon.svg', ...links.slice(1)]);
  });

  it('follow a page to its new address, live and draft, and touch nothing else', async () => {
    await store({ main: [{ label: 'Spring', href: '/spring/' }, { label: 'Other', href: '/spring-2' }], footer: [{ label: 'Spring', href: '/spring' }] });
    await live();
    await store({ main: [{ label: 'New words', href: '/spring' }], footer: [] });
    const writes = await moveInMenu(new Map([['/spring', '/summer']]));
    expect(writes).toHaveLength(2);
    await db.d1.batch(writes as never);
    const hrefs = (preview: boolean) => { const rows = db.sqlite.prepare('SELECT body FROM content_blocks WHERE state = ?').all(preview ? 'draft' : 'published') as { body: string }[]; return rows.flatMap((r) => Object.values(JSON.parse(r.body) as MenuData).flat().map((e: { href: string }) => e.href)); };
    expect(hrefs(false)).toEqual(['/summer', '/spring-2', '/summer']);
    expect(hrefs(true)).toEqual(['/summer']);
    expect(await moveInMenu(new Map([['/nowhere', '/x']]))).toEqual([]);
  });
});

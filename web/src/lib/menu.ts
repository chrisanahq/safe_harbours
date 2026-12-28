// The top menu and the footer's links. They are one section of the fixed page
// "menu" (lib/pages.ts), so they are saved, published and kept in old versions
// like any other page. What they start from is in data/nav.ts.
import { normalizePath, type MenuData, type MenuEntry, type NavItem } from '../data/nav';
import { usesJobFeed } from './careers';
import { getBlocksForView } from './content';
import { requireDb } from './db';
import { onThisSite } from './redirect-target';
import { followingNow } from './redirects';
import { isValidCampaignSlug } from './reserved-slugs';
import { startingBlocks } from './starting-blocks';
import { isWaiting, RESTAMP } from './versions';

/** The two menus in a stored section. A line without words is left out; one without a link stays, for the editor to see. */
export function menuIn(blocks: { kind: string; body: string }[]): MenuData {
  const body = blocks.find((b) => b.kind === 'menu')?.body;
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const lines = (v: unknown): MenuEntry[] =>
    (Array.isArray(v) ? (v as (Partial<Record<keyof MenuEntry, unknown>> | null)[]) : [])
      .map((e) => ({ label: text(e?.label), href: text(e?.href), ...(e?.under === true && { under: true }) }))
      .filter((e) => e.label);
  const data = JSON.parse(body ?? '{}') as Record<keyof MenuData, unknown>;
  return { main: lines(data.main), footer: lines(data.footer) };
}

/** Whether a line can't be shown now: it has no link, or leads to an offline page. */
export const isHidden = ({ href }: MenuEntry, offline: ReadonlySet<string>): boolean => !href || offline.has(onThisSite(href)?.path ?? '');

// What the theme's styles go by: the Files pill, and the gap above the legal links.
const LOOKS: Record<string, Partial<NavItem>> = {
  'https://files.safeharbours.ca': { id: 'menu-item-files' },
  '/terms-conditions': { liClass: 'menu-item terms-item' },
  '/privacy-policy': { rel: 'privacy-policy' },
};

/** The items to draw. A hidden one is left out, with what sits under it. */
export function navItems(entries: MenuEntry[], offline: ReadonlySet<string>): NavItem[] {
  const items: (NavItem & { hidden: boolean })[] = [];
  for (const entry of entries) {
    const at = onThisSite(entry.href);
    const href = at?.link ?? entry.href; // without this site's name: the current page is found by its path
    const item: NavItem = { label: entry.label, href, liClass: 'menu-item', ...LOOKS[at?.path ?? normalizePath(href)] };
    const hidden = isHidden(entry, offline);
    const parent = entry.under ? items.at(-1) : undefined;
    if (!parent) items.push({ ...item, hidden });
    else if (!hidden) (parent.children ??= []).push(item);
  }
  return items.flatMap(({ hidden, ...i }) => (hidden ? [] : [i.children ? { ...i, liClass: `${i.liClass} menu-item-has-children` } : i]));
}

/**
 * Which of these addresses lead to a campaign page or article that visitors can't
 * see, an older address of it included. The fixed pages are always there, other sites
 * are not looked at, and nor are jobs that come from FileDrop.
 * None when that can't be read: a link too many is better than a menu missing one.
 */
export async function offlineAmong(hrefs: string[]): Promise<Set<string>> {
  const canBeOffline = (p: string) => isValidCampaignSlug(p) || /^\/resources\/[^/]+$/.test(p) || (!usesJobFeed() && /^\/careers\/[^/]+$/.test(p));
  const leads = new Map<string, string>();
  const follow = await followingNow();
  for (const path of new Set(hrefs.flatMap((h) => onThisSite(h)?.path ?? []))) {
    const end = follow(path);
    if (canBeOffline(end)) leads.set(path, end);
  }
  if (!leads.size) return new Set();
  try {
    const { results } = await requireDb()
      .prepare(
        `SELECT value AS path FROM json_each(?1) WHERE value IN (SELECT '/' || slug FROM pages WHERE state = 'published')
           OR value IN (SELECT '/careers/' || slug FROM pages WHERE state = 'published') OR value IN (SELECT '/resources/' || slug FROM articles WHERE state = 'published')`,
      )
      .bind(JSON.stringify([...leads].flat()))
      .all<{ path: string }>();
    const live = new Set(results.map((r) => r.path));
    // A page that is there itself counts, too: it may have moved back since the redirects were read.
    return new Set([...leads].filter(([path, end]) => !live.has(end) && !live.has(path)).map(([path]) => path));
  } catch (err) {
    console.error('menu: could not check which pages are live', err);
    return new Set();
  }
}

export interface Menus { main: NavItem[]; footer: NavItem[] }

/** The menus to draw from stored sections. Never throws: every public page has them. */
export async function menusFrom(blocks: { kind: string; body: string }[]): Promise<Menus> {
  let data: MenuData;
  try {
    data = menuIn(blocks);
  } catch {
    data = menuIn(startingBlocks('menu')); // damaged: what the site started with, not no menu at all
  }
  const offline = await offlineAmong([...data.main, ...data.footer].map((e) => e.href));
  return { main: navItems(data.main, offline), footer: navItems(data.footer, offline) };
}

/** The menus of the site: as published, or the draft for an editor's preview. */
export const getMenus = async (preview: boolean): Promise<Menus> => menusFrom(await getBlocksForView('menu', 'main', preview));

/** The writes that make the stored menus (live, draft, and waiting to go live) follow pages to their new addresses (`moves`: old to new). */
export async function moveInMenu(moves: ReadonlyMap<string, string>): Promise<D1PreparedStatement[]> {
  const d = requireDb();
  interface Row { id: number; body: string }
  const [stored, waiting] = await Promise.all([
    d.prepare("SELECT id, body FROM content_blocks WHERE page = 'menu' AND kind = 'menu'").all<Row>(),
    d.prepare(`SELECT id, body FROM versions WHERE ${isWaiting('page', 'menu')}`).all<Row>(),
  ]);
  const follow = (list?: MenuEntry[]) =>
    list?.map((e) => {
      const at = e.href ? onThisSite(e.href) : null;
      const next = at && moves.get(at.path);
      return next ? { ...e, href: next + at.rest } : e;
    });
  const moved = (body: string) => {
    const data = JSON.parse(body) as Partial<MenuData>;
    return JSON.stringify({ ...data, main: follow(data.main), footer: follow(data.footer) });
  };
  const changed = (rows: Row[], becomes: (body: string) => string, write: string) =>
    rows.flatMap(({ id, body }) => (becomes(body) === body ? [] : [d.prepare(write).bind(becomes(body), id)]));
  return [
    ...changed(stored.results, moved, `UPDATE content_blocks SET body = ?, ${RESTAMP} WHERE id = ?`),
    // A waiting copy holds the page's sections, each with its data as text.
    ...changed(waiting.results, (sections) => JSON.stringify((JSON.parse(sections) as { kind: string; body: string }[]).map((s) => ({ ...s, body: moved(s.body) }))), 'UPDATE versions SET body = ? WHERE id = ?'),
  ];
}

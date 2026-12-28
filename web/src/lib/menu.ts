// The top menu and the footer's links. They are one section of the fixed page
// "menu" (lib/pages.ts), so they are saved, published and kept in old versions
// like any other page. What they start from is in data/nav.ts.
import { normalizePath, type MenuData, type MenuEntry, type NavItem } from '../data/nav';
import { getBlocksForView } from './content';
import { requireDb } from './db';
import { isValidCampaignSlug } from './reserved-slugs';
import { startingBlocks } from './starting-blocks';
import { RESTAMP } from './versions';

/** The two menus in a stored section, leaving out what can't be drawn. */
export function menuIn(blocks: { kind: string; body: string }[]): MenuData {
  const body = blocks.find((b) => b.kind === 'menu')?.body;
  const lines = (v: unknown): MenuEntry[] =>
    (Array.isArray(v) ? (v as Partial<MenuEntry>[]) : []).flatMap((e) => (e.label && e.href ? [{ label: e.label, href: e.href, ...(e.under === true && { under: true }) }] : []));
  const data = JSON.parse(body ?? '{}') as Partial<MenuData>;
  return { main: lines(data.main), footer: lines(data.footer) };
}

// What the theme's styles go by: the Files pill, and the gap above the legal links.
const LOOKS: Record<string, Partial<NavItem>> = {
  'https://files.safeharbours.ca': { id: 'menu-item-files' },
  '/terms-conditions': { liClass: 'menu-item terms-item' },
  '/privacy-policy': { rel: 'privacy-policy' },
};

/** The items to draw. One that leads to an offline page is left out, with what sits under it. */
export function navItems(entries: MenuEntry[], offline: ReadonlySet<string>): NavItem[] {
  const items: NavItem[] = [];
  const gone = (i: NavItem) => offline.has(normalizePath(i.href));
  for (const { label, href, under } of entries) {
    const item: NavItem = { label, href, liClass: 'menu-item', ...LOOKS[normalizePath(href)] };
    const parent = under ? items.at(-1) : undefined;
    if (!parent) items.push(item);
    else if (!gone(item)) (parent.children ??= []).push(item);
  }
  return items.filter((i) => !gone(i)).map((i) => (i.children ? { ...i, liClass: `${i.liClass} menu-item-has-children` } : i));
}

/**
 * Which of these addresses lead to a campaign page or article that visitors can't
 * see. The fixed pages are always there, and other sites are not looked at.
 * None when that can't be read: a link too many is better than a menu missing one.
 */
export async function offlineAmong(hrefs: string[]): Promise<Set<string>> {
  const paths = [...new Set(hrefs.filter((h) => h.startsWith('/')).map(normalizePath))].filter((p) => isValidCampaignSlug(p) || /^\/resources\/[^/]+$/.test(p));
  if (!paths.length) return new Set();
  try {
    const { results } = await requireDb()
      .prepare(
        `SELECT value AS path FROM json_each(?1) WHERE value IN (SELECT '/' || slug FROM pages WHERE state = 'published')
           OR value IN (SELECT '/resources/' || slug FROM articles WHERE state = 'published') OR value IN (SELECT from_path FROM redirects)`,
      )
      .bind(JSON.stringify(paths))
      .all<{ path: string }>();
    const live = new Set(results.map((r) => r.path));
    return new Set(paths.filter((p) => !live.has(p)));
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

/** The writes that make the stored menus, live and draft, follow a page to its new address. */
export async function moveInMenu(from: string, to: string): Promise<D1PreparedStatement[]> {
  const d = requireDb();
  const { results } = await d.prepare("SELECT id, body FROM content_blocks WHERE page = 'menu' AND kind = 'menu'").all<{ id: number; body: string }>();
  return results.flatMap(({ id, body }) => {
    const data = JSON.parse(body) as Partial<MenuData>;
    const follow = (list?: MenuEntry[]) => list?.map((e) => (e.href && normalizePath(e.href) === from ? { ...e, href: to } : e));
    const moved = JSON.stringify({ ...data, main: follow(data.main), footer: follow(data.footer) });
    return moved === body ? [] : [d.prepare(`UPDATE content_blocks SET body = ?, ${RESTAMP} WHERE id = ?`).bind(moved, id)];
  });
}

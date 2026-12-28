// What an editor can do with old versions (lib/versions.ts), the same for the
// fixed pages, campaign pages and articles: look at one, put one back, throw a
// draft away, and delete to a 30-day trash. Everything is put back into the
// DRAFT, never straight onto the live site, and a draft that is replaced is kept.
import { usesJobFeed } from './careers';
import { articleCopy, articleStatement, getArticleStrict, type Article } from './articles';
import { getBlocksStrict, kindAndBody, replaceStatements, type State } from './content';
import { requireDb } from './db';
import { getPageStrict, invalidatePageCache, pageStatement, type Page, type PageBlock } from './landing-pages';
import { findPage } from './pages';
import { listRedirectsStrict } from './redirects';
import { dropWaiting, emptyOldTrash, fileVersions, getVersion, keepFirstStatement, keepStatements, removeStatement, storedAt, TABLE, type ItemKind } from './versions';

/** `item`: the page's key or the address of what was changed or made. */
export type Outcome = { ok: true; item: string } | { ok: false; error: string };
export const no = (error: string): Outcome => ({ ok: false, error });

/** One page or article in one state, as it is kept; null when there is none. */
export interface Snapshot {
  title: string;
  body: unknown;
}
/** A page or article whose two states are being read. */
interface Item {
  draft: Snapshot | null;
  live: Snapshot | null;
}

export const same = (a: Snapshot | null, b: Snapshot | null) => JSON.stringify(a?.body) === JSON.stringify(b?.body);

/** Both states of a page or article. Throws on a failed read. */
export async function readItem(kind: ItemKind, item: string): Promise<Item> {
  if (kind === 'page') {
    const page = findPage(item);
    if (!page) return { draft: null, live: null };
    const [draft, live] = (await Promise.all([getBlocksStrict(item, page.slot, 'draft'), getBlocksStrict(item, page.slot, 'published')])).map(kindAndBody);
    const snap = (blocks: PageBlock[]) => (blocks.length ? { title: page.name, body: blocks } : null);
    return { draft: snap(draft), live: snap(live) };
  }
  if (kind === 'campaign') {
    const [draft, live] = await Promise.all([getPageStrict(item, 'draft'), getPageStrict(item, 'published')]);
    const snap = (p: Page | null) => p && { title: p.title, body: p };
    return { draft: snap(draft), live: snap(live) };
  }
  const [draft, live] = await Promise.all([getArticleStrict(item, 'draft'), getArticleStrict(item, 'published')]);
  const snap = (a: Article | null) => a && { title: a.title, body: articleCopy(a) };
  return { draft: snap(draft), live: snap(live) };
}

/** What an editor can move or take down. The main pages stay where they are (owner, 2026-12-28). */
export type Movable = Exclude<ItemKind, 'page'>;

/**
 * Where visitors can ask for a campaign page or article. A campaign page also answers
 * under /careers (lib/job-pages.ts), but not while jobs come from FileDrop: those
 * addresses are FileDrop's then.
 */
export const addressesOf = (kind: Movable, slug: string): string[] =>
  kind === 'article' ? [`/resources/${slug}`] : usesJobFeed() ? [`/${slug}`] : [`/${slug}`, `/careers/${slug}`];

/** Why visitors could not reach a page at its address, or null: a redirect there comes first. */
export async function hiddenBy(kind: Movable, slug: string): Promise<string | null> {
  const over = (await listRedirectsStrict()).find((r) => addressesOf(kind, slug).includes(r.from));
  return over ? `Its web address, ${over.from}, sends visitors to ${over.to}. Remove that redirect under Redirects first.` : null;
}

/** An article from its kept copy. */
export const articleFrom = (body: unknown): Article => {
  const a = body as Omit<Article, 'date'> & { date: string };
  return { ...a, date: new Date(a.date) };
};

/** The writes that make a kept copy the draft, or what is live (lib/publish.ts). */
export function storeStatements(state: State, kind: ItemKind, item: string, body: unknown): D1PreparedStatement[] {
  if (kind === 'page') return replaceStatements(item, findPage(item)?.slot ?? 'main', body as PageBlock[], state);
  if (kind === 'campaign') return [pageStatement(state, { ...(body as Page), slug: item })];
  return [articleStatement(state, { ...articleFrom(body), slug: item })];
}

// ---------------------------------------------------------------------------
// Two people on one page
// ---------------------------------------------------------------------------

/**
 * What an editor is looking at: when the draft was last saved, or, with no draft,
 * when the page was last published ("undated-…" when that was never written down);
 * '' when there is nothing. An editor sends back the
 * stamp it opened with or got from its last save, so a change made elsewhere in
 * between is noticed: a save, a publish, a draft thrown away, a delete.
 */
export async function currentStamp(kind: ItemKind, item: string): Promise<string> {
  for (const state of ['draft', 'published'] as const) {
    const at = await storedAt(kind, item, state);
    if (at !== null) return at || `undated-${state}`;
  }
  return '';
}

/** A save's own mark, made up by the editor's script, so it can tell its own saves from someone else's. */
const SAVE_ID = /^[0-9a-f-]{36}$/;

/** The stamp to store a save under: its time, and the mark its editor gave it. */
export const newStamp = (saveId: unknown): string => new Date().toISOString() + (typeof saveId === 'string' && SAVE_ID.test(saveId) ? ` ${saveId}` : '');

export const CHANGED_ELSEWHERE = 'Someone else, or another tab, changed this since you opened it, so your last changes are not saved. Copy anything you want to keep, then reload to see the latest.';
export const GONE_ELSEWHERE = 'This was deleted, or its web address was changed, since you opened it, so your last changes are not saved. Copy anything you want to keep, then look for it on the list, or under “Recently deleted” there.';

/**
 * Why a change based on `base` may not be made, or null when it may: the page is
 * not as its editor last saw it. `mine` are the marks of that editor's saves whose
 * answer never came (a dropped connection, a closing tab); one of those being the
 * latest is not someone else.
 */
export async function changedElsewhere(kind: ItemKind, item: string, { base, mine }: { base?: unknown; mine?: unknown }): Promise<string | null> {
  if (typeof base !== 'string') return null; // an editor opened before this check existed
  const now = await currentStamp(kind, item);
  if (now === base) return null;
  if (now === '' && kind !== 'page') return GONE_ELSEWHERE; // a fixed page can be emptied, not deleted
  const mark = now.split(' ')[1] as string | undefined;
  return mark && Array.isArray(mine) && mine.includes(mark) ? null : CHANGED_ELSEWHERE;
}

// ---------------------------------------------------------------------------
// Old versions and the trash
// ---------------------------------------------------------------------------

/** The copy of the draft to keep before it is replaced: none when there is no draft, or it is what is live. */
const keepDraft = (kind: ItemKind, item: string, { draft, live }: Item, by: string) =>
  draft && !same(draft, live) ? keepStatements({ kind, item, reason: 'draft', ...draft, by }) : [];

/** What the editor's script knows of the page when it asks (changedElsewhere). */
export interface Seen { base?: unknown; mine?: unknown }

/** Put an old version back as the draft. */
export async function restoreVersion(id: number, by: string, seen: Seen = {}): Promise<Outcome> {
  const v = await getVersion(id);
  if (!v || v.reason === 'deleted') return no('That version is no longer kept. Close the list and open it again.');
  const changed = await changedElsewhere(v.kind, v.item, seen);
  if (changed) return no(changed);
  const now = await readItem(v.kind, v.item);
  const current = now.draft ?? now.live;
  if (!current) return no(GONE_ELSEWHERE);
  let { body } = v;
  if (v.kind === 'article') {
    // Where an article stands on the Resources page is not part of its text.
    const { indexOrder, featured } = current.body as Article;
    body = { ...(body as Article), indexOrder, featured };
  } else if (v.kind === 'campaign') {
    // Nor is whether search engines may list a page part of its content.
    const { noindex, inNav } = current.body as Page;
    body = { ...(body as Page), noindex, inNav };
  }
  await requireDb().batch([...keepDraft(v.kind, v.item, now, by), ...storeStatements('draft', v.kind, v.item, body)]);
  return { ok: true, item: v.item };
}

/** Throw the draft away, so the editor goes back to what is live. */
export async function discardDraft(kind: ItemKind, item: string, by: string, seen: Seen = {}): Promise<Outcome> {
  const changed = await changedElsewhere(kind, item, seen);
  if (changed) return no(changed);
  const now = await readItem(kind, item);
  if (!now.live) return no('This isn’t live now, so there is no live version to go back to.');
  const { from, where } = TABLE[kind];
  await requireDb().batch([...keepDraft(kind, item, now, by), requireDb().prepare(`DELETE FROM ${from} WHERE ${where} AND state = 'draft'`).bind(item)]);
  return { ok: true, item };
}

/** Take a campaign page or an article off the site and into the trash, with its old versions. What was to go live later no longer does. */
export async function deleteItem(kind: Movable, item: string, by: string): Promise<void> {
  const { draft, live } = await readItem(kind, item);
  const { from, where } = TABLE[kind];
  const d = requireDb();
  const last = draft ?? live;
  const at = new Date().toISOString();
  await d.batch([
    // What visitors were reading is kept as a version of its own, so bringing the
    // draft back never loses it (a publish keeps one, but not before that existed).
    ...(live ? [await keepFirstStatement({ kind, item, ...live })] : []),
    ...dropWaiting(kind, item, last?.body, by),
    ...(last ? [fileVersions(kind, item, at, 'trash'), ...keepStatements({ kind, item, reason: 'deleted', title: last.title, body: last.body, by, at })] : []),
    d.prepare(`DELETE FROM ${from} WHERE ${where}`).bind(item),
    ...emptyOldTrash(),
  ]);
  if (kind === 'campaign') invalidatePageCache(item);
}

/** Bring a deleted page or article back, as a draft: nothing is live until it is published. */
export async function bringBack(id: number): Promise<Outcome> {
  const v = await getVersion(id);
  if (v?.reason !== 'deleted' || v.kind === 'page') return no('That is no longer in the trash. Reload the page to see what is.');
  const now = await readItem(v.kind, v.item);
  if (now.draft ?? now.live) return no('Its web address is in use by a newer page. Delete that one first, or copy the text you need.');
  const hidden = await hiddenBy(v.kind, v.item);
  if (hidden) return no(hidden);
  // Another article may have been given the Featured place since.
  const body = v.kind === 'article' ? { ...(v.body as Article), featured: false } : v.body;
  await requireDb().batch([...storeStatements('draft', v.kind, v.item, body), fileVersions(v.kind, v.item, v.at, 'item'), removeStatement(id)]);
  return { ok: true, item: v.item };
}

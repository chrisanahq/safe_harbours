// What an editor can do with old versions (lib/versions.ts), the same for the
// fixed pages, campaign pages and articles: look at one, put one back, throw a
// draft away, and delete to a 30-day trash. Everything is put back into the
// DRAFT, never straight onto the live site, and a draft that is replaced is kept.
import { articleCopy, articleStatement, getArticleStrict, type Article } from './articles';
import { getBlocksStrict, kindAndBody, replaceStatements } from './content';
import { requireDb } from './db';
import { getPageStrict, invalidatePageCache, pageStatement, type Page, type PageBlock } from './landing-pages';
import { findPage } from './pages';
import { emptyOldTrashStatement, getVersion, keepStatements, removeStatement, type ItemKind } from './versions';

export type Outcome = { ok: true; item?: string } | { ok: false; error: string };
const no = (error: string): Outcome => ({ ok: false, error });

/** One page or article in one state, as it is kept; null when there is none. */
interface Snapshot {
  title: string;
  body: unknown;
}
/** A page or article whose two states are being read. */
interface Item {
  draft: Snapshot | null;
  live: Snapshot | null;
}

const same = (a: Snapshot | null, b: Snapshot | null) => JSON.stringify(a?.body) === JSON.stringify(b?.body);

async function readItem(kind: ItemKind, item: string): Promise<Item> {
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

/** An article from its kept copy. */
export const articleFrom = (body: unknown): Article => {
  const a = body as Omit<Article, 'date'> & { date: string };
  return { ...a, date: new Date(a.date) };
};

/** The writes that make a kept copy the draft. */
function draftStatements(kind: ItemKind, item: string, body: unknown): D1PreparedStatement[] {
  if (kind === 'page') return replaceStatements(item, findPage(item)?.slot ?? 'main', body as PageBlock[], 'draft');
  if (kind === 'campaign') return [pageStatement('draft', { ...(body as Page), slug: item })];
  return [articleStatement('draft', { ...articleFrom(body), slug: item })];
}

const TABLE = {
  page: { from: 'content_blocks', where: "page = ? AND slot = 'main'" },
  campaign: { from: 'pages', where: 'slug = ?' },
  article: { from: 'articles', where: 'slug = ?' },
} as const;

/**
 * When the draft was last saved, or '' when there is none. An editor sends back
 * the one it opened with, or got from its last save, so a save can be refused
 * when someone else has changed the page since.
 */
export async function draftStamp(kind: ItemKind, item: string): Promise<string> {
  const { from, where } = TABLE[kind];
  const r = await requireDb().prepare(`SELECT MAX(updated_at) AS at FROM ${from} WHERE ${where} AND state = 'draft'`).bind(item).first<{ at: string | null }>();
  return r?.at ?? '';
}

export const CHANGED_ELSEWHERE = 'Someone else, or another tab, changed this since you opened it, so your last changes are not saved. Copy anything you want to keep, then reload the page to see the latest.';

/** True when a save based on `base` would overwrite a change its editor has not seen. */
export async function changedSince(kind: ItemKind, item: string, base: unknown): Promise<boolean> {
  if (typeof base !== 'string') return false; // an editor opened before this check existed
  const now = await draftStamp(kind, item);
  return now !== '' && now !== base;
}

/** The copy of the draft to keep before it is replaced: none when there is no draft, or it is what is live. */
const keepDraft = (kind: ItemKind, item: string, { draft, live }: Item, by: string) =>
  draft && !same(draft, live) ? keepStatements({ kind, item, reason: 'draft', ...draft, by }) : [];

/** Put an old version back as the draft. */
export async function restoreVersion(id: number, by: string): Promise<Outcome> {
  const v = await getVersion(id);
  if (!v || v.reason === 'deleted') return no('That version is no longer kept. Close the list and open it again.');
  const now = await readItem(v.kind, v.item);
  const current = now.draft ?? now.live;
  if (!current) return no('This page was deleted. Bring it back from “Recently deleted” first.');
  let { body } = v;
  if (v.kind === 'article') {
    // Where an article stands on the Resources page is not part of its text.
    const { indexOrder, featured } = current.body as Article;
    body = { ...(body as Article), indexOrder, featured };
  }
  await requireDb().batch([...keepDraft(v.kind, v.item, now, by), ...draftStatements(v.kind, v.item, body)]);
  return { ok: true, item: v.item };
}

/** Throw the draft away, so the editor goes back to what is live. */
export async function discardDraft(kind: ItemKind, item: string, by: string): Promise<Outcome> {
  const now = await readItem(kind, item);
  if (!now.live) return no('This was never published, so there is no live version to go back to.');
  const { from, where } = TABLE[kind];
  await requireDb().batch([...keepDraft(kind, item, now, by), requireDb().prepare(`DELETE FROM ${from} WHERE ${where} AND state = 'draft'`).bind(item)]);
  return { ok: true, item };
}

/** Take a campaign page or an article off the site and into the trash. */
export async function deleteItem(kind: 'campaign' | 'article', item: string, by: string): Promise<void> {
  const { draft, live } = await readItem(kind, item);
  const { from, where } = TABLE[kind];
  const d = requireDb();
  const last = draft ?? live;
  await d.batch([
    ...(last ? keepStatements({ kind, item, reason: 'deleted', title: last.title, body: { draft: draft?.body ?? null, live: live?.body ?? null }, by }) : []),
    d.prepare(`DELETE FROM ${from} WHERE ${where}`).bind(item),
    emptyOldTrashStatement(),
  ]);
  if (kind === 'campaign') invalidatePageCache(item);
}

/** Bring a deleted page or article back, as a draft: nothing is live until it is published. */
export async function bringBack(id: number): Promise<Outcome> {
  const v = await getVersion(id);
  if (v?.reason !== 'deleted') return no('That is no longer in the trash. Reload the page to see what is.');
  const now = await readItem(v.kind, v.item);
  if (now.draft ?? now.live) return no('Its web address is in use by a newer page. Delete that one first, or copy the text you need.');
  const { draft, live } = v.body as { draft: unknown; live: unknown };
  await requireDb().batch([...draftStatements(v.kind, v.item, draft ?? live), removeStatement(id)]);
  return { ok: true, item: v.item };
}

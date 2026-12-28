// Old versions of pages, campaign pages and articles, the trash, and copies that
// wait for their time. A copy of the whole thing is kept each time it is published,
// before a draft is replaced (a restore, or "throw away my changes"), when it is
// deleted, and when it is to go live later. Table:
// db/versions-schema.sql. What restoring and deleting mean is in lib/history.ts.
import { requireDb } from './db';
import { isItemKind, type ItemKind } from './pages';

export { isItemKind, type ItemKind };
export type Reason = 'published' | 'draft' | 'deleted';

/** How many copies of one page are kept, by why they were made. */
const KEEP: Record<Exclude<Reason, 'deleted'>, number> = { published: 50, draft: 10 };
/** How long a deleted page or article can be brought back. */
export const TRASH_DAYS = 30;

export interface Copy {
  kind: ItemKind;
  item: string;
  reason: Reason;
  title: string;
  /** The whole page or article, as JSON. */
  body: unknown;
  /** The editor's sign-in email, or ''. */
  by: string;
  /** When it was made: now, when not given; '' when it isn't known. */
  at?: string;
}

export interface VersionInfo {
  id: number;
  kind: ItemKind;
  item: string;
  reason: Reason;
  title: string;
  at: string;
  by: string;
}

/** Where the live and draft rows of each kind are. */
export const TABLE = {
  page: { from: 'content_blocks', where: "page = ? AND slot = 'main'" },
  campaign: { from: 'pages', where: 'slug = ?' },
  article: { from: 'articles', where: 'slug = ?' },
} as const;

/**
 * When a page or article was last stored in one state (its `updated_at`): '' when
 * that was never written down (the pages the seed files put in), null when it isn't there.
 */
export async function storedAt(kind: ItemKind, item: string, state: 'draft' | 'published'): Promise<string | null> {
  const { from, where } = TABLE[kind];
  const r = await requireDb().prepare(`SELECT MAX(updated_at) AS at FROM ${from} WHERE ${where} AND state = ?`).bind(item, state).first<{ at: string | null }>();
  return r?.at ?? null;
}

/**
 * In an UPDATE: a new stamp for the row, so an editor who has it open is told it
 * changed (lib/history.ts). Its time stays: for a live row that is when it went live.
 */
export const RESTAMP = "updated_at = substr(updated_at, 1, 24) || ' ' || hex(randomblob(8))";

const INFO = 'id, kind, item, reason, title, made_at AS at, made_by AS "by"';
const INSERT = 'INSERT INTO versions (kind, item, reason, title, body, made_at, made_by)';
const values = (c: Copy) => [c.kind, c.item, c.reason, c.title, JSON.stringify(c.body), c.at ?? new Date().toISOString(), c.by];

/** The writes that keep a copy, and drop the oldest past the limit. Run them in one batch with the change they record. */
export function keepStatements(c: Copy): D1PreparedStatement[] {
  const d = requireDb();
  const insert = d.prepare(`${INSERT} VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(...values(c));
  return c.reason === 'deleted' ? [insert] : [insert, dropOldest(c.kind, c.item, c.reason)];
}
const dropOldest = (kind: ItemKind, item: string, reason: keyof typeof KEEP): D1PreparedStatement =>
  requireDb()
    .prepare(
      `DELETE FROM versions WHERE kind = ?1 AND item = ?2 AND reason = ?3 AND id NOT IN
         (SELECT id FROM versions WHERE kind = ?1 AND item = ?2 AND reason = ?3 ORDER BY id DESC LIMIT ?4)`,
    )
    .bind(kind, item, reason, KEEP[reason]);

/**
 * The write that keeps what is live now, if nothing was ever kept of it: without
 * it, the first publish after this feature arrived would lose the version before.
 * It carries the time it went live, where that is known, and no name.
 */
export async function keepFirstStatement(c: Omit<Copy, 'reason' | 'by' | 'at'>): Promise<D1PreparedStatement> {
  const at = ((await storedAt(c.kind, c.item, 'published')) ?? '').split(' ')[0];
  return requireDb()
    .prepare(`${INSERT} SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE NOT EXISTS (SELECT 1 FROM versions WHERE kind = ?1 AND item = ?2 AND reason = ?3)`)
    .bind(...values({ ...c, reason: 'published', by: '', at }));
}

const isMissingTable = (err: unknown) => /no such table: versions/i.test(String(err));

/**
 * Publish with its copy, all or nothing. If the versions table has not been made
 * in this database yet, it publishes without a copy rather than not at all.
 */
export async function publishKeeping(copies: D1PreparedStatement[], publish: D1PreparedStatement[]): Promise<void> {
  const d = requireDb();
  try {
    await d.batch([...copies, ...emptyOldTrash(), ...publish]);
  } catch (err) {
    if (!isMissingTable(err)) throw err;
    console.error('versions: the table is missing (db/versions-schema.sql); published without keeping a copy');
    await d.batch(publish);
  }
}

/** The copies kept of one page or article, newest first; null when the table has not been made yet. Throws on a failed read. */
export async function listVersions(kind: ItemKind, item: string): Promise<VersionInfo[] | null> {
  try {
    const { results } = await requireDb()
      .prepare(`SELECT ${INFO} FROM versions WHERE kind = ? AND item = ? AND reason != 'deleted' ORDER BY id DESC`)
      .bind(kind, item)
      .all<VersionInfo>();
    return results;
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

/** One copy with its content, or null. Throws on a failed read. */
export async function getVersion(id: number): Promise<(VersionInfo & { body: unknown }) | null> {
  const r = await requireDb().prepare(`SELECT ${INFO}, body FROM versions WHERE id = ?`).bind(id).first<Omit<VersionInfo, 'kind'> & { kind: string; body: string }>();
  if (!r) return null;
  // One that waits for its time is a kept draft like any other.
  const whose = r.kind === WAITING ? { ...ownerOf(r.item), reason: 'draft' as const } : { kind: r.kind as ItemKind };
  return { ...r, ...whose, body: JSON.parse(r.body) as unknown };
}

// ---------------------------------------------------------------------------
// Only if nothing changed meanwhile
// ---------------------------------------------------------------------------

/**
 * For the front of a batch: a write that fails, and the whole batch with it, unless this
 * condition (SQL) holds. What a change was decided on is read before the batch; this is
 * how it is still true when the batch runs.
 */
const onlyIf = (condition: string, ...values: (string | number | null)[]): D1PreparedStatement =>
  requireDb().prepare(`INSERT INTO versions (kind, item, reason, body, made_at) SELECT NULL, '', '', '', '' WHERE NOT (${condition})`).bind(...values);

/** Was a batch stopped by one of these? Then nothing in it was done. */
export const wasStopped = (err: unknown) => /NOT NULL constraint failed: versions\.kind/i.test(String(err));

// Every row of a page or article, draft and live, with its stamp. NULL when there is none.
const stamps = (kind: ItemKind) =>
  `(SELECT group_concat(state || ' ' || updated_at, '|') FROM (SELECT state, updated_at FROM ${TABLE[kind].from} WHERE ${TABLE[kind].where} ORDER BY state, updated_at))`;

/** How a page or article is stored now, for `onlyIfUnchanged`: null when it isn't there. Read this before anything else about it. */
export const stampsOf = async (kind: ItemKind, item: string): Promise<string | null> =>
  (await requireDb().prepare(`SELECT ${stamps(kind)} AS stamps`).bind(item).first<{ stamps: string | null }>())?.stamps ?? null;

/** Only if it was not saved, published, moved or deleted since `stampsOf`. */
export const onlyIfUnchanged = (kind: ItemKind, item: string, was: string | null): D1PreparedStatement => onlyIf(`${stamps(kind)} IS ?`, item, was);

// ---------------------------------------------------------------------------
// A copy that waits for its time ("Publish later", lib/later.ts)
// ---------------------------------------------------------------------------

// It is a row of a kind of its own, so nothing that reads old versions meets it. `item`
// says whose it is ("article/my-article") and `reason` when it goes live, in UTC. That way
// the table's index answers "what is waiting?" without reading a single copy.
export const WAITING = 'waiting';
const nameOf = (kind: ItemKind, item: string) => `${kind}/${item}`;
const ownerOf = (name: string) => ({ kind: name.slice(0, name.indexOf('/')) as ItemKind, item: name.slice(name.indexOf('/') + 1) });

/** SQL: the waiting copies of every page or article of a kind, or of one. For writes that must reach into them. */
export const isWaiting = (kind: ItemKind, item?: string): string => `kind = '${WAITING}' AND item ${item === undefined ? `GLOB '${kind}/*'` : `= '${nameOf(kind, item)}'`}`;

export interface Waiting {
  id: number;
  kind: ItemKind;
  item: string;
  /** When it goes live (ISO, UTC). */
  due: string;
}

/** Every copy that waits for its time, the first due first. Empty when the table has not been made yet. Throws on a failed read. */
export async function listWaiting(): Promise<Waiting[]> {
  try {
    const { results } = await requireDb().prepare(`SELECT id, item AS name, reason AS due FROM versions WHERE kind = '${WAITING}' ORDER BY reason, id`).all<{ id: number; name: string; due: string }>();
    return results.map(({ id, name, due }) => ({ id, ...ownerOf(name), due }));
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

/**
 * The writes that take away the copy of a page or article that waits, if there is one; the
 * last of them is the delete. `instead`: the text that stays, or takes its place. When the
 * copy is another text than that, it is kept as an old version, like any draft that is
 * replaced: by then it can be the only place that text is. (Unless it was kept already.)
 */
export const dropWaiting = (kind: ItemKind, item: string, instead: unknown, by: string): D1PreparedStatement[] => [
  requireDb()
    .prepare(`${INSERT} SELECT ?1, ?2, 'draft', title, body, ?3, ?4 FROM versions WHERE kind = '${WAITING}' AND item = ?5 AND body != ?6
        AND body NOT IN (SELECT body FROM versions WHERE kind = ?1 AND item = ?2 AND reason = 'draft')`)
    .bind(kind, item, new Date().toISOString(), by, nameOf(kind, item), JSON.stringify(instead ?? null)),
  dropOldest(kind, item, 'draft'),
  requireDb().prepare(`DELETE FROM versions WHERE kind = '${WAITING}' AND item = ?`).bind(nameOf(kind, item)),
];

/** The writes that keep a copy until `due`, in place of one that waited before it. */
export const waitStatements = (c: Pick<Copy, 'kind' | 'item' | 'title' | 'body' | 'by'>, due: string): D1PreparedStatement[] => [
  ...dropWaiting(c.kind, c.item, c.body, c.by),
  requireDb().prepare(`${INSERT} VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(WAITING, nameOf(c.kind, c.item), due, c.title, JSON.stringify(c.body), new Date().toISOString(), c.by),
];

/** The articles (a JSON list) that wait to become featured, and aren't now. None when the table has not been made yet. */
export async function waitingToBeFeatured(): Promise<string> {
  try {
    const r = await requireDb()
      .prepare(
        `SELECT json_group_array(substr(item, length('article/') + 1)) AS slugs FROM versions WHERE ${isWaiting('article')} AND json_extract(body, '$.featured')
           AND item NOT IN (SELECT 'article/' || slug FROM articles WHERE state = 'published' AND featured = 1)`,
      )
      .first<{ slugs: string }>();
    return r?.slugs ?? '[]';
  } catch (err) {
    if (isMissingTable(err)) return '[]';
    throw err;
  }
}

/** Give a waiting copy another time. False when it no longer waits. */
export async function changeDue({ id, kind, item }: Omit<Waiting, 'due'>, due: string): Promise<boolean> {
  const { meta } = await requireDb().prepare(`UPDATE versions SET reason = ? WHERE id = ? AND kind = '${WAITING}' AND item = ?`).bind(due, id, nameOf(kind, item)).run();
  return meta.changes > 0;
}

/** The write that makes a waiting copy follow its page or article to a new address. */
export const moveWaiting = (kind: ItemKind, from: string, to: string): D1PreparedStatement =>
  requireDb().prepare(`UPDATE versions SET item = ?, body = json_set(body, '$.slug', ?) WHERE kind = '${WAITING}' AND item = ?`).bind(nameOf(kind, to), to, nameOf(kind, from));

/** A waiting copy with its text as stored, or null when it no longer waits. */
export const readWaiting = (w: Waiting): Promise<{ title: string; body: string; by: string } | null> =>
  requireDb()
    .prepare(`SELECT title, body, made_by AS "by" FROM versions WHERE id = ? AND kind = '${WAITING}' AND item = ? AND reason = ?`)
    .bind(w.id, nameOf(w.kind, w.item), w.due)
    .first();

/** Only if this copy still waits just as it was read: so it goes live once, however many visits find it due together, and never after it was cancelled, moved, or given another time. */
export const onlyIfWaiting = (w: Waiting, body: string): D1PreparedStatement =>
  onlyIf(`EXISTS (SELECT 1 FROM versions WHERE id = ? AND kind = '${WAITING}' AND item = ? AND reason = ? AND body = ?)`, w.id, nameOf(w.kind, w.item), w.due, body);

const trashCutoff = () => new Date(Date.now() - TRASH_DAYS * 24 * 60 * 60_000).toISOString();

/** What was deleted in the last 30 days, newest first. Empty when the table has not been made yet. Throws on a failed read. */
export async function listTrash(kind: ItemKind): Promise<VersionInfo[]> {
  try {
    const { results } = await requireDb()
      .prepare(`SELECT ${INFO} FROM versions WHERE kind = ? AND reason = 'deleted' AND made_at > ? ORDER BY id DESC`)
      .bind(kind, trashCutoff())
      .all<VersionInfo>();
    return results;
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}

// While something is in the trash, its old versions are filed under its address
// and the time it was deleted, so a new page at that address starts with none of
// them, and they can be given back or emptied with it. No address holds a "#".
const inTrash = (item: string, deletedAt: string) => `${item}#${deletedAt}`;

/** The write that files an item's old versions under another name (its new address). What is in the trash stays there. */
export const moveVersions = (kind: ItemKind, from: string, into: string): D1PreparedStatement =>
  requireDb().prepare("UPDATE versions SET item = ? WHERE kind = ? AND item = ? AND reason != 'deleted'").bind(into, kind, from);

/** The write that files an item's old versions with its trash row (deleted at `deletedAt`), or takes them out again. */
export const fileVersions = (kind: ItemKind, item: string, deletedAt: string, to: 'trash' | 'item'): D1PreparedStatement =>
  to === 'trash' ? moveVersions(kind, item, inTrash(item, deletedAt)) : moveVersions(kind, inTrash(item, deletedAt), item);

/** The writes that empty the trash of what was deleted more than 30 days ago, old versions included. */
export const emptyOldTrash = (): D1PreparedStatement[] => {
  const d = requireDb();
  return [
    d.prepare("DELETE FROM versions WHERE reason = 'deleted' AND made_at <= ?").bind(trashCutoff()),
    d.prepare("DELETE FROM versions WHERE instr(item, '#') > 0 AND substr(item, instr(item, '#') + 1) <= ?").bind(trashCutoff()),
  ];
};

/** The write that takes one copy out (a trashed item that was brought back). */
export const removeStatement = (id: number): D1PreparedStatement => requireDb().prepare('DELETE FROM versions WHERE id = ?').bind(id);

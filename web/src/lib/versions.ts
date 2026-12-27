// Old versions of pages, campaign pages and articles, and the trash. A copy of
// the whole thing is kept each time it is published, before a draft is replaced
// (a restore, or "throw away my changes"), and when it is deleted. Table:
// db/versions-schema.sql. What restoring and deleting mean is in lib/history.ts.
import { requireDb } from './db';

export type ItemKind = 'page' | 'campaign' | 'article';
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
  /** When it was made; now, unless it is older than that. */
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

const INFO = 'id, kind, item, reason, title, made_at AS at, made_by AS "by"';
const INSERT = 'INSERT INTO versions (kind, item, reason, title, body, made_at, made_by)';
const values = (c: Copy) => [c.kind, c.item, c.reason, c.title, JSON.stringify(c.body), c.at ?? new Date().toISOString(), c.by];

/** The writes that keep a copy, and drop the oldest past the limit. Run them in one batch with the change they record. */
export function keepStatements(c: Copy): D1PreparedStatement[] {
  const d = requireDb();
  const insert = d.prepare(`${INSERT} VALUES (?, ?, ?, ?, ?, ?, ?)`).bind(...values(c));
  if (c.reason === 'deleted') return [insert];
  return [
    insert,
    d.prepare(
      `DELETE FROM versions WHERE kind = ?1 AND item = ?2 AND reason = ?3 AND id NOT IN
         (SELECT id FROM versions WHERE kind = ?1 AND item = ?2 AND reason = ?3 ORDER BY id DESC LIMIT ?4)`,
    ).bind(c.kind, c.item, c.reason, KEEP[c.reason]),
  ];
}

/**
 * The write that keeps what is live now, if nothing was ever kept of it: without
 * it, the first publish after this feature arrived would lose the version before.
 */
export function keepFirstStatement(c: Copy): D1PreparedStatement {
  return requireDb()
    .prepare(`${INSERT} SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7 WHERE NOT EXISTS (SELECT 1 FROM versions WHERE kind = ?1 AND item = ?2 AND reason = ?3)`)
    .bind(...values(c));
}

const isMissingTable = (err: unknown) => /no such table: versions/i.test(String(err));

/**
 * Publish with its copy, all or nothing. If the versions table has not been made
 * in this database yet, it publishes without a copy rather than not at all.
 */
export async function publishKeeping(copies: D1PreparedStatement[], publish: D1PreparedStatement[]): Promise<void> {
  const d = requireDb();
  try {
    await d.batch([...copies, ...publish]);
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
  const r = await requireDb().prepare(`SELECT ${INFO}, body FROM versions WHERE id = ?`).bind(id).first<VersionInfo & { body: string }>();
  return r ? { ...r, body: JSON.parse(r.body) as unknown } : null;
}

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

/** The write that empties the trash of what is older than 30 days. */
export const emptyOldTrashStatement = (): D1PreparedStatement =>
  requireDb().prepare("DELETE FROM versions WHERE reason = 'deleted' AND made_at <= ?").bind(trashCutoff());

/** The write that takes one copy out (a trashed item that was brought back). */
export const removeStatement = (id: number): D1PreparedStatement => requireDb().prepare('DELETE FROM versions WHERE id = ?').bind(id);

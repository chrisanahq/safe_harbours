// Reads/writes resource articles from D1 (binding: DB). Same draft/published
// model as lib/content.ts: one row per (slug, state). The public /resources
// pages read 'published'; the admin writes/reads 'draft' and Publish copies
// draft → published. The public pages' reads are wrapped so a page can never
// 500; the `…Strict` reads, the writes and the delete report a failure.
import { isoDate } from './dates';
import { db, requireDb } from './db';
import { keepFirstStatement, keepStatements, publishKeeping } from './versions';

export type State = 'draft' | 'published';

export interface Article {
  slug: string;
  title: string;
  heroImage: string;
  thumbnail: string;
  excerpt: string;
  author: string;
  date: Date;
  category: string;
  related: string[];
  indexOrder: number | null;
  featured: boolean;
  body: string;
}

/** A compact row for the admin list (one entry per article, with its status). */
export interface AdminArticle {
  slug: string;
  title: string;
  date: Date;
  category: string;
  published: boolean;
  /** Live, with a draft that differs from what is live. */
  unpublishedEdits: boolean;
}

interface Row {
  slug: string;
  title: string;
  hero_image: string;
  thumbnail: string;
  excerpt: string;
  author: string;
  date: string;
  category: string;
  related: string;
  index_order: number | null;
  featured: number;
  body: string;
}

const COLS = 'slug, title, hero_image AS hero_image, thumbnail, excerpt, author, date, category, related, index_order, featured, body';

function toArticle(r: Row): Article {
  let related: string[] = [];
  try {
    const p: unknown = JSON.parse(r.related);
    if (Array.isArray(p)) related = p.filter((x): x is string => typeof x === 'string');
  } catch {
    related = [];
  }
  return {
    slug: r.slug,
    title: r.title,
    heroImage: r.hero_image,
    thumbnail: r.thumbnail,
    excerpt: r.excerpt,
    author: r.author,
    date: new Date(r.date),
    category: r.category,
    related,
    indexOrder: r.index_order,
    featured: r.featured === 1,
    body: r.body,
  };
}

/** All articles in a state, off-index ones last, otherwise by index order. */
export async function listArticles(state: State = 'published'): Promise<Article[]> {
  const d = db();
  if (!d) return [];
  try {
    const { results } = await d
      .prepare(`SELECT ${COLS} FROM articles WHERE state = ? ORDER BY (index_order IS NULL), index_order ASC, date DESC`)
      .bind(state)
      .all<Row>();
    return results.map(toArticle);
  } catch {
    return [];
  }
}

/**
 * What the Resources page lists: the featured article (the one flagged, else the
 * newest with a list position) and the grid (every other article with a list position, in that
 * order). An article without a position, and not featured, is hidden. The feed
 * uses the same rule.
 */
export function resourcesListing(all: Article[]): { featured: Article | undefined; grid: Article[] } {
  // `.at(0)`: with no articles there is no featured one.
  const featured = all.find((a) => a.featured) ?? all.filter((a) => a.indexOrder !== null).sort((a, b) => b.date.getTime() - a.date.getTime()).at(0);
  const grid = all.filter((a) => a.indexOrder !== null && a.slug !== featured?.slug).sort((a, b) => (a.indexOrder ?? 0) - (b.indexOrder ?? 0));
  return { featured, grid };
}

/** One article in one state, or null if there is none. A failed read is reported, not hidden. */
export async function getArticleStrict(slug: string, state: State): Promise<Article | null> {
  const d = requireDb();
  const r = await d.prepare(`SELECT ${COLS} FROM articles WHERE slug = ? AND state = ?`).bind(slug, state).first<Row>();
  return r ? toArticle(r) : null;
}

/** The same read for the public site, which must never 500: null on any error. */
export async function getArticle(slug: string, state: State = 'published'): Promise<Article | null> {
  return getArticleStrict(slug, state).catch(() => null);
}

/** The article the editor opens with: the draft if there is one, else published. Throws on a failed read. */
export async function getArticleForEditing(slug: string): Promise<Article | null> {
  return (await getArticleStrict(slug, 'draft')) ?? (await getArticleStrict(slug, 'published'));
}

/** Draft if previewing and one exists, else published. */
export async function getArticleForView(slug: string, preview: boolean): Promise<Article | null> {
  if (preview) {
    const draft = await getArticle(slug, 'draft');
    if (draft) return draft;
  }
  return getArticle(slug, 'published');
}

// A draft (a) against the live copy (p), field by field, as hasUnpublishedChanges compares them.
const SAME_AS_LIVE = ['title', 'hero_image', 'thumbnail', 'excerpt', 'author', 'date', 'category', 'related', 'index_order', 'featured', 'body']
  .map((c) => `a.${c} IS p.${c}`)
  .join(' AND ');

/** The list position that puts a new article first on the Resources page: one before the lowest in use. */
export async function firstIndexOrder(): Promise<number> {
  const r = await requireDb().prepare('SELECT MIN(index_order) AS lowest FROM articles').first<{ lowest: number | null }>();
  return (r?.lowest ?? 1) - 1;
}

/** One entry per article for the admin, newest first, with status flags. Throws on a failed read. */
export async function listAdminArticlesStrict(): Promise<AdminArticle[]> {
  const d = requireDb();
  // 'published' before 'draft' so draft fields (the latest edit) win on display.
  const { results } = await d
    .prepare(
      `SELECT a.slug, a.state, a.title, a.date, a.category, p.id IS NOT NULL AND NOT (${SAME_AS_LIVE}) AS edited
       FROM articles a LEFT JOIN articles p ON p.slug = a.slug AND p.state = 'published' ORDER BY a.state DESC`,
    )
    .all<{ slug: string; state: string; title: string; date: string; category: string; edited: number }>();
  const map = new Map<string, AdminArticle>();
  for (const r of results) {
    const cur: AdminArticle = map.get(r.slug) ?? { slug: r.slug, title: '', date: new Date(0), category: '', published: false, unpublishedEdits: false };
    if (r.state === 'published') cur.published = true;
    if (r.state === 'draft') cur.unpublishedEdits = r.edited === 1;
    cur.title = r.title;
    cur.date = new Date(r.date);
    cur.category = r.category;
    map.set(r.slug, cur);
  }
  return [...map.values()].sort((a, b) => b.date.getTime() - a.date.getTime());
}

/** The write that stores an article in one state. */
export function articleStatement(state: State, a: Article, now = new Date().toISOString()): D1PreparedStatement {
  return requireDb()
    .prepare(
      `INSERT INTO articles (slug, state, title, hero_image, thumbnail, excerpt, author, date, category, related, index_order, featured, body, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug, state) DO UPDATE SET
         title = excluded.title, hero_image = excluded.hero_image, thumbnail = excluded.thumbnail,
         excerpt = excluded.excerpt, author = excluded.author, date = excluded.date, category = excluded.category,
         related = excluded.related, index_order = excluded.index_order, featured = excluded.featured,
         body = excluded.body, updated_at = excluded.updated_at`,
    )
    .bind(
      a.slug,
      state,
      a.title,
      a.heroImage,
      a.thumbnail,
      a.excerpt,
      a.author,
      isoDate(a.date),
      a.category,
      JSON.stringify(a.related),
      a.indexOrder,
      a.featured ? 1 : 0,
      a.body,
      now,
    );
}

/** Save the editing draft for an article (creates it if new), under a stamp from lib/history.ts newStamp. */
export async function saveArticleDraft(a: Article, now?: string): Promise<void> {
  await articleStatement('draft', a, now).run();
}

/** An article as it is kept: its day as text, as the table stores it. */
export const articleCopy = (a: Article) => ({ ...a, date: isoDate(a.date) });

/**
 * Promote the draft to published, keeping a copy (lib/versions.ts). Keeps a single
 * featured article live. Returns whether anything was published.
 */
export async function publishArticle(slug: string, by: string): Promise<boolean> {
  // A failed read throws; "no draft" publishes nothing and says so (returns false).
  const [draft, live] = await Promise.all([getArticleStrict(slug, 'draft'), getArticleStrict(slug, 'published')]);
  if (!draft) return false;
  const copy = { kind: 'article', item: slug, reason: 'published' } as const;
  await publishKeeping(
    [
      ...(live ? [await keepFirstStatement({ ...copy, title: live.title, body: articleCopy(live) })] : []),
      ...keepStatements({ ...copy, title: draft.title, body: articleCopy(draft), by }),
    ],
    [
      articleStatement('published', draft),
      // Clear the flag on every other article's draft as well as its live copy.
      // Left on a draft, it would take the Featured slot back the next time that
      // article is published for any reason.
      ...(draft.featured ? [requireDb().prepare('UPDATE articles SET featured = 0 WHERE slug != ? AND featured = 1').bind(slug)] : []),
    ],
  );
  return true;
}

/** True if the draft differs from the published version. */
export async function hasUnpublishedChanges(slug: string): Promise<boolean> {
  const [draft, published] = await Promise.all([getArticle(slug, 'draft'), getArticle(slug, 'published')]);
  if (!draft) return false;
  const norm = (a: Article | null) =>
    a ? JSON.stringify([a.title, a.heroImage, a.thumbnail, a.excerpt, a.author, isoDate(a.date), a.category, a.related, a.indexOrder, a.featured, a.body]) : '';
  return norm(draft) !== norm(published);
}

export function slugify(s: string): string {
  const out = s
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 80)
    .replace(/^-+|-+$/g, '');
  return out || 'article';
}

/** A slug not yet used by any article, or by a redirect, which would hide the article (appends -2, -3, … on collision). */
export async function uniqueSlug(base: string): Promise<string> {
  const d = requireDb();
  let slug = base;
  let n = 2;
  for (;;) {
    const hit = await d.prepare("SELECT 1 FROM articles WHERE slug = ?1 UNION ALL SELECT 1 FROM redirects WHERE from_path = '/resources/' || ?1").bind(slug).first();
    if (!hit) return slug;
    slug = `${base}-${n}`;
    n += 1;
  }
}

// Reads/writes DB-driven campaign / landing pages from D1 (binding: DB). Same
// draft/published model as lib/articles.ts: one row per (slug, state). The public
// catch-all route src/pages/[...slug].astro reads 'published'; the admin writes/
// reads 'draft'; Publish copies draft → published. The public pages' reads are
// wrapped so a page can never 500 (null/empty on any error);
// the `…Strict` reads, the writes and the delete report a failure.
import { todayInOrg } from './dates';
import { db, requireDb } from './db';
import { isClosed, JOB_KIND, jobOf } from './job-pages';

export type State = 'draft' | 'published';

/** One composer block, stored as {kind, body} where body is per-kind JSON. */
export interface PageBlock {
  kind: string;
  body: string;
}

export interface Page {
  slug: string;
  title: string;
  description: string;
  blocks: PageBlock[];
  noindex: boolean;
  inNav: boolean;
}

/** A compact row for the admin list (one entry per page, with its status). */
export interface AdminPage {
  slug: string;
  title: string;
  published: boolean;
  /** Live, with a draft that differs from what is live. */
  unpublishedEdits: boolean;
  noindex: boolean;
  inNav: boolean;
  /** A job page (it has a job section), served at /careers/<slug>. */
  job: boolean;
}

interface Row {
  slug: string;
  title: string;
  description: string;
  blocks: string;
  noindex: number;
  in_nav: number;
}

const COLS = 'slug, title, description, blocks, noindex, in_nav';

// A page's sections are stored as JSON.stringify([{kind, body}, …]), so a page
// with a job section holds exactly this text (a section's own data is inside its
// quoted `body`, where quotes are escaped, so it cannot produce it).
const JOB_SECTION = `"kind":${JSON.stringify(JOB_KIND)}`;

/** The page's sections from its stored JSON. Throws if that JSON is not a list of sections. */
function parseBlocks(s: string): PageBlock[] {
  const p: unknown = JSON.parse(s);
  if (!Array.isArray(p)) throw new Error('landing-pages: stored blocks are not a list');
  return p.map((b: unknown) => {
    // Each entry must be a section: a type and its data as text. Reading a
    // damaged entry as an empty text section would lose it on the next save.
    if (typeof b !== 'object' || b === null) throw new Error('landing-pages: a stored block is not a section');
    const { kind, body } = b as { kind?: unknown; body?: unknown };
    if (typeof kind !== 'string' || typeof body !== 'string') throw new Error('landing-pages: a stored block is not a section');
    return { kind, body };
  });
}

function toPage(r: Row): Page {
  return {
    slug: r.slug,
    title: r.title,
    description: r.description,
    blocks: parseBlocks(r.blocks),
    noindex: r.noindex === 1,
    inNav: r.in_nav === 1,
  };
}

/** One page in one state, or null if there is none. A failed read is reported, not hidden. */
export async function getPageStrict(slug: string, state: State): Promise<Page | null> {
  const d = requireDb();
  const r = await d.prepare(`SELECT ${COLS} FROM pages WHERE slug = ? AND state = ?`).bind(slug, state).first<Row>();
  return r ? toPage(r) : null;
}

/** The same read for the public site, which must never 500: null on any error. */
export async function getPage(slug: string, state: State = 'published'): Promise<Page | null> {
  return getPageStrict(slug, state).catch(() => null);
}

/** The page the editor opens with: the draft if there is one, else published. Throws on a failed read. */
export async function getPageForEditing(slug: string): Promise<Page | null> {
  return (await getPageStrict(slug, 'draft')) ?? (await getPageStrict(slug, 'published'));
}

// --- Isolate-global published-lookup cache -------------------------------------
// The catch-all route runs for EVERY unmatched URL — including bot/404 traffic.
// Without a cache that's a D1 read per 404. We memoise the published lookup (slug
// → Page | null, INCLUDING misses) per isolate for a short TTL, mirroring the
// edge-cache window. A miss is kept for a few seconds only, so a page that just went live,
// or moved here, is soon found. A publish/delete clears the entry in the isolate that served
// it; other isolates self-heal within the TTL (same staleness model as the edge
// cache). Date.now() is fine here — this is Worker code, not a workflow script.
interface CacheEntry {
  page: Page | null;
  exp: number;
}
const PAGE_TTL_MS = 60_000;
const MISS_TTL_MS = 5000;
const LOOKUP_MAX = 2000;
const lookupCache = new Map<string, CacheEntry>();

/** Published page for the public catch-all, memoised per isolate (~60s; misses ~5s). */
export async function getPublishedPageCached(slug: string): Promise<Page | null> {
  const now = Date.now();
  const hit = lookupCache.get(slug);
  if (hit && hit.exp > now) return hit.page;
  const page = await getPage(slug, 'published');
  // Every unknown address asked for lands here. Start over when the list gets
  // long, so a crawler walking made-up addresses cannot grow it without limit.
  if (lookupCache.size >= LOOKUP_MAX) lookupCache.clear();
  lookupCache.set(slug, { page, exp: now + (page ? PAGE_TTL_MS : MISS_TTL_MS) });
  return page;
}

/** Drop a slug from the isolate lookup cache (call after a publish/delete). */
export function invalidatePageCache(slug: string): void {
  lookupCache.delete(slug);
}

/** Draft if previewing and one exists, else published. (Never uses the cache.) */
export async function getPageForView(slug: string, preview: boolean): Promise<Page | null> {
  if (preview) {
    const draft = await getPage(slug, 'draft');
    if (draft) return draft;
  }
  return getPage(slug, 'published');
}

// A draft (a) against the live copy (p), field by field, as hasUnpublishedChanges compares them.
const SAME_AS_LIVE = ['title', 'description', 'blocks', 'noindex', 'in_nav'].map((c) => `a.${c} IS p.${c}`).join(' AND ');

/** One entry per page for the admin list, with status flags. Throws on a failed read. */
export async function listAdminPagesStrict(): Promise<AdminPage[]> {
  const d = requireDb();
  // 'published' before 'draft' so the draft's title and settings (the latest edit) show.
  const { results } = await d
    .prepare(
      `SELECT a.slug, a.state, a.title, a.noindex, a.in_nav, instr(a.blocks, ?) > 0 AS job, p.id IS NOT NULL AND NOT (${SAME_AS_LIVE}) AS edited
       FROM pages a LEFT JOIN pages p ON p.slug = a.slug AND p.state = 'published' ORDER BY a.state DESC`,
    )
    .bind(JOB_SECTION)
    .all<{ slug: string; state: string; title: string; noindex: number; in_nav: number; job: number; edited: number }>();
  const map = new Map<string, AdminPage>();
  for (const r of results) {
    const cur: AdminPage = map.get(r.slug) ?? { slug: r.slug, title: '', published: false, unpublishedEdits: false, noindex: true, inNav: false, job: false };
    if (r.state === 'published') cur.published = true;
    if (r.state === 'draft') cur.unpublishedEdits = r.edited === 1;
    cur.title = r.title;
    cur.noindex = r.noindex === 1;
    cur.inNav = r.in_nav === 1;
    cur.job = r.job === 1;
    map.set(r.slug, cur);
  }
  return [...map.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

/**
 * The live campaign pages that search engines may list, for the sitemap, and
 * whether each is a job page (served under /careers), plus last-modified day.
 * Reads the published rows only: a draft's "hide from search" setting is not
 * live until it is published. Empty on any error, so the sitemap never fails.
 */
export async function listIndexablePublishedPages(today = todayInOrg()): Promise<{ slug: string; job: boolean; lastmod?: string }[]> {
  const d = db();
  if (!d) return [];
  try {
    const { results } = await d
      .prepare("SELECT slug, blocks, updated_at FROM pages WHERE state = 'published' AND noindex = 0 ORDER BY slug")
      .all<{ slug: string; blocks: string; updated_at: string }>();
    const out: { slug: string; job: boolean; lastmod?: string }[] = [];
    for (const r of results) {
      let job = false;
      if (r.blocks.includes(JOB_SECTION)) {
        try {
          const j = jobOf(parseBlocks(r.blocks));
          if (j) {
            if (isClosed(j, today)) continue;
            job = true;
          }
        } catch {
          job = true;
        }
      }
      out.push({ slug: r.slug, job, lastmod: r.updated_at.slice(0, 10) || undefined });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Live, search-visible non-job campaign pages for /llms.txt.
 * Empty on any error, so /llms.txt never fails.
 */
export async function listIndexableCampaignSummaries(): Promise<Pick<Page, 'slug' | 'title' | 'description' | 'noindex'>[]> {
  const d = db();
  if (!d) return [];
  try {
    const { results } = await d
      .prepare("SELECT slug, title, description, noindex FROM pages WHERE state = 'published' AND noindex = 0 AND instr(blocks, ?) = 0 ORDER BY slug")
      .bind(JOB_SECTION)
      .all<{ slug: string; title: string; description: string; noindex: number }>();
    return results.map((r) => ({ slug: r.slug, title: r.title, description: r.description, noindex: r.noindex === 1 }));
  } catch {
    return [];
  }
}

export interface AuditPage extends Page {
  published: boolean;
  /** The live (published) row's noindex flag when published; undefined for draft-only pages. */
  liveNoindex?: boolean;
  hasDraft: boolean;
  job: boolean;
}

/**
 * Every campaign page for the /admin/seo audit (draft when one exists, else published;
 * with `live`, only what visitors see).
 * Strict: throws on a failed read OR unreadable stored blocks JSON so the audit
 * screen shows notLoaded instead of scoring a broken page as empty.
 */
export async function listPagesForAuditStrict(live = false): Promise<AuditPage[]> {
  const d = requireDb();
  // 'published' before 'draft' so a draft overrides published fields while preserving `published` and `liveNoindex`.
  const { results } = await d
    .prepare(`SELECT ${COLS}, state FROM pages ${live ? "WHERE state = 'published'" : ''} ORDER BY state DESC`)
    .all<Row & { state: string }>();
  const map = new Map<string, AuditPage>();
  for (const r of results) {
    const page = toPage(r);
    const prev = map.get(r.slug);
    map.set(r.slug, {
      ...page,
      published: (prev?.published ?? false) || r.state === 'published',
      liveNoindex: r.state === 'published' ? page.noindex : prev?.liveNoindex,
      hasDraft: (prev?.hasDraft ?? false) || r.state === 'draft',
      job: r.blocks.includes(JOB_SECTION),
    });
  }
  return [...map.values()].sort((a, b) => a.slug.localeCompare(b.slug));
}

/** A broken listing read must not tell applicants there are no jobs. */
export async function listPublishedJobPages(): Promise<Page[]> {
  const { results } = await requireDb().prepare(`SELECT ${COLS} FROM pages WHERE state = 'published' AND instr(blocks, ?) > 0`).bind(JOB_SECTION).all<Row>();
  const pages: Page[] = [];
  for (const row of results) {
    try { pages.push(toPage(row)); } catch { /* Keep other, readable jobs available. */ }
  }
  if (results.length && !pages.length) throw new Error('Could not read any job pages');
  return pages;
}

/** The write that stores a page in one state. */
export function pageStatement(state: State, p: Page, now = new Date().toISOString()): D1PreparedStatement {
  return requireDb()
    .prepare(
      `INSERT INTO pages (slug, state, title, description, blocks, noindex, in_nav, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(slug, state) DO UPDATE SET
         title = excluded.title, description = excluded.description, blocks = excluded.blocks,
         noindex = excluded.noindex, in_nav = excluded.in_nav, updated_at = excluded.updated_at`,
    )
    .bind(p.slug, state, p.title, p.description, JSON.stringify(p.blocks), p.noindex ? 1 : 0, p.inNav ? 1 : 0, now);
}

/** Save the editing draft for a page (creates it if new), under a stamp from lib/history.ts newStamp. */
export async function savePageDraft(p: Page, now?: string): Promise<void> {
  await pageStatement('draft', p, now).run();
}

/** True if the draft differs from the published version (there's something to publish). */
export async function hasUnpublishedChanges(slug: string): Promise<boolean> {
  const [draft, published] = await Promise.all([getPage(slug, 'draft'), getPage(slug, 'published')]);
  if (!draft) return false;
  const norm = (p: Page | null) => (p ? JSON.stringify([p.title, p.description, p.blocks, p.noindex, p.inNav]) : '');
  return norm(draft) !== norm(published);
}

/** A slug not yet used by any page, or by a redirect, which would hide the page (appends -2, -3, … on collision). */
export async function uniquePageSlug(base: string): Promise<string> {
  const d = requireDb();
  let slug = base;
  let n = 2;
  for (;;) {
    const hit = await d.prepare("SELECT 1 FROM pages WHERE slug = ?1 UNION ALL SELECT 1 FROM redirects WHERE from_path = '/' || ?1").bind(slug).first();
    if (!hit) return slug;
    slug = `${base}-${n}`;
    n += 1;
  }
}

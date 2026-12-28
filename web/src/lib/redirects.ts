// DB-driven redirects (binding: DB). Applied in src/middleware.ts before the edge
// cache lookup, so a retired/moved URL 301s straight from the edge. The whole set
// is small and read on nearly every request, so it's held in an isolate-global
// ~60s map (one D1 read per isolate per window) rather than a query per request.
// Before a redirect is followed, before "page not found" is answered, and to draw the menu,
// a map that is more than a few seconds old is read again: a page may have moved since.
// The read that serves visitors is wrapped so a failure can never break request
// handling; the admin's reads, and every write and delete, report a failure.
import { openJob } from './careers';
import { db, requireDb } from './db';
import { createsRedirectCycle, normalizePath, onThisSite } from './redirect-target';

export interface Redirect {
  from: string;
  to: string;
  status: number;
}

interface Row {
  from_path: string;
  to_path: string;
  status: number;
}

// --- Isolate-global redirect map -----------------------------------------------
type RedirectMap = Map<string, { to: string; status: number }>;
const MAP_TTL_MS = 60_000;
const FRESH_MS = 5000;
let cached: { map: RedirectMap; at: number } | null = null;

async function loadMap(): Promise<RedirectMap | null> {
  const d = db();
  if (!d) return null;
  try {
    const { results } = await d.prepare('SELECT from_path, to_path, status FROM redirects').all<Row>();
    return new Map(results.map((r) => [r.from_path, { to: r.to_path, status: r.status === 302 ? 302 : 301 }]));
  } catch {
    return null;
  }
}

/** The redirects as they were at most `maxAge` ago. When they can't be read, the last ones known, or none: a visit never fails on it. */
async function getMap(maxAge = MAP_TTL_MS): Promise<RedirectMap> {
  const now = Date.now();
  if (cached && now - cached.at < maxAge) return cached.map;
  const known: RedirectMap = cached?.map ?? new Map<string, { to: string; status: number }>();
  if (cached) cached.at = now; // one visit reads for all: the others go by the last known ones meanwhile
  cached = { map: (await loadMap()) ?? known, at: now };
  return cached.map;
}

/** Drop the isolate redirect cache (call after a write in this isolate). */
export function invalidateRedirectCache(): void {
  cached = null;
}

/** The redirect for a request path, or null. Normalises the path before matching. `missing`: nothing was found there. */
export async function lookupRedirect(pathname: string, { missing = false } = {}): Promise<{ to: string; status: number } | null> {
  const path = normalizePath(pathname);
  if (!missing && !(await getMap()).has(path)) return null;
  return (await getMap(FRESH_MS)).get(path) ?? null;
}

/** The path a path of this site ends up at, redirects followed. In lower case, as pages are looked up. */
export async function whereItLeads(path: string): Promise<string> {
  const map = new Map([...(await getMap(FRESH_MS))].map(([from, { to }]) => [from.toLowerCase(), onThisSite(to)?.path]));
  let at = path.toLowerCase();
  for (let i = 0; i < 10; i++) {
    const next = map.get(at);
    if (!next) break;
    at = next;
  }
  return at;
}

/** All redirects, sorted by source path. Throws on a failed read. */
export async function listRedirectsStrict(): Promise<Redirect[]> {
  const d = requireDb();
  const { results } = await d.prepare('SELECT from_path, to_path, status FROM redirects ORDER BY from_path').all<Row>();
  return results.map((r) => ({ from: r.from_path, to: r.to_path, status: r.status === 302 ? 302 : 301 }));
}

/** The write that adds a redirect, or replaces the one from the same address. */
export function redirectStatement(from: string, to: string, status: number): D1PreparedStatement {
  return requireDb()
    .prepare(
      `INSERT INTO redirects (from_path, to_path, status, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(from_path) DO UPDATE SET to_path = excluded.to_path, status = excluded.status, updated_at = excluded.updated_at`,
    )
    .bind(from, to, status === 302 ? 302 : 301, new Date().toISOString());
}

/** Upsert a redirect (keyed by from_path). Caller validates + cycle-checks first. */
export async function saveRedirect(from: string, to: string, status: number): Promise<void> {
  await redirectStatement(from, to, status).run();
  invalidateRedirectCache();
}

/** The write that removes the redirect from an address. */
export const removeRedirectStatement = (from: string): D1PreparedStatement => requireDb().prepare('DELETE FROM redirects WHERE from_path = ?').bind(from);

/**
 * Remove a redirect by its source, given exactly as stored (the admin list sends
 * back what it was given). Nothing is tidied first, so a row saved in an odd
 * form by an older version can still be removed. Returns whether a row was
 * removed; throws on a database error.
 */
export async function deleteRedirect(from: string): Promise<boolean> {
  const result = await removeRedirectStatement(from).run();
  invalidateRedirectCache();
  return result.meta.changes > 0;
}

/**
 * The title of the campaign page, article or open job that visitors see at an
 * address, or null: a redirect from there would hide it. Throws on a failed read.
 */
export async function livePageAt(path: string): Promise<string | null> {
  const live = await requireDb()
    .prepare(
      `SELECT title FROM pages WHERE state = 'published' AND '/' || slug = ?1
       UNION ALL SELECT title FROM articles WHERE state = 'published' AND '/resources/' || slug = ?1`,
    )
    .bind(path)
    .first<{ title: string }>();
  const job = /^\/careers\/([^/]+)$/.exec(path);
  const page = live ?? (job && (await openJob(job[1]))?.page);
  return page ? page.title || path : null;
}

/** Would adding `from → to` create a redirect loop, given the redirects already stored? Throws on a failed read. */
export async function wouldCreateCycle(from: string, to: string): Promise<boolean> {
  return createsRedirectCycle(await listRedirectsStrict(), from, to);
}

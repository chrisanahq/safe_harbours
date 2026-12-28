// DB-driven redirects (binding: DB). Applied in src/middleware.ts before the edge
// cache lookup, so a retired/moved URL 301s straight from the edge. The whole set
// is small and read on nearly every request, so it's held in an isolate-global
// ~60s map (one D1 read per isolate per window) rather than a query per request.
// The read that serves visitors is wrapped so a failure can never break request
// handling; the admin's reads, and every write and delete, report a failure.
import { openJob } from './careers';
import { db, requireDb } from './db';
import { createsRedirectCycle, normalizePath } from './redirect-target';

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
interface CacheEntry {
  map: Map<string, { to: string; status: number }>;
  exp: number;
}
const MAP_TTL_MS = 60_000;
let cached: CacheEntry | null = null;

async function loadMap(): Promise<Map<string, { to: string; status: number }>> {
  const map = new Map<string, { to: string; status: number }>();
  const d = db();
  if (!d) return map;
  try {
    const { results } = await d.prepare('SELECT from_path, to_path, status FROM redirects').all<Row>();
    for (const r of results) map.set(r.from_path, { to: r.to_path, status: r.status === 302 ? 302 : 301 });
  } catch {
    // leave the map empty on any error — requests just fall through to normal routing
  }
  return map;
}

async function getMap(): Promise<Map<string, { to: string; status: number }>> {
  const now = Date.now();
  if (cached && cached.exp > now) return cached.map;
  const map = await loadMap();
  cached = { map, exp: now + MAP_TTL_MS };
  return map;
}

/** Drop the isolate redirect cache (call after a write in this isolate). */
export function invalidateRedirectCache(): void {
  cached = null;
}

/** The redirect for a request path, or null. Normalises the path before matching. */
export async function lookupRedirect(pathname: string): Promise<{ to: string; status: number } | null> {
  const map = await getMap();
  if (map.size === 0) return null;
  return map.get(normalizePath(pathname)) ?? null;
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

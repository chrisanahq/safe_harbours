import { defineMiddleware } from 'astro:middleware';
import type { APIContext, MiddlewareNext } from 'astro';
import { pageStyleVersion } from './lib/asset-version';
import { publicCacheKey } from './lib/cache-key';
import { lookForDue } from './lib/later';
import { lookupRedirect } from './lib/redirects';
import { locationFor, normalizePath } from './lib/redirect-target';
import { isAuthed } from './lib/admin';
import { adminGateFor, carriesSignIn } from './lib/admin-gate';
import { lowercasePath } from './lib/not-found';

// Edge caching for the server-rendered public pages.
//
// Every public page is rendered on demand in the Worker and reads its copy from
// D1. Cloudflare does NOT cache Worker-generated responses by default, so without
// this each visit re-runs the render + D1 query. We use the Cache API
// (`caches.default`) — the documented pattern for caching responses a Worker
// produces itself — to serve repeat hits straight from the edge with no D1 read.
//
// Scope and safety:
//   - Only GET responses that are 200 text/html and carry no Set-Cookie are
//     stored (so nothing per-user is ever cached).
//   - /admin and /api are never cached and are marked `private, no-store`.
//     The admin area's sign-in check also lives here (lib/admin-gate.ts).
//   - /media manages its own (immutable) caching in its route.
//   - The Cache API is per-data-centre. Publishing flushes the affected paths
//     (lib/cache.ts); without the optional global purge, a data centre that
//     still holds a copy serves it for at most EDGE_TTL.
const EDGE_TTL = 60; // seconds a rendered page stays cached in a data centre
// max-age=0 → browsers always revalidate (so a published change is never pinned
// in someone's browser); s-maxage → the edge caches for EDGE_TTL.
const PUBLIC_PAGE = `public, max-age=0, s-maxage=${EDGE_TTL}`;

// Match the /admin and /api route trees on segment boundaries, so an unrelated
// public path like /apiary isn't accidentally forced private.
const isPrivate = (pathname: string | undefined): boolean => /^\/(admin|api)(\/|$)/.test(pathname ?? '');

const isRead = (request: Request) => request.method === 'GET' || request.method === 'HEAD';

/**
 * The answer for an address with a redirect, or null. `missing`: nothing was found there.
 * Never for the "page not found" page itself: the page routes rewrite to /404, and a
 * redirect saved for it would send every missing address somewhere else.
 */
async function redirected(request: Request, url: URL, missing = false): Promise<Response | null> {
  if (!isRead(request) || normalizePath(url.pathname) === '/404') return null;
  const hit = await lookupRedirect(url.pathname, { missing });
  // A target that could not be followed safely (it would leave the site) is
  // skipped, and the request is handled as if there were no redirect. So is an
  // editor's own preview: the redirect must not show another page in the editor.
  const location = hit ? locationFor(hit.to, url.origin, url.search) : null;
  if (!hit || !location || (url.searchParams.get('preview') === '1' && (await isAuthed(request)))) return null;
  return new Response(null, { status: hit.status, headers: { Location: location, 'Cache-Control': 'no-store' } });
}

async function handle(context: APIContext, next: MiddlewareNext): Promise<Response> {
  const { request, locals } = context;
  // `context.url` holds the path as the router reads it: fully decoded. The raw
  // request path must not be used to decide anything, or /%61dmin would be
  // judged a public page and still be routed to /admin.
  const url = context.url;

  // The one sign-in check for the whole admin area, judged on the decoded path
  // and on the route that matched. Each admin page and endpoint also checks for
  // itself; this is what protects one that forgets.
  const gate = adminGateFor(url.pathname, context.routePattern);

  // Editor + API routes: dynamic and/or authed — never cache, anywhere.
  if (gate !== 'open' || isPrivate(url.pathname) || isPrivate(context.routePattern)) {
    if (gate !== 'open' && !(await isAuthed(request))) {
      const headers = { 'Cache-Control': 'private, no-store' };
      return gate === 'api'
        ? new Response(JSON.stringify({ ok: false, error: 'Unauthorized' }), { status: 401, headers: { ...headers, 'content-type': 'application/json' } })
        : new Response(null, { status: 302, headers: { ...headers, Location: '/admin/login' } });
    }
    const res = await next();
    res.headers.set('Cache-Control', 'private, no-store');
    return res;
  }

  // Pages that were to go live by now ("Publish later") do so because someone visits.
  lookForDue(url.origin);

  // DB-driven redirects: applied to public paths BEFORE any cache lookup or
  // render, so a retired/moved URL 301s straight from the edge for everyone
  // (the source path is matched normalised — trailing slash ignored). The set is
  // held in an isolate-global ~60s map (lib/redirects.ts), so this is an in-memory
  // lookup, not a D1 read per request. `no-store` keeps a mistaken redirect from
  // being pinned in browsers (a 301 is otherwise cached hard) so an edit to a
  // redirect takes effect within the cache window, not "never" for prior visitors.
  const moved = await redirected(request, url);
  if (moved) return moved;

  // A signed-in editor is never served a cached copy and never fills the cache:
  // the editor's preview loads the public page with `?preview=1` and shows the
  // unpublished draft, and editors should see a publish at once. The sign-in is
  // verified (only when the request carries a sign-in cookie or header, so
  // visitors cost nothing): a made-up cookie, or `?preview` from someone not
  // signed in, gets the cached published page like any other visit.
  if (carriesSignIn(request.headers) && (await isAuthed(request))) {
    const res = await next();
    res.headers.set('Cache-Control', 'private, no-store');
    return res;
  }

  // An HR closure should take effect on the next visit, including direct links.
  if (/^\/careers(\/|$)/.test(url.pathname)) {
    const response = await next();
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  // The Cache API only exists in the Cloudflare runtime — skip in dev/build.
  // `caches.default` is Cloudflare's non-standard extension to CacheStorage.
  const cache = (globalThis.caches as unknown as { default?: Cache } | undefined)?.default;

  // Only public GET page requests are edge-cacheable (/media caches itself).
  if (!cache || request.method !== 'GET' || /^\/media(\/|$)/.test(url.pathname)) {
    return next();
  }

  // Normalised key (path + an allowlist of query params only) — built by the
  // shared helper in lib/cache-key.ts so it can never drift from the flush key
  // that lib/cache.ts uses on publish. Tracking params (utm_*, gclid, …) are
  // dropped, so every campaign URL collapses onto the one entry for the path,
  // which the bare-path flush then matches. See lib/cache-key.ts for the why.
  const cacheKey = publicCacheKey(url);

  // Serve a cached copy if present. Cache API responses have IMMUTABLE headers,
  // and the runtime enforces that strictly (Miniflare/dev does not — which is
  // why this only surfaced in production): handing one back to Astro's pipeline,
  // which sets headers downstream, throws "Can't modify immutable headers" → 500.
  // So we copy it into a fresh, mutable response. All cache work is wrapped so a
  // cache failure can never break the page — it just falls through to a render.
  try {
    const hit = await cache.match(cacheKey);
    if (hit?.headers.get('x-sh-styles') === pageStyleVersion) {
      const headers = new Headers(hit.headers);
      headers.delete('x-sh-styles');
      // The stored copy comes back with the zone's own browser time on it (4 hours),
      // which kept showing returning visitors the page from before a publish.
      headers.set('Cache-Control', PUBLIC_PAGE);
      headers.set('x-edge-cache', 'HIT');
      return new Response(hit.body, { status: hit.status, statusText: hit.statusText, headers });
    }
  } catch {
    // fall through to a fresh render
  }

  const res = await next();

  try {
    // A second lock on drafts: a response to a `?preview` request is never
    // stored, whoever asked, so a draft cannot reach the cache even if the
    // check above were ever to miss a way of signing in.
    const cacheable =
      !url.searchParams.has('preview') &&
      res.status === 200 &&
      (res.headers.get('content-type') ?? '').includes('text/html') &&
      !res.headers.has('set-cookie');

    if (cacheable) {
      res.headers.set('Cache-Control', PUBLIC_PAGE);
      res.headers.set('x-edge-cache', 'MISS');
      const ctx = (locals as { cfContext?: { waitUntil(p: Promise<unknown>): void } }).cfContext;
      const stored = res.clone();
      // Keep the stamp on the cached copy only. The URL still matches the publish purge.
      stored.headers.set('x-sh-styles', pageStyleVersion);
      if (ctx?.waitUntil) ctx.waitUntil(cache.put(cacheKey, stored));
      else await cache.put(cacheKey, stored);
    }
  } catch {
    // caching is best-effort — never let it break the response
  }
  return res;
}

// Sent with every page and endpoint: don't guess content types, don't let another
// site put these pages in a frame (the editor's own preview frame is same-site),
// and send only the site's address, not the full URL, to other sites.
function withSecurityHeaders(res: Response): Response {
  let out = res;
  try {
    out.headers.set('X-Content-Type-Options', 'nosniff');
  } catch {
    // A response passed straight through from a fetch has read-only headers: copy it.
    out = new Response(res.body, res);
    out.headers.set('X-Content-Type-Options', 'nosniff');
  }
  out.headers.set('X-Frame-Options', 'SAMEORIGIN');
  out.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  return out;
}

// A page that wasn't found: it may have moved a moment ago (lib/redirects.ts). And
// addresses here are all lower case: one typed with capitals ("/Careers", from a sign or
// a business card) that found nothing is sent to the lower-case address. A bot's probe,
// which gets a plain answer (lib/not-found.ts), looks nothing up.
async function orElsewhere(request: Request, url: URL, res: Response): Promise<Response> {
  if (res.status !== 404 || !isRead(request) || isPrivate(url.pathname)) return res;
  const moved = (res.headers.get('content-type') ?? '').includes('text/html') ? await redirected(request, url, true) : null;
  if (moved) return moved;
  const path = lowercasePath(url.pathname);
  return path ? new Response(null, { status: 302, headers: { Location: path + url.search, 'Cache-Control': 'no-store' } }) : res;
}

export const onRequest = defineMiddleware(async (context, next) => {
  const url = new URL(context.url); // as it was asked for: a "page not found" is drawn as /404
  return withSecurityHeaders(await orElsewhere(context.request, url, await handle(context, next)));
});

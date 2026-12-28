// What an editor may enter for a redirect, and how redirects are compared.
//
// This is a SECURITY control, not a convenience. A redirect's target goes into
// a `Location:` header, so it must stay on this site or the admin becomes an
// open-redirect generator (a trusted safeharbours.ca link that bounces to an
// attacker's site). And a redirect's source decides which requests are taken
// over, so it must not be able to capture the site's own addresses.
//
// The rule is to ALLOW, not to refuse: an address must match a short list of
// allowed characters, and whatever passes is stored exactly as it was checked.
// One address then has one spelling, so the unique key in the database, the loop
// check, the lookup, the protected prefixes and the delete all compare the same
// text. (Refusing bad shapes one by one, or converting spellings, was tried and
// kept leaving a way for those to disagree.)
//
// We deliberately do NOT reuse lib/sanitize.sanitizeUrl for targets: it allows
// any http(s) host (it is for <a href> link fields, where outside links are fine).
import { site } from '../data/site';
import { FIXED_PAGES, ROOT_FILES, STATIC_REDIRECT_SOURCES, SYSTEM_PREFIXES } from './reserved-slugs';

/** One path segment: ASCII letters, digits, and - _ . ~ (the characters a URL never encodes). */
const SEGMENT = '[A-Za-z0-9._~-]+';
/** A whole path: one or more segments, single slashes, no trailing slash. */
const PATH = new RegExp(`^(?:/${SEGMENT})+$`);
/** What may follow a target's path: a query and/or fragment of printable ASCII, no spaces. */
const QUERY_OR_HASH = /^[?#][\x21-\x7E]*$/;
/** A "." or ".." segment. Browsers resolve these before asking, so they never mean what they say. */
const DOT_SEGMENT = /(?:^|\/)\.{1,2}(?:\/|$)/;

const MAX_LENGTH = 2048;

/**
 * A REQUEST's path in the form sources are stored in: no trailing slash. (An
 * allowed source is plain ASCII, which the router hands over unchanged, so no
 * decoding is needed to match one.)
 */
export function normalizePath(path: string): string {
  let p = path.trim();
  if (!p.startsWith('/')) p = `/${p}`;
  if (p.length > 1) p = p.replace(/\/+$/, '');
  return p || '/';
}

// A same-origin path for a link the site itself follows (the forms' thank-you
// page): starts with a single '/', and the char right after is NOT '/' or '\' —
// browsers treat a leading '//' as protocol-relative (→ other host) and normalise
// a leading '/\' the same way. No whitespace or backslashes anywhere.
const SAME_ORIGIN_PATH = /^\/(?![/\\])[^\s\\]*$/;

/** True if `to` is a safe same-origin path (never another host). Used for the forms' thank-you pages. */
export function isSameOriginTarget(to: string): boolean {
  const v = to.trim();
  if (v.length === 0 || v.length > MAX_LENGTH) return false;
  if (v.includes('://')) return false; // belt-and-braces: no scheme anywhere
  return SAME_ORIGIN_PATH.test(v);
}

/** The path part of a stored target (before any ? or #). */
export function targetPath(to: string): string {
  return to.split(/[?#]/)[0];
}

/** This site's name in a link, as part of a regular expression: a link copied from the address bar has it. */
export const OWN_NAME = `https?://(?:www\\.)?${new URL(site.url).host.replace(/^www\./, '').replaceAll('.', '\\.')}`;

/**
 * A link that leads to a page of this site; null when it leads elsewhere. `path` is the
 * form pages are looked up by, `rest` its ?query and #part, and `link` the link itself
 * without this site's name (a file's address keeps its capitals).
 */
export function onThisSite(typed: string): { path: string; rest: string; link: string } | null {
  const own = typed.replace(new RegExp(`^${OWN_NAME}(?=[/?#]|$)`, 'i'), '');
  const link = own === typed || own.startsWith('/') ? own : `/${own}`;
  if (!link.startsWith('/') || link.startsWith('//')) return null; // "//" would be another site
  const path = targetPath(link);
  return { path: normalizePath(path).toLowerCase(), rest: link.slice(path.length), link };
}

/**
 * The `Location` header for a stored target, or null if it must not be followed.
 * Mostly for rows saved before the rule below: the value is %-encoded so the
 * header is valid, and it is refused if it would leave the site. That includes a
 * path that only LOOKS local: `/.//evil.example/x` resolves on this site to the
 * path `//evil.example/x`, which a browser reads as another host.
 * `search` is the visitor's own query (an ad's tracking tags): it goes along
 * unless the target has one.
 */
export function locationFor(to: string, origin: string, search = ''): string | null {
  if (to.trim() === '') return null;
  try {
    const base = new URL(origin);
    if (base.protocol !== 'https:' && base.protocol !== 'http:') return null;
    const dest = new URL(to, base);
    // Same scheme as well as same origin: a blob: address can carry this site's origin around another host.
    if (dest.protocol !== base.protocol || dest.origin !== base.origin) return null;
    if (dest.pathname.startsWith('//')) return null; // a browser would read this as another host
    return dest.pathname + (dest.search || search) + dest.hash;
  } catch {
    return null;
  }
}

export type RedirectInput = { ok: true; from: string; to: string } | { ok: false; error: string };

const refuse = (error: string): RedirectInput => ({ ok: false, error });

const allowed = (which: 'old' | 'new', example: string) =>
  `The ${which} address may use only plain letters (A to Z, no accents), numbers, dashes, underscores and dots between single slashes, with no spaces or “%” codes (for example ${example}).`;

/** Drop ONE trailing slash (/old-page/ and /old-page are the same address). "//" is left as it is, to be refused. */
function withoutTrailingSlash(path: string): string {
  return path.length > 1 && path.endsWith('/') && !path.endsWith('//') ? path.slice(0, -1) : path;
}

/**
 * Check what an editor entered for a redirect. Returns the source and target
 * exactly as they will be stored, or the reason to show the editor.
 *
 * Nothing is repaired on the editor's behalf except the two things that cannot
 * change which address is meant: space around the entry, and one trailing slash.
 * Every check runs on that final text, and that final text is what is returned.
 */
export function readRedirectInput(rawFrom: unknown, rawTo: unknown): RedirectInput {
  if (typeof rawFrom !== 'string' || typeof rawTo !== 'string') return refuse('Enter both addresses.');

  // ---- the old address (source)
  const typedFrom = rawFrom.trim();
  if (typedFrom === '') return refuse('Enter the old address, starting with “/” (for example /old-page).');
  if (typedFrom.length > MAX_LENGTH) return refuse('The old address is too long.');
  if (!typedFrom.startsWith('/')) {
    return refuse('The old address must start with “/” (for example /old-page). Leave out the site name and “https://”.');
  }
  if (/[?#]/.test(typedFrom)) return refuse('The old address can’t include “?” or “#”. Enter the path only (for example /old-page).');
  const from = withoutTrailingSlash(typedFrom);
  if (from === '/') return refuse('The home page can’t be redirected from here.');
  if (!PATH.test(from)) return refuse(allowed('old', '/old-page'));
  if (DOT_SEGMENT.test(from)) return refuse('The old address can’t contain a “.” or “..” part.');
  const lower = from.slice(1).toLowerCase();
  if (SYSTEM_PREFIXES.has(lower.split('/')[0].replace(/\.html$/, '')) || ROOT_FILES.has(lower)) {
    return refuse('That address belongs to the site itself (its admin, files or pictures) and can’t be redirected.');
  }
  if (STATIC_REDIRECT_SOURCES.has(lower)) {
    return refuse('That old address is already redirected by the site itself and can’t be changed here.');
  }
  // Every missing address shows the "page not found" page through /404: a redirect from it would send them all away.
  if (lower === '404') return refuse('That address is the site’s “page not found” page and can’t be redirected.');
  if (FIXED_PAGES.has(lower)) return refuse('That is one of the site’s own pages, and a redirect would hide it.');

  // ---- the new address (target)
  const typedTo = rawTo.trim();
  if (typedTo === '') return refuse('Enter the new address, starting with “/” (for example /new-page).');
  if (typedTo.length > MAX_LENGTH) return refuse('The new address is too long.');
  if (!typedTo.startsWith('/')) {
    return refuse('The new address must be a page on this site, typed as a path starting with “/” (for example /new-page), without the site name or “https://”. Links to other sites aren’t allowed here.');
  }
  const cut = typedTo.search(/[?#]/);
  const toPath = withoutTrailingSlash(cut === -1 ? typedTo : typedTo.slice(0, cut));
  const toRest = cut === -1 ? '' : typedTo.slice(cut);
  if (toPath !== '/' && !PATH.test(toPath)) return refuse(allowed('new', '/new-page'));
  if (DOT_SEGMENT.test(toPath)) return refuse('The new address can’t contain a “.” or “..” part.');
  if (STATIC_REDIRECT_SOURCES.has(toPath.slice(1).toLowerCase())) {
    return refuse('The new address is an old address the site already redirects. Point it at the page itself (for example /resources, not /blog).');
  }
  if (toRest !== '' && !QUERY_OR_HASH.test(toRest)) {
    return refuse('After “?” or “#”, the new address may hold only plain letters, numbers and symbols, with no spaces.');
  }

  return { ok: true, from, to: toPath + toRest };
}

/** Follows these redirects: gives the path a path of this site ends up at, in lower case, as pages are looked up. */
export function following(redirects: { from: string; to: string }[]): (path: string) => string {
  const next = new Map(redirects.map((r) => [r.from.toLowerCase(), onThisSite(r.to)?.path]));
  return (path) => {
    let at = path.toLowerCase();
    for (let i = 0; i < 10; i++) at = next.get(at) ?? at;
    return at;
  };
}

/**
 * Would adding `from → to` to these redirects create a loop? Follows the chain
 * from `to` through the existing redirects plus the proposed one; a hop back to
 * `from`, or a loop elsewhere in the chain, means yes.
 *
 * Addresses are compared as stored, after dropping a trailing slash as the lookup
 * does. For everything `readRedirectInput` accepts that is exact: one address,
 * one spelling. (A row saved before this rule could be spelled another way; the
 * go-live checklist in docs/plans/wordpress-migration.md has such rows re-entered.)
 */
export function createsRedirectCycle(existing: { from: string; to: string }[], from: string, to: string): boolean {
  const hop = (target: string) => normalizePath(targetPath(target));
  const graph = new Map<string, string>();
  for (const r of existing) graph.set(r.from, hop(r.to));
  graph.set(from, hop(to)); // apply the proposed redirect

  let cur = hop(to);
  const seen = new Set<string>([from]);
  for (let i = 0; i <= graph.size; i++) {
    if (cur === from) return true; // chain leads back to the source
    if (seen.has(cur)) return true; // a loop elsewhere in the chain
    seen.add(cur);
    // An address with capitals that finds nothing goes on to its lower-case form (middleware.ts).
    const lower = cur.toLowerCase();
    const next = graph.get(cur) ?? (lower === cur ? undefined : lower);
    if (next === undefined) return false; // chain ends at a page that is not redirected
    cur = next;
  }
  return true; // did not end within the number of redirects: treat as a loop
}

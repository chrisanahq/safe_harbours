// Saved SEO overrides and per-page focus phrases, stored as one JSON value
// (`seo_meta`) in the existing `settings` table — zero schema changes.
//
// Keys are `${kind}:${item}`:
//   page:<key>      — one of the fixed main pages (may store title, description, focusPhrase)
//   campaign:<slug> — a campaign or job page (focusPhrase only; title & description live on `pages`)
//   article:<slug>  — a resource article (focusPhrase only; title & excerpt live on `articles`)
//
// Pure: no cloudflare:workers imports, so it can be tested and bundled cleanly.
import { str } from './json-response';
import { findPage, isItemKind, type ItemKind } from './pages';
import { isRecord } from './plain-object';
import { isSlugSegment } from './reserved-slugs';
import { toPlainText } from './sanitize';

export { isItemKind, type ItemKind };

/** Key in the D1 `settings` table that holds the JSON map of SEO metadata. */
export const SEO_META_KEY = 'seo_meta';

/** General site-wide fallback description, shared by ThemeLayout and the SEO checker. */
export const SITE_DESC =
  'Safe Harbours is an Ontario treatment foster care agency — training, on-call support, and a dedicated case management team help foster families give children stability.';

export type SeoKind = ItemKind;

export interface PageSeoMeta {
  title?: string;
  description?: string;
  focusPhrase?: string;
}

export type SeoMetaMap = Record<string, PageSeoMeta>;

export const MAX_SEO_TITLE = 200;
export const MAX_SEO_DESCRIPTION = 320;
export const MAX_FOCUS_PHRASE = 120;

const KEY_RE = /^(page|campaign|article):([a-z0-9][a-z0-9-]*)$/;

export function seoKey(kind: SeoKind, item: string): string {
  return `${kind}:${item}`;
}

/** SQLite JSON path for one key inside `settings.v` (e.g. `$."page:home"`). */
export function seoJsonPath(kind: SeoKind, item: string): string {
  return `$."${seoKey(kind, item)}"`;
}

/** Plain text from an unknown input, stripped of markup and capped to `max` characters. */
export function cleanPlainText(v: unknown, max: number): string {
  const s = str(v);
  return s ? toPlainText(s).slice(0, max).trim() : '';
}

/** True when (kind, item) identifies a real SEO target (never the menu). */
export function isValidSeoTarget(kind: SeoKind, item: string): boolean {
  if (kind === 'page') return item !== 'menu' && findPage(item) !== undefined;
  return isSlugSegment(item);
}

/**
 * Strict parser for admin reads, writes, and moves: throws when a stored
 * `seo_meta` value is unreadable JSON or not an object, so a damaged setting
 * can never be silently replaced with `{}`. Blank/undefined means not set yet.
 */
export function parseSeoMetaStrict(raw: string | undefined): SeoMetaMap {
  if (raw === undefined || raw.trim() === '') return {};
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error('seo_meta: stored value is not an object');
  const out: SeoMetaMap = {};
  for (const [key, val] of Object.entries(parsed)) {
    const m = KEY_RE.exec(key);
    if (!m || !isRecord(val)) continue;
    const kind = m[1] as SeoKind;
    const item = m[2];
    if (!isValidSeoTarget(kind, item)) continue;
    const entry: PageSeoMeta = {};
    if (kind === 'page') {
      const title = cleanPlainText(val.title, MAX_SEO_TITLE);
      const description = cleanPlainText(val.description, MAX_SEO_DESCRIPTION);
      if (title) entry.title = title;
      if (description) entry.description = description;
    }
    const focusPhrase = cleanPlainText(val.focusPhrase, MAX_FOCUS_PHRASE);
    if (focusPhrase) entry.focusPhrase = focusPhrase;
    if (Object.keys(entry).length > 0) out[key] = entry;
  }
  return out;
}

/** Lenient parser for public pages (ThemeLayout, /llms.txt): never throws. */
export function safeSeoMeta(raw: string | undefined): SeoMetaMap {
  try {
    return parseSeoMetaStrict(raw);
  } catch {
    return {};
  }
}

/** Read one item's saved SEO entry (empty object if none saved). */
export function getSeoEntry(map: SeoMetaMap, kind: SeoKind, item: string): PageSeoMeta {
  const key = seoKey(kind, item);
  return Object.hasOwn(map, key) ? map[key] : {};
}

/** True when two SEO entries hold identical values across all fields. */
export function sameSeoEntry(a: PageSeoMeta, b: PageSeoMeta): boolean {
  return (a.title ?? '') === (b.title ?? '') && (a.description ?? '') === (b.description ?? '') && (a.focusPhrase ?? '') === (b.focusPhrase ?? '');
}

/** Normalize an expected-entry snapshot sent by the client for optimistic conflict checking. */
export function parseExpectedSeoEntry(kind: SeoKind, raw: unknown): PageSeoMeta | null {
  if (!isRecord(raw)) return null;
  const entry: PageSeoMeta = {};
  if (kind === 'page') {
    const title = cleanPlainText(raw.title, MAX_SEO_TITLE);
    const description = cleanPlainText(raw.description, MAX_SEO_DESCRIPTION);
    if (title) entry.title = title;
    if (description) entry.description = description;
  }
  const focusPhrase = cleanPlainText(raw.focusPhrase, MAX_FOCUS_PHRASE);
  if (focusPhrase) entry.focusPhrase = focusPhrase;
  return entry;
}

export interface SeoUpdatePatch {
  title?: unknown;
  description?: unknown;
  focusPhrase?: unknown;
}

/**
 * Apply a validated patch for one page/article to a copy of the map.
 * Only fields present (not `undefined`) in `patch` are changed; omitted fields
 * stay as stored. Main pages may update title, description and focusPhrase;
 * campaign pages and articles update focusPhrase only.
 */
export function updateSeoMeta(
  current: SeoMetaMap,
  kind: SeoKind,
  item: string,
  patch: SeoUpdatePatch,
): { ok: true; map: SeoMetaMap; entry: PageSeoMeta } | { ok: false; error: string } {
  if (!isValidSeoTarget(kind, item)) {
    return { ok: false, error: 'Unknown page or article.' };
  }
  const key = seoKey(kind, item);
  const existing = getSeoEntry(current, kind, item);
  const next: PageSeoMeta = { ...existing };

  if (kind === 'page') {
    if (patch.title !== undefined) {
      if (typeof patch.title !== 'string') return { ok: false, error: 'Search title must be text.' };
      const title = cleanPlainText(patch.title, MAX_SEO_TITLE);
      if (title) next.title = title;
      else Reflect.deleteProperty(next, 'title');
    }
    if (patch.description !== undefined) {
      if (typeof patch.description !== 'string') return { ok: false, error: 'Search description must be text.' };
      const description = cleanPlainText(patch.description, MAX_SEO_DESCRIPTION);
      if (description) next.description = description;
      else Reflect.deleteProperty(next, 'description');
    }
  }
  if (patch.focusPhrase !== undefined) {
    if (typeof patch.focusPhrase !== 'string') return { ok: false, error: 'Focus phrase must be text.' };
    const focusPhrase = cleanPlainText(patch.focusPhrase, MAX_FOCUS_PHRASE);
    if (focusPhrase) next.focusPhrase = focusPhrase;
    else Reflect.deleteProperty(next, 'focusPhrase');
  }

  const map: SeoMetaMap = { ...current };
  if (Object.keys(next).length > 0) map[key] = next;
  else Reflect.deleteProperty(map, key);
  return { ok: true, map, entry: next };
}

/** Carry a campaign page's or article's saved SEO entry across an address change, clearing any stale destination entry. */
export function moveSeoMeta(
  current: SeoMetaMap,
  kind: 'campaign' | 'article',
  fromSlug: string,
  toSlug: string,
): { map: SeoMetaMap; changed: boolean } {
  const fromKey = seoKey(kind, fromSlug);
  const toKey = seoKey(kind, toSlug);
  if (fromKey === toKey) return { map: current, changed: false };
  const hasFrom = Object.hasOwn(current, fromKey);
  const hasTo = Object.hasOwn(current, toKey);
  if (!hasFrom && !hasTo) return { map: current, changed: false };
  const map: SeoMetaMap = { ...current };
  if (hasFrom) {
    map[toKey] = map[fromKey];
    Reflect.deleteProperty(map, fromKey);
  } else {
    Reflect.deleteProperty(map, toKey);
  }
  return { map, changed: true };
}

/**
 * Normalize a focus phrase for case- and punctuation-insensitive comparison:
 * strips surrounding punctuation ("Who can foster?" === "who can foster"),
 * normalizes smart quotes and dashes, and collapses whitespace.
 */
export function normalizePhrase(s: string): string {
  return s
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export interface PhraseOwner {
  key: string;
  label: string;
  phrase: string;
}

/**
 * Given all existing pages/articles and their focus phrases, return a map from
 * each key to the OTHER items targeting the same normalized focus phrase.
 */
export function findDuplicatePhrases(items: PhraseOwner[]): Map<string, { key: string; label: string }[]> {
  const byPhrase = new Map<string, { key: string; label: string }[]>();
  for (const item of items) {
    const norm = normalizePhrase(item.phrase);
    if (!norm) continue;
    const list = byPhrase.get(norm) ?? [];
    list.push({ key: item.key, label: item.label });
    byPhrase.set(norm, list);
  }
  const out = new Map<string, { key: string; label: string }[]>();
  for (const group of byPhrase.values()) {
    if (group.length < 2) continue;
    for (const member of group) {
      out.set(member.key, group.filter((other) => other.key !== member.key));
    }
  }
  return out;
}

/** Default hardcoded `<title>` and noindex status for each fixed main page. */
export const MAIN_PAGE_DEFAULTS: Record<string, { title: string; noindex?: boolean }> = {
  home: { title: 'Foster Care Agency in Ontario | Safe Harbours' },
  'our-story': { title: 'Our Story | Safe Harbours' },
  'about-fostering': { title: 'About Fostering | Safe Harbours' },
  'become-a-foster-parent': { title: 'Become a Foster Parent | Safe Harbours' },
  'our-impact': { title: 'Our Impact | Safe Harbours' },
  'program-description': { title: 'Program Description | Safe Harbours' },
  complaints: { title: 'Complaints Process | Safe Harbours' },
  careers: { title: 'Careers | Safe Harbours' },
  resources: { title: 'Resources | Safe Harbours' },
  'book-an-appointment': { title: 'Book an Appointment | Safe Harbours' },
  'contact-us': { title: 'Contact Us | Safe Harbours' },
  'thank-you-fostering': { title: 'Thank You | Safe Harbours', noindex: true },
  'privacy-policy': { title: 'Privacy Policy | Safe Harbours' },
  'terms-conditions': { title: 'Terms & Conditions | Safe Harbours' },
};

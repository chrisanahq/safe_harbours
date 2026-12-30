// Reads/writes the editable site content from D1 (binding: DB). The public
// pages' reads are wrapped so a page can never 500 (empty on any error); the `…Strict`
// reads and the writes report a failure.
//
// DRAFT vs PUBLISHED: every row has a `state`. The public site reads 'published';
// the admin writes/reads 'draft'. Editors can change drafts freely without
// affecting the live site, then hit Publish (copies draft → published).
import { requireDb } from './db';
import { safeFormConversions, conversionFor } from './form-conversions';
import { isRecord } from './plain-object';
import {
  getSeoEntry,
  parseSeoMetaStrict,
  sameSeoEntry,
  SEO_META_KEY,
  seoJsonPath,
  updateSeoMeta,
  type PageSeoMeta,
  type SeoKind,
  type SeoUpdatePatch,
} from './seo-meta';
import { startingBlocks } from './starting-blocks';

export type State = 'draft' | 'published';

export interface Block {
  id: number;
  page: string;
  slot: string;
  kind: string;
  body: string;
  position: number;
}

export interface Hero {
  lead: string;
  heading: string;
  intro: string;
  bg: string;
  variant?: string; // extra class on .page-hero (e.g. a landing variant)
}

export interface ZigImage {
  // Uploaded images (resized in the Worker): a fallback jpg + WebP/JPEG srcsets.
  webpset?: string;
  jpgset?: string;
  // Build-time variants for committed images (srcset strings).
  avif?: string;
  webp?: string;
  jpg?: string;
  w?: string | number;
  h?: string | number;
  /** What it shows, for people who can't see it. Missing or '': it is only decoration. */
  alt?: string;
}

export interface ZigRow {
  reverse?: boolean;
  heading?: string;
  body?: string;
  img?: ZigImage;
}

export interface CtaData {
  heading?: string;
  body?: string;
  label?: string;
  href?: string;
  variant?: 'light' | 'dark';
  img?: ZigImage; // missing: the section's own picture (lib/picture.ts), as in the three below
}

// --- Richer page-section blocks (used on the fully-composed pages) ---

/** banner-bar: a heading + paragraph in the white rounded band. */
export interface BannerData {
  heading?: string;
  body?: string;
  shorten?: boolean; // the narrow "shorten" variant (default true)
}

/** page-text-block: a wide single column of long-form content (privacy, terms). */
export interface TextBlockData {
  heading?: string;
  body?: string;
}

/** faqs: a heading + an accordion of question/answer items. */
export interface FaqItem {
  q?: string;
  a?: string;
}
export interface FaqsData {
  heading?: string;
  items?: FaqItem[];
}

/** The Contact Us hero: contact details beside the website contact form. */
export interface ContactHeroData {
  heading?: string;
  phone?: string;
  email?: string;
  address?: string;
  bg?: string;
  variant?: string; // extra class on .hero (e.g. contact-hero)
  description?: string; // rich intro shown instead of the phone/email/address list
  showImage?: boolean; // render the picture + circles (default true)
  img?: ZigImage;
}

/** A full-width Google Maps embed. */
export interface MapData {
  embed?: string;
}

/** A bespoke editorial region: theme section classes + a block of rich HTML. */
export interface RichSectionData {
  sectionClass?: string;
  body?: string;
  bg?: string; // inline background-image (CSS image-set/url)
  innerClass?: string; // extra classes on the inner grid-container
}

/** The home hero: a photograph, introductory copy and a feature. */
export interface HomeHeroData {
  heading?: string;
  intro?: string;
  featureHeading?: string;
  featureBody?: string;
  img?: ZigImage;
  bg?: string; // opening photograph; missing: the site's own photo
}

/** The Careers page's own words and pictures. Its jobs come from lib/careers.ts. */
export interface CareersData {
  heading?: string;
  intro?: string;
  label?: string;
  img?: ZigImage;
  jobsHeading?: string;
  noJobs?: string; // with no openings: the words before, in and after the email link
  noJobsLink?: string;
  noJobsAfter?: string;
  collegeHeading?: string;
  collegeText?: string;
  collegeLabel?: string;
  collegeHref?: string;
  collegeImg?: ZigImage;
  whyEyebrow?: string;
  whyHeading?: string;
  whyText?: string;
  whyLabel?: string;
  points?: Reason[];
}

/** The Resources page's own words and photo. Its articles come from lib/articles.ts. */
export interface ResourcesData {
  lead?: string;
  heading?: string;
  intro?: string;
  bg?: string;
  signUp?: string;
  signUpMore?: string;
}

/** A heading, optional text, and up to three columns that each hold a list. */
export interface ColumnListItem {
  title?: string;
  body?: string; // rich: the list
}
export interface ColumnListsData {
  heading?: string;
  intro?: string;
  columns?: ColumnListItem[];
  outro?: string;
}

/** The home "why foster with us" banner: a heading beside numbered reasons. */
export interface Reason {
  title?: string;
  text?: string;
}
export interface ReasonsBannerData {
  eyebrow?: string;
  heading?: string;
  reasons?: Reason[];
}

/** The home "how it works" band: text and a button over a background photo. */
export interface IntroBandData {
  eyebrow?: string;
  heading?: string;
  body?: string;
  label?: string;
  href?: string;
  ariaLabel?: string; // the button's spoken name, when it differs from its label
  bg?: string; // CSS background-image value
}

/** icon-item-row: a heading + a grid of coloured icon cards. */
export interface ValueCard {
  img?: ZigImage;
  title?: string;
  text?: string;
  style?: 'navy' | 'darknavy' | 'pink' | 'lightpink'; // preset colour scheme
}

/** Map a value-card style preset → its text + background colours. */
export const VALUE_CARD_STYLES: Record<string, { color: string; bg: string }> = {
  navy: { color: '#ffffff', bg: '#394254' },
  darknavy: { color: '#ffffff', bg: '#2d3648' },
  pink: { color: '#394254', bg: '#f88e8a' },
  lightpink: { color: '#2d3648', bg: '#f9a5a2' },
};
export interface ValueCardsData {
  heading?: string;
  cards?: ValueCard[];
  // Layout variants (set per page, preserved through edits — not editor-exposed).
  bg?: string; // section background-image (CSS image-set/url)
  alt?: boolean; // the alt-background tint variant (default true)
  large?: boolean; // the large card variant
  cols?: 2 | 3; // cards per row on large screens (default 3)
}

/** large-image-block: a big image beside a heading + rich body. */
export interface ImageBlockData {
  img?: ZigImage;
  heading?: string;
  body?: string;
}

/** team-members: a heading + headshot cards + a button. Headshots are CSS bg. */
export interface TeamMember {
  bg?: string; // full CSS background-image value (image-set(...) or url(...))
  name?: string;
  role?: string;
}
export interface TeamData {
  heading?: string;
  members?: TeamMember[];
  label?: string;
  href?: string;
}

/** testimonial cards: quote + author + role. */
export interface Testimonial {
  quote?: string;
  author?: string;
  role?: string;
}
export interface TestimonialsData {
  heading?: string;
  items?: Testimonial[];
}

/** logos strip: a heading + a row of logo images. */
export interface LogoItem {
  img?: ZigImage;
}
export interface LogosData {
  heading?: string;
  logos?: LogoItem[];
}

/** large-list: a heading + term/description list + a button. */
export interface ListItem {
  heading?: string;
  text?: string;
}
export interface LargeListData {
  heading?: string;
  items?: ListItem[];
  label?: string;
  href?: string;
}

/** "How it Works": a heading + a list of zig-zag step rows (auto-numbered). */
export interface StepsData {
  heading?: string;
  steps?: ZigRow[];
  sectionClass?: string; // extra classes on the .zig-zag section (e.g. lp-section)
}

/** event-section: an intro beside an embedded Calendly booking widget. */
export interface EventSectionData {
  eyebrow?: string;
  heading?: string;
  body?: string;
  calendlyUrl?: string;
  bg?: string;
}

/** page-hero with the recruitment form beside it. */
export interface HeroFormData {
  heading?: string;
  intro?: string;
  bg?: string;
}

/** safety section: intro + support cards + an "important" callout. */
export interface SafetyCard {
  text?: string;
}
export interface SafetyData {
  content?: string;
  cards?: SafetyCard[];
  important?: string;
  img?: ZigImage;
}

/** All settings as a flat record. Empty object on any error / missing binding. */
export async function getSettings(): Promise<Record<string, string>> {
  return getSettingsStrict().catch(() => ({}));
}

/** All settings, for a screen that will save them back. A failed read is reported, not hidden. */
export async function getSettingsStrict(): Promise<Record<string, string>> {
  const d = requireDb();
  const { results } = await d.prepare('SELECT k, v FROM settings').all<{ k: string; v: string }>();
  const out: Record<string, string> = {};
  for (const r of results) out[r.k] = r.v;
  return out;
}

/**
 * The thank-you page set for a form (by its key in Settings → Form conversions),
 * or undefined. Never throws: a settings read must not fail a form submission.
 */
export async function thankYouPathFor(formKey: string): Promise<string | undefined> {
  try {
    const conv = safeFormConversions((await getSettings()).form_conversions);
    return conversionFor(conv, formKey).thankYou || undefined;
  } catch {
    return undefined;
  }
}

/** The write that stores one setting. */
export const settingStatement = (k: string, v: string): D1PreparedStatement =>
  requireDb().prepare('INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').bind(k, v);

/** Upsert a batch of settings. Throws if they could not be saved. */
export async function setSettings(entries: Record<string, string>): Promise<void> {
  const batch = Object.entries(entries).map(([k, v]) => settingStatement(k, v));
  if (batch.length) await requireDb().batch(batch);
}

/** Write a setting only while it still holds `was` (undefined: not there yet). False when it changed meanwhile. */
async function swapSetting(k: string, was: string | undefined, next: string): Promise<boolean> {
  const d = requireDb();
  const res = was === undefined
    ? await d.prepare('INSERT OR IGNORE INTO settings (k, v) VALUES (?, ?)').bind(k, next).run()
    : await d.prepare('UPDATE settings SET v = ? WHERE k = ? AND v = ?').bind(next, k, was).run();
  return res.meta.changes === 1;
}

/**
 * Change one setting from what it holds now, so that two changes at the same moment both
 * count. `change` gets the stored value (undefined: never set) and gives the new one, or
 * null to leave it. Resolves to the value stored afterwards, or null when it was left.
 */
export async function changeSetting(k: string, change: (now: string | undefined) => string | null): Promise<string | null> {
  const d = requireDb();
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = await d.prepare('SELECT v FROM settings WHERE k = ?').bind(k).first<{ v: string }>();
    const next = change(row?.v);
    if (next === null || next === row?.v || await swapSetting(k, row?.v, next)) return next;
  }
  throw new Error(`setting ${k}: changed elsewhere at each try`);
}

/**
 * Atomically update one page/article's entry inside `settings.seo_meta` using
 * optimistic compare-and-swap on the whole setting value:
 *   • throws if the stored JSON is unreadable (strict-read rule),
 *   • refuses with 409 if `expected` was supplied and someone else changed THIS
 *     page's entry since the editor loaded it,
 *   • retries automatically when a concurrent save touched a DIFFERENT page.
 */
export async function saveSeoMetaAtomic(args: {
  kind: SeoKind;
  item: string;
  patch: SeoUpdatePatch;
  expected?: PageSeoMeta | null;
  mine?: PageSeoMeta[];
}): Promise<{ ok: true; entry: PageSeoMeta } | { ok: false; status: number; error: string }> {
  const d = requireDb();
  const mine = args.mine ?? [];
  for (let attempt = 0; attempt < 5; attempt++) {
    // Verify movable items still exist at this address before writing a focus phrase.
    if (args.kind === 'campaign' || args.kind === 'article') {
      const table = args.kind === 'campaign' ? 'pages' : 'articles';
      const exists = await d.prepare(`SELECT 1 AS ok FROM ${table} WHERE slug = ? LIMIT 1`).bind(args.item).first<{ ok: number }>();
      if (!exists) {
        return {
          ok: false,
          status: 409,
          error: 'This page was moved or deleted. Reload the page to see the latest.',
        };
      }
    }
    const row = await d.prepare('SELECT v FROM settings WHERE k = ?').bind(SEO_META_KEY).first<{ v: string }>();
    const current = parseSeoMetaStrict(row?.v);
    const existing = getSeoEntry(current, args.kind, args.item);
    if (args.expected && !sameSeoEntry(existing, args.expected) && !mine.some((m) => sameSeoEntry(existing, m))) {
      return {
        ok: false,
        status: 409,
        error: 'Someone else changed this page’s search settings since you opened it. Reload the page to see the latest.',
      };
    }
    const updated = updateSeoMeta(current, args.kind, args.item, args.patch);
    if (!updated.ok) return { ok: false, status: 400, error: updated.error };
    if (await swapSetting(SEO_META_KEY, row?.v, JSON.stringify(updated.map))) return { ok: true, entry: updated.entry };
  }
  return { ok: false, status: 409, error: 'Search settings were updated elsewhere at the same moment. Try again.' };
}

/** Single-statement atomic SQLite move of one `seo_meta` key (also clears any stale entry at the destination). */
export function moveSeoMetaKeyStatement(kind: 'campaign' | 'article', fromSlug: string, toSlug: string): D1PreparedStatement {
  const fromPath = seoJsonPath(kind, fromSlug);
  const toPath = seoJsonPath(kind, toSlug);
  return requireDb()
    .prepare(
      `UPDATE settings
       SET v = CASE
         WHEN json_type(v, ?1) IS NOT NULL THEN json_remove(json_set(v, ?2, json(json_extract(v, ?1))), ?1)
         ELSE json_remove(v, ?2)
       END
       WHERE k = ?3 AND json_valid(v) AND json_type(v) = 'object'`,
    )
    .bind(fromPath, toPath, SEO_META_KEY);
}

/** Single-statement atomic SQLite removal of one `seo_meta` key (for brand-new pages reusing a previously deleted slug). */
export function clearSeoMetaKeyStatement(kind: 'campaign' | 'article', slug: string): D1PreparedStatement {
  return requireDb()
    .prepare("UPDATE settings SET v = json_remove(v, ?1) WHERE k = ?2 AND json_valid(v) AND json_type(v) = 'object'")
    .bind(seoJsonPath(kind, slug), SEO_META_KEY);
}

/**
 * Ordered blocks for a (page, slot) in a given state. A failure is reported,
 * not hidden: saving, publishing and the editor use this, because acting on an
 * empty list after a failed read is how a page gets wiped.
 */
export async function getBlocksStrict(page: string, slot: string, state: State): Promise<Block[]> {
  const d = requireDb();
  const { results } = await d
    .prepare('SELECT id, page, slot, kind, body, position FROM content_blocks WHERE page = ? AND slot = ? AND state = ? ORDER BY position ASC')
    .bind(page, slot, state)
    .all<Block>();
  return results.length || state === 'draft' ? results : startingRows(page, slot);
}

/** What the page starts from, for one that was never published (lib/starting-blocks.ts). */
const startingRows = (page: string, slot: string): Block[] => startingBlocks(page).map((b, position) => ({ id: 0, page, slot, ...b, position }));

/** The same read for the public pages, which must never 500: on any error, what the page starts from (nothing, for most). */
export async function getBlocks(page: string, slot: string, state: State = 'published'): Promise<Block[]> {
  return getBlocksStrict(page, slot, state).catch(() => (state === 'draft' ? [] : startingRows(page, slot)));
}

/**
 * The blocks the editor opens with: the draft if there is one, else the
 * published version. Throws if either read fails, so the editor never opens an
 * empty form over a page that has content.
 */
export async function getBlocksForEditing(page: string, slot: string): Promise<Block[]> {
  const draft = await getBlocksStrict(page, slot, 'draft');
  return draft.length ? draft : getBlocksStrict(page, slot, 'published');
}

/**
 * Blocks for rendering. `preview` (admin, authed) shows the draft if one exists,
 * otherwise the published version. The public site always passes preview=false.
 */
export async function getBlocksForView(page: string, slot: string, preview: boolean): Promise<Block[]> {
  if (preview) {
    const draft = await getBlocks(page, slot, 'draft');
    if (draft.length) return draft;
  }
  return getBlocks(page, slot, 'published');
}

/**
 * The one section of a page that is a single section (Careers, Resources), for
 * rendering. There always is one: when what is stored can't be read, it is what
 * the page starts from, so the jobs and articles drawn with it never go missing.
 */
export async function getSectionForView(page: 'careers' | 'resources', preview: boolean): Promise<{ kind: string; body: string }> {
  const [start] = startingBlocks(page);
  const readable = (b: Block) => {
    try {
      return b.kind === start.kind && isRecord(JSON.parse(b.body));
    } catch {
      return false;
    }
  };
  return (await getBlocksForView(page, 'main', preview)).find(readable) ?? start;
}

/** The writes that replace every block in a (page, slot, state) with the supplied list, in order. */
export function replaceStatements(
  page: string,
  slot: string,
  blocks: { kind: string; body: string }[],
  state: State,
  now = new Date().toISOString(),
): D1PreparedStatement[] {
  const d = requireDb();
  const stmts = [d.prepare('DELETE FROM content_blocks WHERE page = ? AND slot = ? AND state = ?').bind(page, slot, state)];
  blocks.forEach((b, i) => {
    stmts.push(
      d
        .prepare('INSERT INTO content_blocks (page, slot, kind, body, position, state, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .bind(page, slot, b.kind || 'text', b.body || '', i, state, now),
    );
  });
  return stmts;
}

/**
 * Save a page's draft: every block, in order (positions come from the array
 * index), under a stamp from lib/history.ts newStamp.
 */
export async function replaceBlocks(page: string, slot: string, blocks: { kind: string; body: string }[], now?: string): Promise<void> {
  await requireDb().batch(replaceStatements(page, slot, blocks, 'draft', now));
}

/** Blocks as they are kept and compared: their type and data, without the row's own details. */
export const kindAndBody = (blocks: Block[]) => blocks.map((b) => ({ kind: b.kind, body: b.body }));

/**
 * Blocks for every fixed page (slot = 'main') for the /admin/seo audit: draft if
 * one exists for a page (not with `live`), else published, else startingBlocks(page).
 * Strict: throws on a failed read.
 */
export async function listAllMainBlocksForAuditStrict(pageKeys: string[], live = false): Promise<Map<string, Block[]>> {
  const d = requireDb();
  const { results } = await d
    .prepare("SELECT id, page, slot, kind, body, position, state FROM content_blocks WHERE slot = 'main' ORDER BY position ASC")
    .all<Block & { state: State }>();
  const drafts = new Map<string, Block[]>();
  const published = new Map<string, Block[]>();
  for (const r of results) {
    const target = r.state === 'draft' ? drafts : published;
    const list = target.get(r.page) ?? [];
    list.push({ id: r.id, page: r.page, slot: r.slot, kind: r.kind, body: r.body, position: r.position });
    target.set(r.page, list);
  }
  const out = new Map<string, Block[]>();
  for (const key of pageKeys) {
    const dRows = live ? undefined : drafts.get(key);
    const pRows = published.get(key);
    out.set(key, dRows?.length ? dRows : pRows?.length ? pRows : startingRows(key, 'main'));
  }
  return out;
}

/** True if the draft differs from the published version (there's something to publish). */
export async function hasUnpublishedChanges(page: string, slot: string): Promise<boolean> {
  const [draft, published] = await Promise.all([getBlocks(page, slot, 'draft'), getBlocks(page, slot, 'published')]);
  if (!draft.length) return false; // no draft yet → nothing pending
  const norm = (bs: Block[]) => JSON.stringify(bs.map((b) => [b.kind, b.body]));
  return norm(draft) !== norm(published);
}

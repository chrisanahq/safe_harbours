// What the buttons beside "Old versions" do: copy a page, take it offline, change
// its address. One way for campaign pages and articles; a main page can only be
// copied. Each change is one batch, so it happens whole or not at all.
import { articleFrom, addressesOf, changedElsewhere, GONE_ELSEWHERE, ifUnchanged, no, readItem, type Movable, type Outcome, type Seen } from './history';
import { articleStatement, firstIndexOrder, slugify, uniqueSlug } from './articles';
import { withLook } from './blocks';
import { clearSeoMetaKeyStatement, getSettingsStrict, moveSeoMetaKeyStatement, settingStatement } from './content';
import { todayInOrg } from './dates';
import { requireDb } from './db';
import { FORMS, safeFormConversions } from './form-conversions';
import { jobOf } from './job-pages';
import { invalidatePageCache, pageStatement, uniquePageSlug, type Page, type PageBlock } from './landing-pages';
import { moveInMenu } from './menu';
import { findPage } from './pages';
import { onThisSite, OWN_NAME } from './redirect-target';
import { invalidateRedirectCache, listRedirectsStrict, redirectStatement, removeRedirectStatement } from './redirects';
import { isSlugSegment, isValidCampaignSlug, normalizeSlug } from './reserved-slugs';
import { parseSeoMetaStrict, SEO_META_KEY } from './seo-meta';
import { dropWaiting, isWaiting, keepFirstStatement, listVersions, moveVersions, moveWaiting, onlyIfUnchanged, RESTAMP, stampsOf, TABLE, type ItemKind } from './versions';

/** A page's own addresses, and the older ones that still lead to it. */
async function allAddressesOf(kind: Movable, item: string): Promise<string[]> {
  const own = addressesOf(kind, item);
  const older = (await listRedirectsStrict()).filter((r) => own.includes(onThisSite(r.to)?.path ?? ''));
  return [...own, ...older.map((r) => r.from)];
}

/** The settings key of each form's event and thank-you page. */
const CONVERSIONS = 'form_conversions';

// ---------------------------------------------------------------------------
// Copy
// ---------------------------------------------------------------------------

/** Make a new draft from what the editor sees. A main page becomes a campaign page. */
export async function copyItem(kind: ItemKind, item: string, seen: Seen = {}): Promise<Outcome> {
  // A page of one fixed section (the menu, Careers, Resources) is nothing without what the site adds to it.
  if (kind === 'page' && findPage(item)?.single) return no('This page can’t be copied.');
  const changed = await changedElsewhere(kind, item, seen);
  if (changed) return no(changed);
  const now = await readItem(kind, item);
  const from = now.draft ?? now.live;
  if (!from) return no(GONE_ELSEWHERE);
  const title = `${from.title || item} (copy)`;
  if (kind === 'article') {
    const slug = await uniqueSlug(slugify(title));
    // Dated and placed as a new article is (api/admin/articles.ts); clear any stale focus phrase at this slug.
    const fresh = { ...articleFrom(from.body), slug, title, date: new Date(todayInOrg()), featured: false, indexOrder: await firstIndexOrder() };
    await requireDb().batch([articleStatement('draft', fresh), clearSeoMetaKeyStatement('article', slug)]);
    return { ok: true, item: slug };
  }
  const slug = await uniquePageSlug(slugify(title));
  const blocks = kind === 'page' ? withLook(from.body as PageBlock[], item) : (from.body as Page).blocks;
  const fresh: Page = { slug, title, description: '', blocks, noindex: true, inNav: false };
  await requireDb().batch([pageStatement('draft', fresh), clearSeoMetaKeyStatement('campaign', slug)]);
  return { ok: true, item: slug };
}

// ---------------------------------------------------------------------------
// Take offline
// ---------------------------------------------------------------------------

/** Why a page can't go offline: a form sends people to it. Null when none does. */
async function neededByForm(addresses: string[]): Promise<string | null> {
  const conversions = safeFormConversions((await getSettingsStrict())[CONVERSIONS]);
  const form = FORMS.find(({ key }) => key in conversions && addresses.includes(onThisSite(conversions[key].thankYou ?? '')?.path ?? ''));
  return form ? `This is the thank-you page of the form “${form.label}”. Choose another one under Settings first.` : null;
}

export type Offline = { ok: true; /** The live pages and articles with a link to it. */ links: string[]; inMenu: boolean } | { ok: false; error: string };

/** What to tell an editor before a page goes offline. Throws on a failed read. */
export async function beforeOffline(kind: Movable, item: string): Promise<Offline> {
  const addresses = await allAddressesOf(kind, item);
  const needed = await neededByForm(addresses);
  if (needed) return { ok: false, error: needed };
  const { results } = await requireDb()
    .prepare(
      `SELECT * FROM (SELECT 'page' AS kind, page AS item, page AS title, body FROM content_blocks WHERE state = 'published'
         UNION ALL SELECT 'campaign', slug, coalesce(nullif(title, ''), slug), blocks FROM pages WHERE state = 'published'
         UNION ALL SELECT 'article', slug, coalesce(nullif(title, ''), slug), body FROM articles WHERE state = 'published')
       WHERE EXISTS (SELECT 1 FROM json_each(?1) a WHERE instr(lower(body), lower(a.value)) > 0) AND NOT (kind = ?2 AND item = ?3)`,
    )
    .bind(JSON.stringify(addresses), kind, item)
    .all<{ kind: ItemKind; item: string; title: string; body: string }>();
  // The whole address of a link: it starts after a quote mark (with or without this
  // site's name) and ends at one, or at its ?query or #part. "\" ends one inside JSON.
  const link = new RegExp(`["'](?:${OWN_NAME})?(?:${addresses.map((a) => a.replaceAll('.', '\\.')).join('|')})/?["'?#\\\\]`, 'i');
  const linking = results.filter((r) => link.test(r.body));
  const isMenu = (r: (typeof results)[number]) => r.kind === 'page' && r.item === 'menu';
  const names = linking.filter((r) => !isMenu(r)).map((r) => (r.kind === 'page' ? (findPage(r.item)?.name ?? r.title) : r.title));
  return { ok: true, links: [...new Set(names)], inMenu: linking.some(isMenu) };
}

/** Take a page off the site. It stays in the editor as a draft, and can be published again. What was to go live later no longer does. */
export async function takeOffline(kind: Movable, item: string, by: string, seen: Seen = {}): Promise<Outcome> {
  const was = await stampsOf(kind, item);
  const changed = await changedElsewhere(kind, item, seen);
  if (changed) return no(changed);
  const { draft, live } = await readItem(kind, item);
  if (!live) return no('This is offline already. Reload the page to see the latest.');
  const needed = await neededByForm(await allAddressesOf(kind, item));
  if (needed) return no(needed);
  const d = requireDb();
  const { from, where } = TABLE[kind];
  const stopped = await ifUnchanged(kind, item, was, [
    await keepFirstStatement({ kind, item, ...live }),
    // What is live becomes the draft, unless there is one.
    d.prepare(`UPDATE ${from} SET state = 'draft' WHERE ${where} AND state = 'published' AND NOT EXISTS (SELECT 1 FROM ${from} WHERE ${where} AND state = 'draft')`).bind(item, item),
    d.prepare(`DELETE FROM ${from} WHERE ${where} AND state = 'published'`).bind(item),
    d.prepare(`UPDATE ${from} SET ${RESTAMP} WHERE ${where}`).bind(item),
    ...dropWaiting(kind, item, (draft ?? live).body, by),
  ]);
  if (stopped) return no(stopped);
  if (kind === 'campaign') invalidatePageCache(item);
  return { ok: true, item };
}

// ---------------------------------------------------------------------------
// Change the address
// ---------------------------------------------------------------------------

/** The writes that make other articles' lists follow an article to its new address: live, draft, and waiting to go live. */
const moveRelated = (from: string, to: string): D1PreparedStatement[] => {
  const words = [JSON.stringify(from), JSON.stringify(to)];
  const list = "json_extract(body, '$.related')";
  return [
    requireDb().prepare(`UPDATE articles SET related = replace(related, ?1, ?2), ${RESTAMP} WHERE instr(related, ?1) > 0`).bind(...words),
    requireDb().prepare(`UPDATE versions SET body = json_replace(body, '$.related', json(replace(${list}, ?1, ?2))) WHERE ${isWaiting('article')} AND instr(${list}, ?1) > 0`).bind(...words),
  ];
};

/** Give a page another address, at once: everything kept of it goes along, and the old address leads to the new one. */
export async function changeAddress(kind: Movable, item: string, typed: string, seen: Seen = {}): Promise<Outcome> {
  const to = normalizeSlug(typed);
  if (to === item) return no('That is its address already.');
  if (!(kind === 'article' ? isSlugSegment(to) : isValidCampaignSlug(to))) {
    return no('That web address can’t be used. Use lowercase letters, numbers and dashes, and not a name the site itself uses.');
  }
  const was = await stampsOf(kind, item);
  const changed = await changedElsewhere(kind, item, seen);
  if (changed) return no(changed);
  const [now, there] = await Promise.all([readItem(kind, item), readItem(kind, to)]);
  if (!now.draft && !now.live) return no(GONE_ELSEWHERE);
  const taken = there.draft ?? there.live;
  if (taken) return no(`“${taken.title || to}” has that address. Choose another one.`);

  const moves = new Map(addressesOf(kind, item).map((old, i) => [old, addressesOf(kind, to)[i]]));
  /** A stored address that leads here, as it is after the move; null when it leads elsewhere. */
  const moved = (stored: string) => {
    const at = onThisSite(stored);
    const next = at && moves.get(at.path);
    return next ? next + at.rest : null;
  };

  // A redirect from the new address may only be one that led here (a page moving back).
  const redirects = await listRedirectsStrict();
  const atNew = redirects.filter((r) => [...moves.values()].includes(r.from));
  const other = atNew.find((r) => moved(r.to) === null);
  if (other) return no(`${other.from} sends visitors to ${other.to}. Choose another address, or remove that redirect under Redirects first.`);
  // A redirect that is on an old address already was put there by an editor, while no page
  // was seen there: it stays, and so does what leads to it.
  const chosen = new Set(redirects.map((r) => r.from));
  const follows = (stored: string) => (chosen.has(onThisSite(stored)?.path ?? '') ? null : moved(stored));
  const following = redirects.flatMap((r) => {
    const next = atNew.includes(r) ? null : follows(r.to);
    return next === null ? [] : [redirectStatement(r.from, next, r.status)];
  });

  const wasLive = now.live !== null || (await listVersions(kind, item))?.some((v) => v.reason === 'published') === true;
  const hasJob = kind === 'campaign' && [now.draft, now.live].some((s) => s && jobOf((s.body as Page).blocks));
  const left = wasLive ? [...moves].filter(([old]) => (hasJob || !old.startsWith('/careers/')) && !chosen.has(old)) : [];

  const settings = await getSettingsStrict();
  // Strict validation before touching seo_meta so corrupt JSON is reported, not skipped.
  parseSeoMetaStrict(settings[SEO_META_KEY]);
  const conversions = safeFormConversions(settings[CONVERSIONS]);
  const forms = Object.values(conversions).filter((c) => c.thankYou && follows(c.thankYou) !== null);
  for (const c of forms) c.thankYou = follows(c.thankYou ?? '') ?? c.thankYou;

  const d = requireDb();
  const { from, where } = TABLE[kind];
  const stopped = await ifUnchanged(kind, item, was, [
    onlyIfUnchanged(kind, to, null), // still nothing at the new address
    d.prepare(`UPDATE ${from} SET slug = ?, ${RESTAMP} WHERE ${where}`).bind(to, item),
    moveVersions(kind, item, to),
    moveWaiting(kind, item, to),
    ...atNew.map((r) => removeRedirectStatement(r.from)),
    ...following,
    ...left.map(([old, next]) => redirectStatement(old, next, 301)),
    ...(await moveInMenu(new Map([...moves].filter(([old]) => !chosen.has(old))))),
    ...(forms.length ? [settingStatement(CONVERSIONS, JSON.stringify(conversions))] : []),
    moveSeoMetaKeyStatement(kind, item, to),
    // "Related articles" hold bare addresses, which no redirect carries.
    ...(kind === 'article' ? moveRelated(item, to) : []),
  ]);
  if (stopped) return no(stopped);
  invalidateRedirectCache();
  for (const slug of [item, to]) invalidatePageCache(slug);
  return { ok: true, item: to };
}

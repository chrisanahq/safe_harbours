import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../lib/admin';
import { clearSeoMetaKeyStatement } from '../../../lib/content';
import { requireDb } from '../../../lib/db';
import { getPageStrict, pageStatement, savePageDraft, type Page } from '../../../lib/landing-pages';
import { isValidCampaignSlug, normalizeSlug } from '../../../lib/reserved-slugs';
import { changedElsewhere, deleteItem, newStamp } from '../../../lib/history';
import { cleanBlocks, storedValues } from '../../../lib/blocks';
import { toPlainText } from '../../../lib/sanitize';
import { flushItem } from '../../../lib/cache';
import { json } from '../../../lib/json-response';

// On-demand write API for DB-driven campaign pages. POST saves the DRAFT (create
// or update — metadata and/or blocks); DELETE moves the page to the 30-day trash. Mirrors
// the admin-write hardening: validate every editor-authored value that gets
// rendered/injected, and never let a D1 write throw uncaught.
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let payload: { slug?: string; title?: string; description?: string; noindex?: boolean; in_nav?: boolean; blocks?: unknown; base?: unknown; mine?: unknown; saveId?: unknown };
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const slug = typeof payload.slug === 'string' ? payload.slug : '';
  // The slug becomes a live URL — reject reserved/malformed values up front (this
  // also stops a page being authored onto an app route or asset prefix). It must
  // arrive in its stored form: an address with a stray slash, a space or a
  // capital letter is refused, not quietly tidied, because tidying it would read and overwrite a different page
  // (the one at the tidied address). The "new page" form tidies what was typed
  // before it gets here.
  if (slug !== normalizeSlug(slug) || !isValidCampaignSlug(slug)) {
    return json({ ok: false, error: 'That web address can’t be used. Use lowercase letters, numbers and dashes — and not a reserved name.' }, 400);
  }

  // Both stored copies, read once. A failed read refuses the save: merging onto
  // "nothing" would drop the blocks, and cleaning against "nothing stored" would
  // strip layout the editor never showed.
  let draft: Page | null;
  let published: Page | null;
  try {
    const changed = await changedElsewhere('campaign', slug, payload);
    if (changed) return json({ ok: false, error: changed }, 409);
    [draft, published] = await Promise.all([getPageStrict(slug, 'draft'), getPageStrict(slug, 'published')]);
  } catch (err) {
    console.error('admin/pages: read existing failed', err);
    return json({ ok: false, error: 'Could not load the page. Please try again.' }, 500);
  }
  // Merge onto the existing draft (or the published copy if no draft yet) so a
  // metadata-only save keeps the blocks, and a blocks-only save keeps the metadata.
  const existing = draft ?? published;

  // A metadata-only save sends no blocks. When blocks are sent, fields that match
  // what the page already stores (draft or published) are kept exactly and only
  // changed ones are cleaned; a section that cannot be read refuses the save.
  let blocks: Page['blocks'] | null = null;
  let notes: string[] = [];
  if (payload.blocks !== undefined) {
    const cleaned = cleanBlocks(payload.blocks, storedValues([...(draft?.blocks ?? []), ...(published?.blocks ?? [])]));
    if (!cleaned.ok) return json({ ok: false, error: cleaned.error }, 400);
    blocks = cleaned.blocks;
    notes = cleaned.notes;
  }
  const merged: Page = {
    slug,
    // title/description are injected into <title> / <meta> — strip to plain text.
    title: payload.title !== undefined ? toPlainText(payload.title) : (existing?.title ?? ''),
    description: payload.description !== undefined ? toPlainText(payload.description) : (existing?.description ?? ''),
    noindex: typeof payload.noindex === 'boolean' ? payload.noindex : (existing?.noindex ?? true),
    inNav: typeof payload.in_nav === 'boolean' ? payload.in_nav : (existing?.inNav ?? false),
    blocks: blocks ?? existing?.blocks ?? [],
  };

  const base = newStamp(payload.saveId);
  try {
    if (!existing) {
      // Clear any stale focus phrase left behind by a previously deleted page at this slug.
      await requireDb().batch([pageStatement('draft', merged, base), clearSeoMetaKeyStatement('campaign', slug)]);
    } else {
      await savePageDraft(merged, base);
    }
  } catch (err) {
    console.error('admin/pages: save failed', err);
    return json({ ok: false, error: 'Could not save. Please try again.' }, 500);
  }

  return json({ ok: true, slug, created: !existing, notes, base });
};

export const DELETE: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let payload: { slug?: string };
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  // Deleting takes the address exactly as stored (lowercased), not normalised,
  // so this endpoint can still remove a page that an older version saved with a
  // stray slash. No screen can open such a page; it takes a direct call here.
  const slug = typeof payload.slug === 'string' ? payload.slug.trim().toLowerCase() : '';
  if (!slug) return json({ ok: false, error: 'slug required' }, 400);

  try {
    const outcome = await deleteItem('campaign', slug, await editorOf(request));
    if (!outcome.ok) return json(outcome, 409);
    await flushItem(new URL(request.url).origin, 'campaign', slug);
  } catch (err) {
    console.error('admin/pages: delete failed', err);
    return json({ ok: false, error: 'Could not delete. Please try again.' }, 500);
  }

  return json({ ok: true });
};

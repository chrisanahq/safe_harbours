// Save per-page SEO overrides (main-page search title & description) and focus
// phrases in the existing `settings` table (`seo_meta` JSON).
// Uses atomic compare-and-swap (saveSeoMetaAtomic) so concurrent saves to other
// pages never overwrite each other and stale tabs fail cleanly with 409.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin';
import { flushPublicPages } from '../../../lib/cache';
import { saveSeoMetaAtomic } from '../../../lib/content';
import { json, readJsonObject } from '../../../lib/json-response';
import { findPage, isItemKind } from '../../../lib/pages';
import { parseExpectedSeoEntry, parseMineSeoEntries } from '../../../lib/seo-meta';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const payload = await readJsonObject(request);
  if (!payload || !isItemKind(payload.kind) || typeof payload.item !== 'string') {
    return json({ ok: false, error: 'Page type and identifier are required.' }, 400);
  }

  const expected = payload.expected !== undefined ? parseExpectedSeoEntry(payload.kind, payload.expected) : undefined;
  if (payload.expected !== undefined && expected === null) {
    return json({ ok: false, error: 'Invalid expected SEO state.' }, 400);
  }
  const mine = parseMineSeoEntries(payload.kind, payload.mine);

  let outcome: Awaited<ReturnType<typeof saveSeoMetaAtomic>>;
  try {
    outcome = await saveSeoMetaAtomic({
      kind: payload.kind,
      item: payload.item,
      patch: {
        title: payload.title,
        description: payload.description,
        focusPhrase: payload.focusPhrase,
      },
      expected,
      mine,
    });
  } catch (err) {
    console.error('admin/seo: save failed', err);
    return json({ ok: false, error: 'Could not save SEO settings. Please try again.' }, 500);
  }

  if (!outcome.ok) return json({ ok: false, error: outcome.error }, outcome.status);

  // Best-effort edge-cache flush when a fixed main page's live title/description changes.
  if (payload.kind === 'page' && (payload.title !== undefined || payload.description !== undefined)) {
    const page = findPage(payload.item);
    if (page) {
      await flushPublicPages(new URL(request.url).origin, [page.path]).catch(() => undefined);
    }
  }

  return json({ ok: true, entry: outcome.entry });
};

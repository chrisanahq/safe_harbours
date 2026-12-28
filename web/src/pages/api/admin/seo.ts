// Save per-page SEO overrides (main-page search title & description) and focus
// phrases in the existing `settings` table (`seo_meta` JSON). Strict read before
// write so a failed read can never wipe other pages' SEO settings.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin';
import { flushPublicPages } from '../../../lib/cache';
import { getSettingsStrict, setSettings } from '../../../lib/content';
import { json } from '../../../lib/json-response';
import { findPage } from '../../../lib/pages';
import { isRecord } from '../../../lib/plain-object';
import { isSeoKind, safeSeoMeta, SEO_META_KEY, updateSeoMeta } from '../../../lib/seo-meta';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  if (!isRecord(payload) || !isSeoKind(payload.kind) || typeof payload.item !== 'string') {
    return json({ ok: false, error: 'Page type and identifier are required.' }, 400);
  }

  let settings: Record<string, string>;
  try {
    settings = await getSettingsStrict();
  } catch (err) {
    console.error('admin/seo: read failed', err);
    return json({ ok: false, error: 'Could not read current SEO settings. Please try again.' }, 500);
  }

  const current = safeSeoMeta(settings[SEO_META_KEY]);
  const updated = updateSeoMeta(current, payload.kind, payload.item, {
    title: payload.title,
    description: payload.description,
    focusPhrase: payload.focusPhrase,
  });
  if (!updated.ok) return json({ ok: false, error: updated.error }, 400);

  try {
    await setSettings({ [SEO_META_KEY]: JSON.stringify(updated.map) });
  } catch (err) {
    console.error('admin/seo: save failed', err);
    return json({ ok: false, error: 'Could not save SEO settings. Please try again.' }, 500);
  }

  // Best-effort edge-cache flush when a fixed main page's live title/description changes.
  if (payload.kind === 'page' && (payload.title !== undefined || payload.description !== undefined)) {
    const page = findPage(payload.item);
    if (page) {
      await flushPublicPages(new URL(request.url).origin, [page.path]).catch(() => undefined);
    }
  }

  return json({ ok: true, entry: updated.entry });
};

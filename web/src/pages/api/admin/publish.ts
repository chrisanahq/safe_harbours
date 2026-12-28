import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../lib/admin';
import { flushItem } from '../../../lib/cache';
import { json } from '../../../lib/json-response';
import { isEditableArea } from '../../../lib/pages';
import { publishDraft } from '../../../lib/publish';

// On-demand: promote the current draft to live. Copies the (page, slot) draft
// over the published version. Nothing reaches the public site until this runs.
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let payload: { page?: string; slot?: string };
  try {
    payload = (await request.json());
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  if (!payload.page || !payload.slot) return json({ ok: false, error: 'page and slot required' }, 400);
  if (!isEditableArea(payload.page, payload.slot)) return json({ ok: false, error: 'Unknown page' }, 400);

  let outcome: Awaited<ReturnType<typeof publishDraft>>;
  try {
    outcome = await publishDraft('page', payload.page, await editorOf(request));
    if (!outcome.ok) return json(outcome, 400);

    // Flush the now-stale public page from the edge cache so visitors see the
    // change without waiting out the TTL.
    await flushItem(new URL(request.url).origin, 'page', payload.page);
  } catch (err) {
    console.error('admin/publish: publish failed', err);
    return json({ ok: false, error: 'Could not publish. Please try again.' }, 500);
  }

  return json({ ok: true, cancelled: outcome.cancelled });
};

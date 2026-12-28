import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../../lib/admin';
import { flushItem } from '../../../../lib/cache';
import { json } from '../../../../lib/json-response';
import { publishDraft } from '../../../../lib/publish';

// On-demand: promote a campaign page's draft to live, then flush its edge-cached
// URL so anonymous visitors see the change without waiting out the cache TTL.
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let payload: { slug?: string };
  try {
    payload = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  const slug = (payload.slug ?? '').trim().toLowerCase();
  if (!slug) return json({ ok: false, error: 'slug required' }, 400);

  let outcome: Awaited<ReturnType<typeof publishDraft>>;
  try {
    outcome = await publishDraft('campaign', slug, await editorOf(request));
    if (!outcome.ok) return json(outcome, 400);
    await flushItem(new URL(request.url).origin, 'campaign', slug);
  } catch (err) {
    console.error('admin/pages/publish: publish failed', err);
    return json({ ok: false, error: 'Could not publish. Please try again.' }, 500);
  }

  return json({ ok: true, cancelled: outcome.cancelled });
};

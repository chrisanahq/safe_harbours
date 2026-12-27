import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../../lib/admin';
import { publishPage } from '../../../../lib/landing-pages';
import { flushPublicPages } from '../../../../lib/cache';
import { json } from '../../../../lib/json-response';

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

  try {
    if (!(await publishPage(slug, await editorOf(request)))) return json({ ok: false, error: 'There is no draft to publish.' }, 400);
    // A job page lives under /careers and is listed on /careers; flush those too
    // (the page may have just become, or stopped being, a job page).
    await flushPublicPages(new URL(request.url).origin, [`/${slug}`, `/careers/${slug}`, '/careers']);
  } catch (err) {
    console.error('admin/pages/publish: publish failed', err);
    return json({ ok: false, error: 'Could not publish. Please try again.' }, 500);
  }

  return json({ ok: true });
};

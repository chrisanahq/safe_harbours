import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../../lib/admin';
import { publishArticle } from '../../../../lib/articles';
import { flushItem } from '../../../../lib/cache';
import { hiddenBy } from '../../../../lib/history';
import { json } from '../../../../lib/json-response';

// Promote an article's draft to published (makes it live on /resources).
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }
  const slug = raw && typeof raw === 'object' && 'slug' in raw && typeof raw.slug === 'string' ? raw.slug : '';
  if (!slug) return json({ ok: false, error: 'Missing slug' }, 400);
  try {
    const hidden = await hiddenBy('article', slug);
    if (hidden) return json({ ok: false, error: `Not published. ${hidden}` }, 400);
    if (!(await publishArticle(slug, await editorOf(request)))) return json({ ok: false, error: 'There is no draft to publish.' }, 400);
    await flushItem(new URL(request.url).origin, 'article', slug);
  } catch (err) {
    console.error('admin/articles/publish: publish failed', err);
    return json({ ok: false, error: 'Could not publish. Please try again.' }, 500);
  }

  return json({ ok: true });
};

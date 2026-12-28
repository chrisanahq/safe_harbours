import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../lib/admin';
import { flushItem } from '../../../lib/cache';
import type { Outcome } from '../../../lib/history';
import { json, readJsonObject, str } from '../../../lib/json-response';
import { beforeOffline, changeAddress, copyItem, takeOffline } from '../../../lib/page-actions';

// "Copy", "Take offline" and "Change the address" (lib/page-actions.ts). GET says
// what taking a page offline would mean, for the question asked first; POST does
// one of them, and answers with the editor to open next.
export const prerender = false;

const isMovable = (v: unknown): v is 'campaign' | 'article' => v === 'campaign' || v === 'article';

export const GET: APIRoute = async ({ request, url }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const kind = url.searchParams.get('kind');
  const item = url.searchParams.get('item') ?? '';
  if (!isMovable(kind) || !item) return json({ ok: false, error: 'kind and item are required' }, 400);
  try {
    const answer = await beforeOffline(kind, item);
    return json(answer, answer.ok ? 200 : 409);
  } catch (err) {
    console.error('admin/page-actions: check failed', err);
    return json({ ok: false, error: 'Could not check what links to this. Please try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const payload = await readJsonObject(request);
  if (!payload) return json({ ok: false, error: 'Invalid JSON' }, 400);
  const { action, kind } = payload;
  const item = str(payload.item);
  try {
    let outcome: Outcome;
    if (action === 'copy' && item && (kind === 'page' || isMovable(kind))) outcome = await copyItem(kind, item, payload);
    else if (action === 'offline' && item && isMovable(kind)) outcome = await takeOffline(kind, item, await editorOf(request), payload);
    else if (action === 'move' && item && isMovable(kind)) outcome = await changeAddress(kind, item, str(payload.to), payload);
    else return json({ ok: false, error: 'Unknown action' }, 400);
    if (!outcome.ok) return json(outcome, 409);
    if (action !== 'copy' && isMovable(kind)) await flushItem(new URL(request.url).origin, kind, item, outcome.item);
    return json({ ok: true, open: `/admin/${kind === 'article' ? 'articles' : 'pages'}/${outcome.item}` });
  } catch (err) {
    console.error('admin/page-actions: change failed', err);
    return json({ ok: false, error: 'That didn’t work, and nothing was changed. Please try again.' }, 500);
  }
};

import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../lib/admin';
import type { Outcome } from '../../../lib/history';
import { json, readJsonObject, str } from '../../../lib/json-response';
import { cancelLater, changeTime, publishLater, useNewer } from '../../../lib/later';
import { isEditableArea } from '../../../lib/pages';

// "Publish later" and what can be done with the copy that waits (lib/later.ts). None of
// this changes the live site: only the time coming does.
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const payload = await readJsonObject(request);
  if (!payload) return json({ ok: false, error: 'Invalid JSON' }, 400);
  const { action, kind } = payload;
  const [item, day, time] = [str(payload.item), str(payload.day), str(payload.time)];
  const id = typeof payload.id === 'number' ? payload.id : 0;
  if (!item || !(kind === 'campaign' || kind === 'article' || (kind === 'page' && isEditableArea(item, 'main')))) return json({ ok: false, error: 'Unknown page' }, 400);
  try {
    let outcome: Outcome;
    if (action === 'set') outcome = await publishLater(kind, item, day, time, await editorOf(request), payload);
    else if (action === 'time') outcome = await changeTime(kind, item, id, day, time);
    else if (action === 'newer') outcome = await useNewer(kind, item, id, await editorOf(request), payload);
    else if (action === 'cancel') outcome = await cancelLater(kind, item, id, await editorOf(request));
    else return json({ ok: false, error: 'Unknown action' }, 400);
    return json(outcome, outcome.ok ? 200 : 409);
  } catch (err) {
    console.error('admin/later: change failed', err);
    return json({ ok: false, error: 'That didn’t work, and nothing was changed. Please try again.' }, 500);
  }
};

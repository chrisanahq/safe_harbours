import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin';
import { saveRedirect, deleteRedirect, livePageAt, wouldCreateCycle } from '../../../lib/redirects';
import { readRedirectInput } from '../../../lib/redirect-target';
import { json, readJsonObject } from '../../../lib/json-response';

// On-demand write API for DB-driven redirects. POST adds/updates a redirect;
// DELETE removes one, by its source exactly as stored. What may be saved is
// decided in one place, lib/redirect-target.ts (an allow-list, NOT sanitizeUrl,
// so the admin can't become an open redirect); loops are refused at write time,
// and no D1 write throws uncaught.
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const payload = await readJsonObject(request);
  if (!payload) return json({ ok: false, error: 'Invalid JSON' }, 400);

  // One place decides what may be saved and in what form (lib/redirect-target.ts).
  const input = readRedirectInput(payload.from, payload.to);
  if (!input.ok) return json({ ok: false, error: input.error }, 400);
  const { from, to } = input;
  const status = payload.status === 302 ? 302 : 301;

  try {
    const live = await livePageAt(from);
    if (live) return json({ ok: false, error: `“${live}” is live at that address, and a redirect would hide it. Take it offline or change its address first.` }, 400);
    if (await wouldCreateCycle(from, to)) {
      return json({ ok: false, error: 'That would create a redirect loop. Point it at a page that isn’t itself redirected.' }, 400);
    }
    await saveRedirect(from, to, status);
  } catch (err) {
    console.error('admin/redirects: save failed', err);
    return json({ ok: false, error: 'Could not save the redirect. Please try again.' }, 500);
  }

  return json({ ok: true, from, to, status });
};

export const DELETE: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const payload = await readJsonObject(request);
  if (!payload) return json({ ok: false, error: 'Invalid JSON' }, 400);
  // The source exactly as stored: the list sends back what it was given.
  const from = typeof payload.from === 'string' ? payload.from : '';
  if (from === '') return json({ ok: false, error: 'from required' }, 400);

  try {
    if (!(await deleteRedirect(from))) {
      return json({ ok: false, error: 'That redirect was not found. Reload the page to see the current list.' }, 404);
    }
  } catch (err) {
    console.error('admin/redirects: delete failed', err);
    return json({ ok: false, error: 'Could not delete the redirect. Please try again.' }, 500);
  }

  return json({ ok: true });
};

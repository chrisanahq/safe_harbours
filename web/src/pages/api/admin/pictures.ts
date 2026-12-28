import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin';
import { json } from '../../../lib/json-response';
import { deletePicture, describePicture, listPictures, usesOf } from '../../../lib/pictures';

// The picture library, for the "Choose a picture" window (public/assets/pictures.js):
// GET lists every picture, or with ?uses=<address> says where one is used; POST keeps
// the words describing one; DELETE removes an uploaded one that is not in use.
export const prerender = false;

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

async function read(request: Request): Promise<Record<string, unknown> | null> {
  try {
    const raw: unknown = await request.json();
    return typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export const GET: APIRoute = async ({ request, url }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const uses = url.searchParams.get('uses');
  try {
    return json(uses === null ? { ok: true, pictures: await listPictures() } : { ok: true, ...(await usesOf(uses)) });
  } catch (err) {
    console.error('admin/pictures: read failed', err);
    return json({ ok: false, error: 'Your pictures could not be loaded. Please try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const raw = await read(request);
  if (!raw) return json({ ok: false, error: 'Invalid JSON' }, 400);
  try {
    if (!(await describePicture(str(raw.src), str(raw.alt)))) return json({ ok: false, error: 'That picture is no longer here.' }, 404);
    return json({ ok: true });
  } catch (err) {
    console.error('admin/pictures: describing failed', err);
    return json({ ok: false, error: 'The description could not be saved. Please try again.' }, 500);
  }
};

export const DELETE: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const raw = await read(request);
  if (!raw) return json({ ok: false, error: 'Invalid JSON' }, 400);
  try {
    const done = await deletePicture(str(raw.src));
    return json(done, done.ok ? 200 : 409);
  } catch (err) {
    console.error('admin/pictures: delete failed', err);
    return json({ ok: false, error: 'The picture could not be deleted. Please try again.' }, 500);
  }
};

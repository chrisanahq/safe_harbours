import type { APIRoute } from 'astro';
import { editorOf, isAuthed } from '../../../lib/admin';
import { bringBack, discardDraft, restoreVersion, type Outcome } from '../../../lib/history';
import { json, readJsonObject } from '../../../lib/json-response';
import { listVersions, type ItemKind } from '../../../lib/versions';

// Old versions of one page or article: GET lists them; POST puts one back as the
// draft, throws the draft away, or brings back something deleted. Nothing here
// changes the live site (lib/history.ts).
export const prerender = false;

const isKind = (v: unknown): v is ItemKind => v === 'page' || v === 'campaign' || v === 'article';

export const GET: APIRoute = async ({ request, url }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const kind = url.searchParams.get('kind');
  const item = url.searchParams.get('item') ?? '';
  if (!isKind(kind) || !item) return json({ ok: false, error: 'kind and item are required' }, 400);
  try {
    const versions = await listVersions(kind, item);
    if (!versions) return json({ ok: false, error: 'Old versions are not switched on yet: the database still needs its new table.' }, 503);
    return json({ ok: true, versions });
  } catch (err) {
    console.error('admin/versions: list failed', err);
    return json({ ok: false, error: 'Could not load the old versions. Please try again.' }, 500);
  }
};

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);
  const payload = await readJsonObject(request);
  if (!payload) return json({ ok: false, error: 'Invalid JSON' }, 400);
  const { action, kind, item } = payload;
  const id = typeof payload.id === 'number' && Number.isInteger(payload.id) ? payload.id : 0;
  try {
    const by = await editorOf(request);
    let outcome: Outcome;
    if (action === 'restore' && id) outcome = await restoreVersion(id, by, payload);
    else if (action === 'bring-back' && id) outcome = await bringBack(id);
    else if (action === 'discard' && isKind(kind) && typeof item === 'string' && item) outcome = await discardDraft(kind, item, by, payload);
    else return json({ ok: false, error: 'Unknown action' }, 400);
    return json(outcome, outcome.ok ? 200 : 409);
  } catch (err) {
    console.error('admin/versions: change failed', err);
    return json({ ok: false, error: 'That didn’t work, and nothing was changed. Please try again.' }, 500);
  }
};

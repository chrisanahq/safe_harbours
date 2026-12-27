import type { APIRoute } from 'astro';
import { isAuthed } from '../../../lib/admin';
import { getBlocksStrict, replaceBlocks } from '../../../lib/content';
import { changedElsewhere, currentStamp, newStamp } from '../../../lib/history';
import { cleanBlocks, storedValues } from '../../../lib/blocks';
import { isEditableArea } from '../../../lib/pages';
import { json } from '../../../lib/json-response';

// On-demand: save the content blocks for one (page, slot). The admin posts the
// blocks as JSON in their on-screen (drag-ordered) order; positions are derived
// from the array index in replaceBlocks().
export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let payload: { page?: string; slot?: string; blocks?: unknown; base?: unknown; mine?: unknown; saveId?: unknown };
  try {
    payload = (await request.json());
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const { page, slot, blocks } = payload;
  if (!page || !slot || !Array.isArray(blocks)) {
    return json({ ok: false, error: 'page, slot and blocks[] are required' }, 400);
  }
  if (!isEditableArea(page, slot)) {
    return json({ ok: false, error: 'Unknown page' }, 400);
  }

  // Autosave always writes the DRAFT — never the live site.
  let notes: string[];
  let base: string;
  try {
    const changed = await changedElsewhere('page', page, payload);
    if (changed) return json({ ok: false, error: changed }, 409);
    // What the page already stores, so untouched fields are kept exactly and
    // only changed ones are cleaned. If this read fails the save is refused:
    // cleaning against "nothing stored" would strip layout the editor never showed.
    const [draft, published] = await Promise.all([getBlocksStrict(page, slot, 'draft'), getBlocksStrict(page, slot, 'published')]);
    const cleaned = cleanBlocks(blocks, storedValues([...draft, ...published]));
    if (!cleaned.ok) return json({ ok: false, error: cleaned.error }, 400);
    base = newStamp(payload.saveId);
    await replaceBlocks(page, slot, cleaned.blocks, base);
    // With every section removed there is no draft row to hold the stamp.
    if (!cleaned.blocks.length) base = await currentStamp('page', page);
    notes = cleaned.notes;
  } catch (err) {
    console.error('admin/blocks: save failed', err);
    return json({ ok: false, error: 'Could not save your changes. Please try again.' }, 500);
  }

  return json({ ok: true, count: blocks.length, notes, base });
};

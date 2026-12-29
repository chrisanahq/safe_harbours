// What Claude should know about Safe Harbours (lib/ai-notes.ts).
//   { add: 'Our office is …' }          one more line: "Remember it" in an editor
//   { text: '…', was: ['…', …] }        the whole list, from /admin/settings. `was` holds what
//                                       that screen last knew to be stored (and what it sent
//                                       since without an answer): when it is something else by
//                                       now, the list isn't written over (409).
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../../lib/admin';
import { AI_NOTES_KEY, cleanNotes, DEFAULT_AI_NOTES, withNote } from '../../../../lib/ai-notes';
import { changeSetting } from '../../../../lib/content';
import { json, readJsonObject } from '../../../../lib/json-response';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const raw = await readJsonObject(request);
  const adding = typeof raw?.add === 'string' && raw.add.trim() !== '';
  // As it was typed: compared the way it would be kept.
  const was = (Array.isArray(raw?.was) ? raw.was : []).map((w) => (typeof w === 'string' ? cleanNotes(w) : null)).flatMap((w) => (w?.ok ? w.notes : []));
  if (!raw || (!adding && typeof raw.text !== 'string')) return json({ ok: false, error: 'Nothing to keep was sent.' }, 400);

  let problem = '';
  try {
    const notes = await changeSetting(AI_NOTES_KEY, (stored) => {
      problem = '';
      const now = stored ?? DEFAULT_AI_NOTES;
      if (!adding && !was.includes(now)) {
        problem = 'changed';
        return null;
      }
      const next = cleanNotes(adding ? withNote(now, (raw.add as string).replace(/\s+/g, ' ')) : (raw.text as string));
      if (next.ok) return next.notes;
      problem = next.error;
      return null;
    });
    if (problem === 'changed') return json({ ok: false, error: 'Claude’s list was changed somewhere else, so yours isn’t saved. Copy what you typed, then reload this page.' }, 409);
    if (problem) return json({ ok: false, error: problem }, 400);
    return json({ ok: true, notes });
  } catch (err) {
    console.error('admin/seo/ai-notes: save failed', err);
    return json({ ok: false, error: 'Claude’s list couldn’t be saved. Please try again.' }, 500);
  }
};

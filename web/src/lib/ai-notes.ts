// What Claude should know about Safe Harbours when it suggests edits: facts and rules, one
// on each line, kept in the `settings` table. An editor changes the list in /admin/settings,
// and adds to it with "Remember it" after a comment on an edit.
//
// Pure: no cloudflare:workers imports. The writes are in lib/content.ts (changeSetting).
import { cleanPlainText } from './seo-meta';

/** Where the list is kept in the `settings` table. */
export const AI_NOTES_KEY = 'ai_notes';

export const MAX_NOTE = 400;
export const MAX_NOTES = 60;

/** The list until someone changes it (owner, 2026-12-29). */
export const DEFAULT_AI_NOTES = [
  'Our office is in Hamilton, but we aren’t limited to Hamilton. Say “Ontario” unless a page is about one place.',
  'We work with foster families in many parts of Ontario: Hamilton, Halton, Niagara, Toronto, Peel, Brant, Waterloo, Durham, Windsor, Sarnia, London, Kawartha Lakes and Simcoe.',
].join('\n');

/** The list as it counts now. An empty one is a choice. */
export const notesIn = (settings: Record<string, string>): string => settings[AI_NOTES_KEY] ?? DEFAULT_AI_NOTES;

/** The list in its box: an empty line between two notes shows where one ends. */
export const notesToEdit = (settings: Record<string, string>): string => notesIn(settings).replaceAll('\n', '\n\n');

/** A list as typed, one clean line for each note. An error says why it can't be kept: nothing is cut off. */
export function cleanNotes(typed: string): { ok: true; notes: string } | { ok: false; error: string } {
  const lines = typed.split(/\r\n?|\n/).map((l) => cleanPlainText(l, 5000)).filter(Boolean);
  if (lines.length > MAX_NOTES) return { ok: false, error: `Claude’s list can have ${MAX_NOTES} lines at most. Take some out first.` };
  const long = lines.find((l) => l.length > MAX_NOTE);
  if (long) return { ok: false, error: `A line for Claude can have ${MAX_NOTE} characters at most. Shorten the one that starts with “${long.slice(0, 40)}…”.` };
  return { ok: true, notes: lines.join('\n') };
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase().replace(/[.\s]+$/, '') === b.trim().toLowerCase().replace(/[.\s]+$/, '');
export const holdsNote = (notes: string, note: string): boolean => notes.split('\n').some((l) => same(l, note));
export const withNote = (notes: string, note: string): string => (holdsNote(notes, note) ? notes : [notes, note].filter(Boolean).join('\n'));

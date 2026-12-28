// "Publish later": a copy of what is ready is kept with a time (lib/versions.ts), and goes
// live by itself once that time has come. Changes made after it was kept stay in the draft.
//
// There is no timer. Visits to the site make it look, at most once a minute and without
// keeping the visitor waiting (src/middleware.ts), and so does opening an editor or a list
// in the admin. With no visit nobody sees that it is late, and the next one puts it right.
import { waitUntil } from 'cloudflare:workers';
import { flushItem } from './cache';
import { orgMoment, orgWords } from './dates';
import { db, requireDb } from './db';
import { changedElsewhere, hiddenBy, no, readItem, same, type Outcome, type Seen } from './history';
import { publishCopy } from './publish';
import { changeDue, dropWaiting, isNoLongerWaiting, listWaiting, onlyIfWaiting, readWaiting, waitStatements, type ItemKind, type Waiting } from './versions';

/** How far ahead a time may be, in days. Its weekday and day are shown without the year. */
export const MAX_DAYS_AHEAD = 360;

const NOT_WAITING = 'This is no longer waiting: it has gone live, or someone else changed or cancelled it. Reload the page to see the latest.';

// ---------------------------------------------------------------------------
// What an editor does
// ---------------------------------------------------------------------------

/** The time an editor picked, in Ontario, as the table keeps it; or why it can't be used. */
function dueAt(day: string, time: string): { due: string } | { error: string } {
  const at = orgMoment(day, time);
  if (!at) return { error: 'Choose a day and a time.' };
  if (at.getTime() <= Date.now()) return { error: 'That time has passed. Choose a later one, or publish it now.' };
  if (at.getTime() > Date.now() + MAX_DAYS_AHEAD * 24 * 60 * 60_000) return { error: 'Choose a day less than a year from now.' };
  return { due: at.toISOString() };
}

/** Keep the draft as it is now until a time, in place of a copy that waited. */
async function keepUntil(due: string, kind: ItemKind, item: string, by: string, seen: Seen): Promise<Outcome> {
  const changed = await changedElsewhere(kind, item, seen);
  if (changed) return no(changed);
  const hidden = kind === 'page' ? null : await hiddenBy(kind, item);
  if (hidden) return no(hidden);
  const { draft, live } = await readItem(kind, item);
  if (!draft || same(draft, live)) return no('There is nothing new to publish.');
  await requireDb().batch(waitStatements({ kind, item, ...draft, by }, due));
  return { ok: true, item };
}

/** Publish what the editor sees now at a time they pick. */
export async function publishLater(kind: ItemKind, item: string, day: string, time: string, by: string, seen: Seen = {}): Promise<Outcome> {
  const at = dueAt(day, time);
  if ('error' in at) return no(at.error);
  // Only from an editor that was opened before the time was picked: the others show it.
  if (await waitingOf(kind, item)) return no('A time was already picked for this. Reload the page to see it.');
  return keepUntil(at.due, kind, item, by, seen);
}

const waitingOf = async (kind: ItemKind, item: string) => (await listWaiting()).find((w) => w.kind === kind && w.item === item);

/** Let what the editor sees now wait, in place of the copy that waits, for the same time. */
export async function useNewer(kind: ItemKind, item: string, id: number, by: string, seen: Seen = {}): Promise<Outcome> {
  const waiting = await waitingOf(kind, item);
  return waiting?.id === id ? keepUntil(waiting.due, kind, item, by, seen) : no(NOT_WAITING);
}

/** Give the copy that waits another time. It stays as it is. */
export async function changeTime(kind: ItemKind, item: string, id: number, day: string, time: string): Promise<Outcome> {
  const at = dueAt(day, time);
  if ('error' in at) return no(at.error);
  return (await changeDue({ id, kind, item }, at.due)) ? { ok: true, item } : no(NOT_WAITING);
}

/** Don't publish it after all. The draft stays as it is. */
export async function cancelLater(kind: ItemKind, item: string, id: number, by: string): Promise<Outcome> {
  const [waiting, { draft, live }] = await Promise.all([waitingOf(kind, item), readItem(kind, item)]);
  if (waiting?.id !== id) return no(NOT_WAITING);
  const deleted = (await requireDb().batch(dropWaiting(kind, item, (draft ?? live)?.body, by))).at(-1);
  return deleted?.meta.changes ? { ok: true, item } : no(NOT_WAITING); // it went live just now
}

// ---------------------------------------------------------------------------
// When its time has come
// ---------------------------------------------------------------------------

const isDue = (w: Waiting) => Date.parse(w.due) <= Date.now();

/** Put a waiting copy live, once. Fine too when it no longer waits: someone was first, or cancelled it. */
async function publishWaiting(w: Waiting, origin: string): Promise<Outcome> {
  const copy = await readWaiting(w);
  if (!copy) return { ok: true, item: w.item };
  try {
    const outcome = await publishCopy(w.kind, w.item, { title: copy.title, body: JSON.parse(copy.body) as unknown }, copy.by, [onlyIfWaiting(w, copy.body)]);
    if (outcome.ok) await flushItem(origin, w.kind, w.item);
    return outcome;
  } catch (err) {
    if (isNoLongerWaiting(err)) return { ok: true, item: w.item };
    throw err;
  }
}

/** Publish everything whose time has come. One that can't be stays, for the next look. Answers with when the next is due. */
export async function publishDue(origin: string): Promise<string | undefined> {
  const waiting = await listWaiting();
  for (const w of waiting.filter(isDue)) {
    try {
      const outcome = await publishWaiting(w, origin);
      if (!outcome.ok) console.error('later: not published', w.kind, w.item, outcome.error);
    } catch (err) {
      console.error('later: publish failed', w.kind, w.item, err);
    }
  }
  return waiting.find((w) => !isDue(w))?.due;
}

const LOOK_EVERY_MS = 60_000;
let nextLook = 0;

/** On a visit: see whether anything is due, without keeping the visitor waiting for it. Never fails the visit. */
export function lookForDue(origin: string): void {
  if (Date.now() < nextLook || !db()) return;
  nextLook = Date.now() + LOOK_EVERY_MS;
  waitUntil(
    publishDue(origin)
      .then((next) => { if (next) nextLook = Math.min(nextLook, Date.parse(next)); })
      .catch((err: unknown) => { console.error('later: could not look', err); }),
  );
}

// ---------------------------------------------------------------------------
// What the admin shows
// ---------------------------------------------------------------------------

export interface ForEditor {
  id: number;
  due: string;
  /** Its time in words, in Ontario. */
  when: string;
  /** Why it isn't live though its time has come, or null. */
  late: string | null;
}

/** What waits to go live of one page or article, for its editor. If its time has come it is published first. Throws on a failed read. */
export async function waitingFor(kind: ItemKind, item: string, origin: string): Promise<ForEditor | null> {
  let waiting = await waitingOf(kind, item);
  let late: string | null = null;
  if (waiting && isDue(waiting)) {
    late = await publishWaiting(waiting, origin).then(
      (r) => (r.ok ? null : r.error),
      (err: unknown) => { console.error('later: publish failed', kind, item, err); return 'The site keeps trying.'; },
    );
    waiting = await waitingOf(kind, item);
  }
  return waiting ? { id: waiting.id, due: waiting.due, when: orgWords(new Date(waiting.due)), late } : null;
}

/** What waits to go live, for the lists: a few words for each page or article, by kind and name. Publishes what is due first. Throws on a failed read. */
export async function waitingLabels(origin: string): Promise<(kind: ItemKind, item: string) => string | undefined> {
  await publishDue(origin);
  const labels = new Map((await listWaiting()).map((w) => [`${w.kind}/${w.item}`, `${isDue(w) ? 'Late: was due' : 'Goes live'} ${orgWords(new Date(w.due), { weekday: false })}`]));
  return (kind, item) => labels.get(`${kind}/${item}`);
}

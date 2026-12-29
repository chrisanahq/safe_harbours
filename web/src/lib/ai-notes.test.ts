import type { APIContext } from 'astro';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { POST } from '../pages/api/admin/seo/ai-notes';
import { AI_NOTES_KEY, cleanNotes, DEFAULT_AI_NOTES, notesIn, notesToEdit, withNote } from './ai-notes';
import { changeSetting, getSettingsStrict, setSettings } from './content';

describe('Claude’s list', () => {
  it('is one clean line for each note, and never cut off', () => {
    expect(cleanNotes('  One.\r\n\n<b>Two</b>  two.\n ')).toEqual({ ok: true, notes: 'One.\nTwo two.' });
    expect(cleanNotes('')).toEqual({ ok: true, notes: '' });
    expect(cleanNotes('x'.repeat(401))).toMatchObject({ ok: false, error: expect.stringContaining('400 characters') as string });
    expect(cleanNotes('x\n'.repeat(61))).toMatchObject({ ok: false, error: expect.stringContaining('60 lines') as string });
  });

  it('starts with what the owner said, until it is changed, also to nothing', () => {
    expect(notesIn({})).toBe(DEFAULT_AI_NOTES);
    expect(cleanNotes(DEFAULT_AI_NOTES)).toEqual({ ok: true, notes: DEFAULT_AI_NOTES });
    expect(notesIn({ [AI_NOTES_KEY]: '' })).toBe('');
    expect(notesToEdit({ [AI_NOTES_KEY]: 'One.\nTwo.' })).toBe('One.\n\nTwo.');
    expect(cleanNotes(notesToEdit({}))).toEqual({ ok: true, notes: DEFAULT_AI_NOTES });
  });

  it('holds a note once', () => {
    expect(withNote('Our office is in Hamilton.', 'our office is in Hamilton')).toBe('Our office is in Hamilton.');
    expect(withNote('', 'A.')).toBe('A.');
  });
});

describe('keeping it', () => {
  beforeEach(() => { Object.assign(env, { DB: testDb().d1, ADMIN_TOKEN: 'pw' }); });
  afterEach(() => { for (const k of ['DB', 'ADMIN_TOKEN']) Reflect.deleteProperty(env, k); });
  const post = async (body: unknown, signedIn = true) => {
    const request = new Request('https://x.example/api', { method: 'POST', headers: signedIn ? { cookie: 'sh_admin=pw' } : {}, body: JSON.stringify(body) });
    const res = await POST({ request } as APIContext);
    return { status: res.status, ...await res.json<Record<string, unknown>>() };
  };
  const stored = async () => (await getSettingsStrict())[AI_NOTES_KEY];

  it('adds a line to what is there, the first time to the starting list', async () => {
    expect((await post({ add: 'Say “children and youth”.' }, false)).status).toBe(401);
    expect(await stored()).toBeUndefined();
    expect(await post({ add: 'Say\n“children and youth”.' })).toMatchObject({ status: 200, notes: `${DEFAULT_AI_NOTES}\nSay “children and youth”.` });
    await post({ add: 'Say “children and youth”' });
    expect(await stored()).toBe(`${DEFAULT_AI_NOTES}\nSay “children and youth”.`);
  });

  it('writes the whole list only over the one the screen knew', async () => {
    expect(await post({ text: 'Mine.', was: ['Something else'] })).toMatchObject({ status: 409, ok: false });
    expect(await post({ text: 'Mine.\n', was: [DEFAULT_AI_NOTES] })).toMatchObject({ status: 200, notes: 'Mine.' });
    await post({ add: 'Remembered meanwhile.' });
    expect(await post({ text: 'Mine, changed.', was: ['Mine.'] })).toMatchObject({ status: 409 });
    expect(await stored()).toBe('Mine.\nRemembered meanwhile.');
    // One that was sent before, without an answer, but was kept: `was` has it as it was typed.
    expect(await post({ text: 'Newest.', was: [7, 'Older', ' Mine.\n\nRemembered meanwhile.\n'] })).toMatchObject({ status: 200 });
    expect(await post({ text: '', was: ['Newest.'] })).toMatchObject({ status: 200, notes: '' });
    expect(await stored()).toBe('');
  });

  it('refuses what is no list, or too long, and says so when it can’t be saved', async () => {
    for (const bad of [{}, { add: ' ' }, { text: 7 }]) expect((await post(bad)).status).toBe(400);
    expect(await post({ add: 'x'.repeat(401) })).toMatchObject({ status: 400, error: expect.stringContaining('400') as string });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    Reflect.deleteProperty(env, 'DB');
    expect((await post({ add: 'x' })).status).toBe(500);
  });

  it('loses neither of two changes at the same moment', async () => {
    await setSettings({ [AI_NOTES_KEY]: 'One.' });
    await Promise.all(['Two.', 'Three.'].map((n) => changeSetting(AI_NOTES_KEY, (now) => withNote(now ?? '', n))));
    expect((await stored()).split('\n').sort()).toEqual(['One.', 'Three.', 'Two.']);
  });
});

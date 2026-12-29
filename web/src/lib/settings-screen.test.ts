// Runs the real Settings screen with its own script, against a server that answers when
// told to: what is stored has to be what the screen says is saved, also when picks and
// answers cross.
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { openPage } from '../../test/dom';
import { AI_MODEL_KEY } from './ai-models';
import { setSettings } from './content';
import { FORMS } from './form-conversions';
import { readWeb } from './seed-rows';

type Component = Parameters<AstroContainer['renderToResponse']>[0];
const screens = import.meta.glob<Component>('../pages/admin/settings.astro', { import: 'default' });

const MODELS = ['model-a', 'model-b', 'model-c'].map((id, i) => ({ id, name: id.toUpperCase(), newest: i < 2 }));
interface Answer { ok: boolean; [field: string]: unknown }
interface Save { sent: Record<string, unknown>; answer: (a?: Answer) => void }

let page: ReturnType<typeof openPage> | undefined;
beforeEach(() => {
  Object.assign(env, { DB: testDb().d1, ADMIN_TOKEN: 'pw', ANTHROPIC_API_KEY: 'sk-ant-test' });
});
afterEach(() => {
  page?.close();
  for (const k of ['DB', 'ADMIN_TOKEN', 'ANTHROPIC_API_KEY']) Reflect.deleteProperty(env, k);
});

/** The screen, opened with `stored` as the model. `lists` are Anthropic's answers, one for each time it is asked. */
async function openSettings(stored = 'model-c', lists: Answer[] = [{ ok: true, models: MODELS }]) {
  await setSettings({ [AI_MODEL_KEY]: stored });
  const res = await (await AstroContainer.create()).renderToResponse(await screens['../pages/admin/settings.astro'](), {
    request: new Request('https://x.example/admin/settings', { headers: { cookie: 'sh_admin=pw' } }),
  });
  const html = (await res.text()).replace(/<script src="\/assets\/admin-request\.js"[^>]*><\/script>/, () => `<script>${readWeb('public/assets/admin-request.js')}</script>`);
  const saves: Save[] = [];
  const server = { model: stored };
  const reply = (body: Answer) => ({ ok: body.ok, status: body.ok ? 200 : 502, json: () => Promise.resolve(body) });
  const win = openPage(html, (w) => {
    Object.assign(w, {
      fetch: (url: string, init: { body: string }) => {
        if (url.endsWith('/ai-models')) return Promise.resolve(reply(lists.shift() ?? { ok: false }));
        const sent = JSON.parse(init.body) as Record<string, unknown>;
        return new Promise((resolve) => {
          saves.push({ sent, answer: (a = { ok: true }) => {
            if (a.ok && typeof sent[AI_MODEL_KEY] === 'string') server.model = sent[AI_MODEL_KEY];
            resolve(reply(a));
          } });
        });
      },
    });
  });
  page = win;
  const get = (id: string) => {
    const el = win.document.getElementById(id);
    if (!el) throw new Error(`The screen has no #${id}.`);
    return el;
  };
  const menu = win.document.querySelector('select');
  if (!menu) throw new Error('The screen has no model menu.');
  await vi.waitFor(() => { expect(win.document.getElementById('ai-note')?.textContent !== '' || !menu.disabled).toBe(true); });
  return {
    win, saves, server, menu, get,
    pick: (id: string) => { menu.value = id; menu.dispatchEvent(new win.Event('change', { bubbles: true })); },
    type: (id: string, value: string) => { const el = get(id); Object.assign(el, { value }); el.dispatchEvent(new win.Event('input', { bubbles: true })); },
    says: () => get('save').textContent,
    /** Wait until this many saves were sent. */
    sent: (n: number) => vi.waitFor(() => { expect(saves).toHaveLength(n); }, { timeout: 2000 }),
    pause: (ms: number) => new Promise((r) => { setTimeout(r, ms); }),
  };
}

describe('the Settings screen', () => {
  it('names each group of boxes for a screen reader', async () => {
    const { win } = await openSettings();
    const names = [...win.document.querySelectorAll('[role="group"]')].map((g) => win.document.getElementById(g.getAttribute('aria-labelledby') ?? '')?.textContent);
    expect(names).toEqual(FORMS.map((f) => f.label));
  });

  it('sends one save at a time, so the last pick is the one that is kept', async () => {
    const s = await openSettings();
    s.pick('model-a');
    await s.sent(1);
    s.pick('model-b');
    await s.pause(400);
    expect(s.saves).toHaveLength(1); // the second waits for the first
    s.saves[0].answer();
    await s.sent(2);
    expect(s.says()).not.toBe('All changes saved');
    s.saves[1].answer();
    await vi.waitFor(() => { expect(s.says()).toBe('All changes saved'); });
    expect(s.server.model).toBe('model-b');
  });

  it('sends one save for models passed over with the arrow keys', async () => {
    const s = await openSettings();
    for (const id of ['model-b', 'model-a', 'model-b']) s.pick(id);
    await s.sent(1);
    s.saves[0].answer();
    await s.pause(400);
    expect(s.saves.map((x) => x.sent[AI_MODEL_KEY])).toEqual(['model-b']);
  });

  it('keeps a pick that could not be saved, says so, and sends it with the next save', async () => {
    const s = await openSettings();
    s.pick('model-a');
    await s.sent(1);
    s.pick('model-b');
    await s.pause(350);
    s.pick('model-a'); // back to the first: the save that runs doesn't cover it
    await s.pause(350);
    s.saves[0].answer();
    await s.sent(2);
    s.saves[1].answer({ ok: false, error: 'No luck.' });
    await vi.waitFor(() => { expect([s.says(), s.get('err').textContent]).toEqual(['Unsaved changes', 'No luck.']); });
    s.type('ga4', 'G-ABCDEFGHIJ');
    await s.sent(3);
    expect(s.saves[2].sent).toMatchObject({ [AI_MODEL_KEY]: 'model-a', ga4_id: 'G-ABCDEFGHIJ' });
    s.saves[2].answer();
    await vi.waitFor(() => { expect([s.says(), s.get('err').hidden]).toEqual(['All changes saved', true]); });
    s.type('ga4', '');
    await s.sent(4);
    expect(s.saves[3].sent).not.toHaveProperty(AI_MODEL_KEY); // nothing picked since
  });

  it('does not say "saved" while something typed during a save still waits', async () => {
    const s = await openSettings();
    s.type('ga4', 'G-ABCDEFGHIJ');
    await s.sent(1);
    s.type('gtm', 'GTM-ABCDEFG');
    s.saves[0].answer();
    await s.pause(50);
    expect(s.says()).toBe('Unsaved changes');
    await s.sent(2);
    expect(s.saves[1].sent).toMatchObject({ gtm_id: 'GTM-ABCDEFG' });
  });

  it('tries the list again, and hands the keyboard to the menu when it is there', async () => {
    const s = await openSettings('model-old', [{ ok: false, error: 'No list.' }, { ok: false, error: 'No list.' }, { ok: true, models: MODELS }]);
    const again = s.get('ai-again');
    expect([s.menu.disabled, s.menu.value, again.hidden]).toEqual([true, 'model-old', false]);
    again.focus();
    again.click();
    await vi.waitFor(() => { expect(s.get('ai-note').textContent).toContain('No list.'); });
    expect(s.win.document.activeElement).toBe(again);
    again.click();
    await vi.waitFor(() => { expect(s.menu.disabled).toBe(false); });
    expect([s.win.document.activeElement, again.hidden, s.get('ai-note').textContent]).toEqual([s.menu, true, 'The list is loaded.']);
    expect([...s.menu.options].map((o) => o.textContent)).toEqual(['model-old (no longer offered)', 'MODEL-A', 'MODEL-B', 'MODEL-C']);
    expect(s.menu.value).toBe('model-old');
  });

  it('saves Claude’s list only when it was changed here, over the one it knew', async () => {
    const s = await openSettings();
    const start = (s.get('ai-notes') as HTMLTextAreaElement).value;
    expect(start).toContain('Our office is in Hamilton');
    s.type('ga4', 'G-ABCDEFGHIJ');
    await s.sent(1);
    s.saves[0].answer();
    await vi.waitFor(() => { expect(s.says()).toBe('All changes saved'); });
    expect(s.saves).toHaveLength(1); // nothing about the list

    // And nothing else than the list: the other boxes may have been changed in another tab.
    s.type('ai-notes', 'Mine.\n\n');
    await s.sent(2);
    expect(s.saves[1].sent).toEqual({ text: 'Mine.\n\n', was: [start] });
    expect(s.says()).not.toBe('All changes saved');
    s.saves[1].answer({ ok: true, notes: 'Mine.' });
    await vi.waitFor(() => { expect(s.says()).toBe('All changes saved'); });

    // Both, one after the other. What didn't arrive goes again with the next save.
    s.type('ga4', 'G-KLMNOPQRST');
    s.type('ai-notes', 'Mine, more.');
    await s.sent(3);
    s.saves[2].answer({ ok: false, error: 'No.' });
    await s.sent(4);
    s.saves[3].answer({ ok: true, notes: 'Mine, more.' });
    await vi.waitFor(() => { expect([s.says(), s.get('err').textContent]).toEqual(['Unsaved changes', 'No.']); });
    s.type('ai-notes', 'Mine, most.');
    await s.sent(5);
    expect(s.saves[4].sent).toMatchObject({ ga4_id: 'G-KLMNOPQRST' });
    s.saves[4].answer();
    await s.sent(6);
    expect(s.saves[5].sent).toEqual({ text: 'Mine, most.', was: ['Mine, more.'] });
    s.saves[5].answer({ ok: false, error: 'Claude’s list was changed somewhere else.' });
    await vi.waitFor(() => { expect([s.says(), s.get('err').textContent]).toEqual(['Unsaved changes', 'Claude’s list was changed somewhere else.']); });
    expect((s.get('ai-notes') as HTMLTextAreaElement).value).toBe('Mine, most.'); // still there to copy
  });
});

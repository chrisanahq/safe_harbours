// @vitest-environment jsdom
//
// Runs the real shared save code of the admin editors
// (public/assets/editor-save.js) and checks that nothing typed is lost.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readWeb } from './seed-rows';

const source = readWeb('public/assets/admin-request.js') + readWeb('public/assets/editor-save.js');

interface Editor { changed: (o?: { reload?: boolean }) => void; flush: () => Promise<boolean>; redraw: () => void }
type Answer = Partial<Response> | Error;
const ok = (data: object = {}): Answer => ({ status: 200, json: () => Promise.resolve({ ok: true, ...data }) });

interface Sent { text: string; base?: string; saveId: string; mine: string[] }
const sent = (call: { body: string }) => JSON.parse(call.body) as Sent;
const said = (call: { body: string }) => sent(call).text;

/** The editor's page, with every request held until the test answers it. */
function start(base?: string, more: object = {}, src = '') {
  document.body.innerHTML = `
    <a id="back" href="/admin">Back</a><span id="save"></span>
    <div id="errbar" hidden><span id="errmsg"></span><button id="retry"></button></div>
    <button id="publish"></button><button id="publish-later" disabled></button><p id="livenote"></p><iframe id="preview" ${src && `src="${src}"`}></iframe>`;
  const calls: { url: string; body: string; keepalive?: boolean; answer: (a: Answer) => Promise<void> }[] = [];
  vi.stubGlobal('fetch', (url: string, init: { body: string; keepalive?: boolean }) => new Promise((resolve, reject) => {
    calls.push({
      url, body: init.body, keepalive: init.keepalive,
      answer: async (a) => { if (a instanceof Error) reject(a); else resolve(a); await vi.advanceTimersByTimeAsync(0); },
    });
  }));
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped editor script under test
  (new Function(source) as () => void)();
  let text = '';
  const make = (window as unknown as { shEditor: (o: object) => Editor }).shEditor;
  const editor = make({ noun: 'page', delay: 700, base, save: { url: '/save', body: () => ({ text }) }, publish: { url: '/publish', body: () => ({}) }, ...more });
  const type = (t: string) => { text = t; editor.changed(); };
  const shown = (id: string) => document.getElementById(id)?.textContent ?? '';
  const isHidden = (id: string) => document.getElementById(id)?.hidden;
  const publish = document.getElementById('publish') as HTMLButtonElement;
  return { calls, type, shown, isHidden, publish, editor };
}

// Listeners on the window and document outlive a test's page, so each test gets its own.
let added: [EventTarget, string, EventListenerOrEventListenerObject][] = [];
beforeEach(() => {
  for (const [target, name, fn] of added) target.removeEventListener(name, fn);
  added = [];
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useFakeTimers();
  for (const target of [window, document]) {
    const real = target.addEventListener.bind(target) as (n: string, f: EventListenerOrEventListenerObject) => void;
    vi.spyOn(target, 'addEventListener').mockImplementation((n: string, f: EventListenerOrEventListenerObject) => { added.push([target, n, f]); real(n, f); });
  }
});

describe('saving in the admin editors', () => {
  it('sends one save at a time, so an older one cannot land on a newer one', async () => {
    const { calls, type, shown } = start();
    type('one');
    await vi.advanceTimersByTimeAsync(700);
    type('two');
    await vi.advanceTimersByTimeAsync(700);
    expect(calls.map(said)).toEqual(['one']);
    await calls[0].answer(ok());
    expect(calls.map(said)).toEqual(['one', 'two']);
    expect(shown('save')).toBe('Saving…');
    await calls[1].answer(ok());
    expect(shown('save')).toBe('Saved');
  });

  it('sends when the draft was last saved, as the last answer gave it', async () => {
    const { calls, type } = start('opened');
    type('one');
    await vi.advanceTimersByTimeAsync(700);
    expect(sent(calls[0])).toMatchObject({ text: 'one', base: 'opened', mine: [] });
    await calls[0].answer(ok({ base: 'later' }));
    type('two');
    await vi.advanceTimersByTimeAsync(700);
    expect(sent(calls[1])).toMatchObject({ text: 'two', base: 'later', mine: [] });
  });

  it('goes back to the draft in the preview as soon as something is typed', () => {
    const { type } = start();
    const ended = vi.fn();
    document.addEventListener('sh-look-ended', ended);
    vi.spyOn(console, 'error').mockImplementation(() => undefined); // jsdom can't load a page into the frame
    (window as unknown as { shLook: (src: string) => void }).shLook('/admin/versions/7');
    expect(ended).not.toHaveBeenCalled();
    type('x');
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it('goes back to the draft in the preview when that is published', () => {
    const { publish } = start();
    const ended = vi.fn();
    document.addEventListener('sh-look-ended', ended);
    (window as unknown as { shLook: (src: string) => void }).shLook('/admin/versions/7');
    publish.click();
    expect(ended).toHaveBeenCalledOnce();
  });

  it('draws the draft after an old version was looked at, also when the save is there before the preview is', async () => {
    const { calls, type, publish, editor } = start(undefined, { onPublished: () => { editor.redraw(); } }, '/spring?preview=1'); // as for an article
    const at = { pathname: '/admin/versions/7', reload: vi.fn(), replace: vi.fn() };
    Object.defineProperty(document.getElementById('preview'), 'contentWindow', { value: { location: at } });
    (window as unknown as { shLook: (src: string) => void }).shLook('/admin/versions/7');
    type('x');
    publish.click();
    await calls[0].answer(ok());
    await calls[1].answer(ok());
    expect(at.reload).not.toHaveBeenCalled(); // that would bring the old version back
    expect(at.replace.mock.calls).toEqual([['/admin/versions/7'], ['/spring?preview=1'], ['/spring?preview=1']]);
    at.pathname = '/spring'; // it is there now
    editor.redraw();
    expect(at.reload).toHaveBeenCalledOnce();
    // Looking at an old one while something is still being published: that stays.
    (window as unknown as { shLook: (src: string) => void }).shLook('/admin/versions/7');
    at.pathname = '/admin/versions/7';
    editor.redraw();
    expect(at.replace).toHaveBeenCalledTimes(4);
  });

  it('hands the page over as soon as its text is there, however it came to be redrawn', async () => {
    const ready = vi.fn();
    const { editor } = start(undefined, { onPreviewLoad: (doc: unknown) => { ready(doc); } });
    const preview = document.getElementById('preview') as HTMLIFrameElement;
    let doc: object;
    Object.defineProperty(preview, 'contentDocument', { get: () => doc });
    Object.defineProperty(preview, 'contentWindow', { value: { location: { reload: vi.fn(), replace: vi.fn() } } });
    const page = (readyState: string) => ({ readyState, URL: 'https://x.example/', head: { appendChild: vi.fn() }, createElement: () => ({}), addEventListener: vi.fn() });
    doc = page('interactive');
    await vi.advanceTimersByTimeAsync(100);
    expect(ready).toHaveBeenLastCalledWith(doc); // the first time, pictures still loading
    const { shLook } = window as unknown as { shLook: (src: string | null) => void };
    for (const redraw of [() => { editor.redraw(); }, () => { shLook('/admin/versions/7'); shLook(null); }]) {
      const old = doc;
      redraw();
      await vi.advanceTimersByTimeAsync(100);
      expect(ready).toHaveBeenLastCalledWith(old); // still the page being replaced
      const next = page('loading');
      doc = next;
      await vi.advanceTimersByTimeAsync(100);
      expect(ready).toHaveBeenLastCalledWith(old);
      next.readyState = 'interactive';
      await vi.advanceTimersByTimeAsync(100);
      expect(ready).toHaveBeenLastCalledWith(next);
    }
    expect(ready).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0); // and nothing is left watching
  });

  it('says which saves were its own when their answers never came', async () => {
    const { calls, type } = start('opened');
    type('one');
    await vi.advanceTimersByTimeAsync(700);
    type('one two');
    window.dispatchEvent(new Event('pagehide')); // leaving while the first is on its way
    expect(sent(calls[1])).toMatchObject({ text: 'one two', base: 'opened', mine: [sent(calls[0]).saveId] });
    await calls[0].answer(new Error('the answer was lost'));
    document.getElementById('retry')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent(calls[2]).mine).toEqual([sent(calls[0]).saveId, sent(calls[1]).saveId]);
    await calls[2].answer(ok({ base: 'new' }));
    type('three');
    await vi.advanceTimersByTimeAsync(700);
    expect(sent(calls[3])).toMatchObject({ base: 'new', mine: [] });
  });

  it('stops saving once someone else has changed the page, and lets the person go', async () => {
    const { calls, type, shown, isHidden, publish } = start('opened');
    type('mine');
    await vi.advanceTimersByTimeAsync(700);
    await calls[0].answer({ status: 409, json: () => Promise.resolve({ ok: false, error: 'Someone else changed this' }) });
    expect(shown('errmsg')).toBe('Someone else changed this');
    expect([...document.querySelectorAll<HTMLButtonElement>('#errbar button')].filter((b) => !b.hidden).map((b) => b.textContent)).toEqual(['Reload and see the latest']);
    expect(isHidden('retry')).toBe(true);
    type('more');
    await vi.advanceTimersByTimeAsync(5000);
    publish.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(1);
    expect(shown('save')).toBe('Not saved');
    const leave = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leave);
    expect(leave.defaultPrevented).toBe(false);
  });

  it('still says "Not saved" when more was typed while the refused save was on its way', async () => {
    const { calls, type, shown } = start('opened');
    type('mine');
    await vi.advanceTimersByTimeAsync(700);
    type('mine and more'); // sets a new timer, which must not outlive the refusal
    await calls[0].answer({ status: 409, json: () => Promise.resolve({ ok: false, error: 'Someone else changed this' }) });
    await vi.advanceTimersByTimeAsync(5000);
    expect(shown('save')).toBe('Not saved');
    expect(await (window as unknown as { shWholePage: (url: string, body: object) => Promise<{ ok: boolean }> }).shWholePage('/do', {})).toMatchObject({ ok: false });
    expect(shown('save')).toBe('Not saved');
    expect(calls).toHaveLength(1);
  });

  it.each([['the sign-in ran out', { type: 'opaqueredirect', status: 0 }], ['the server failed', { status: 500, json: () => Promise.resolve({ ok: false }) }]] as [string, Answer][])(
    'still knows a save whose answer was lost when, on trying again, %s', async (_, second) => {
      const { calls, type } = start('opened');
      type('one');
      await vi.advanceTimersByTimeAsync(700);
      const again = async () => { document.getElementById('retry')?.click(); await vi.advanceTimersByTimeAsync(0); };
      await calls[0].answer(new Error('the answer was lost')); // but it was stored
      await again();
      await calls[1].answer(second);
      await again();
      expect(sent(calls[2])).toMatchObject({ base: 'opened', mine: [sent(calls[0]).saveId, sent(calls[1]).saveId] });
    });

  it('says the sign-in ran out, and saves what was typed once it is back', async () => {
    const { calls, type, shown, isHidden } = start();
    type('kept');
    await vi.advanceTimersByTimeAsync(700);
    await calls[0].answer({ type: 'opaqueredirect', status: 0 });
    expect(shown('errmsg')).toContain('signed out');
    expect(document.querySelector('#errbar a')?.getAttribute('href')).toBe('/admin');
    document.getElementById('retry')?.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(said(calls[1])).toBe('kept');
    await calls[1].answer(ok());
    expect(isHidden('errbar')).toBe(true);
  });

  it('asks before closing or reloading while anything is unsaved, and still sends it', async () => {
    const { calls, type } = start();
    const leave = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; };
    expect(leave()).toBe(false);
    type('last words');
    expect(leave()).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(calls[0].keepalive).toBe(true);
    expect(said(calls[0])).toBe('last words');
    await vi.advanceTimersByTimeAsync(700);
    await calls[1].answer(ok());
    expect(leave()).toBe(false);
  });

  it('stays put when a link in the text being edited is clicked', () => {
    const { calls, type } = start();
    document.body.insertAdjacentHTML('beforeend', '<div class="rt-editor" contenteditable="true"><a id="inside" href="/contact-us">contact us</a></div>');
    type('x');
    document.getElementById('inside')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(calls).toHaveLength(0);
  });

  it('opens the draft in its own tab once it holds the last words', async () => {
    const { calls, type } = start();
    document.body.insertAdjacentHTML('beforeend', '<a id="open-draft" target="_blank" href="/x?preview=1">Open draft</a>');
    const tab = { opener: window, location: { href: '' } };
    vi.stubGlobal('open', () => tab);
    type('last words');
    document.getElementById('open-draft')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(tab.location.href).toBe('');
    await calls[0].answer(ok());
    expect(tab.location.href).toContain('/x?preview=1');
  });

  it('saves nothing while a page is being deleted, and goes on if the delete fails', async () => {
    const { calls, type } = start();
    const stop = (window as unknown as { shStopSaving: () => Promise<() => void> }).shStopSaving;
    type('one');
    await vi.advanceTimersByTimeAsync(700);
    let resume: (() => void) | undefined;
    void stop().then((r) => { resume = r; });
    await vi.advanceTimersByTimeAsync(0);
    expect(resume).toBeUndefined(); // a save is still on its way
    await calls[0].answer(ok());
    expect(resume).toBeDefined();
    type('two');
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(1);
    resume?.();
    expect(said(calls[1])).toBe('two');
  });

  it('saves first before something is done with the whole page, and saves nothing after it', async () => {
    const { calls, type } = start('opened');
    const whole = (window as unknown as { shWholePage: (url: string, body: object, o?: { stays?: boolean }) => Promise<{ ok: boolean }> }).shWholePage;
    type('last words');
    const done = whole('/do', { action: 'move' });
    expect(calls.map((c) => c.url)).toEqual(['/save']);
    await calls[0].answer(ok({ base: 'later' }));
    expect(calls[1].url).toBe('/do');
    expect(JSON.parse(calls[1].body)).toEqual({ action: 'move', base: 'later', mine: [] });
    type('typed meanwhile');
    await vi.advanceTimersByTimeAsync(2000);
    await calls[1].answer(ok());
    expect((await done).ok).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(2000);
    expect(calls).toHaveLength(2);
    // Copied, or refused: this page is still here, and what was typed is saved.
    const copied = whole('/do', { action: 'copy' }, { stays: true });
    await vi.advanceTimersByTimeAsync(0);
    await calls[2].answer(ok());
    expect((await copied).ok).toBe(true);
    expect(said(calls[3])).toBe('typed meanwhile');
  });

  it('does nothing with the whole page when what is on screen can’t be saved first', async () => {
    const { calls, type } = start();
    const whole = (window as unknown as { shWholePage: (url: string, body: object) => Promise<{ ok: boolean }> }).shWholePage;
    type('mine');
    const done = whole('/do', {});
    await calls[0].answer({ status: 500, json: () => Promise.resolve({ ok: false }) });
    expect((await done).ok).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('finishes the save before following a link out of the editor', () => {
    const { calls, type } = start();
    type('last words');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.getElementById('back')?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(said(calls[0])).toBe('last words');
  });

  it('goes on saying that a page isn’t live, until it is published', async () => {
    const { calls, type, shown, publish } = start();
    document.body.insertAdjacentHTML('beforeend', '<a id="open-live" hidden></a>');
    document.getElementById('livenote')?.append('This page isn’t live');
    type('one');
    expect([shown('livenote'), publish.disabled]).toEqual(['This page isn’t live', false]);
    publish.click();
    await calls[0].answer(ok());
    type('two'); // while it is being published
    await calls[1].answer(ok());
    expect(shown('livenote')).toContain('unpublished changes');
    await vi.advanceTimersByTimeAsync(700);
    await calls[2].answer(ok());
    publish.click();
    await calls[3].answer(ok()); // what is on screen, once more
    await calls[4].answer(ok());
    expect(shown('livenote')).toContain('up to date');
  });

  it('keeps Publish on for what was typed while publishing, and tries a failed publish again as a publish', async () => {
    const { calls, type, shown, publish } = start();
    type('one');
    expect(publish.disabled).toBe(false);
    publish.click();
    await calls[0].answer(ok());
    expect(calls[1].url).toBe('/publish');
    type('two');
    expect(publish.disabled).toBe(true);
    await calls[1].answer(ok());
    expect(shown('livenote')).toContain('unpublished changes');
    expect(publish.disabled).toBe(false);
    publish.click();
    await calls[2].answer(ok());
    await calls[3].answer(new Error('offline'));
    document.getElementById('retry')?.click();
    await vi.advanceTimersByTimeAsync(0);
    await calls[4].answer(ok());
    expect(calls[5].url).toBe('/publish');
  });

  it('offers “Publish later” only while there is something to publish, and tells the page once it is published', async () => {
    const { calls, type, publish } = start();
    const later = document.getElementById('publish-later') as HTMLButtonElement;
    const published = vi.fn();
    document.addEventListener('sh-published', (e) => { published((e as CustomEvent<object>).detail); });
    type('a');
    expect(later.disabled).toBe(false);
    publish.click();
    expect(later.disabled).toBe(true);
    await calls[0].answer(ok());
    expect(published).not.toHaveBeenCalled();
    await calls[1].answer(ok({ cancelled: 'Tuesday, January 5 at 9:00 a.m.' }));
    // With what the server said: that something else was to go live (page-actions.js).
    expect(published).toHaveBeenCalledExactlyOnceWith({ ok: true, cancelled: 'Tuesday, January 5 at 9:00 a.m.' });
    expect(later.disabled).toBe(true);
  });

  it('shows what the server left out of a save', async () => {
    const { calls, type, shown, isHidden } = start();
    type('x');
    await vi.advanceTimersByTimeAsync(700);
    await calls[0].answer(ok({ notes: ['“Button link” was left out'] }));
    expect(shown('errmsg')).toBe('“Button link” was left out');
    expect(isHidden('retry')).toBe(true);
    expect(shown('save')).toBe('Saved');
  });

  it('keeps the preview on the page being edited', () => {
    start();
    const frame = document.getElementById('preview') as HTMLIFrameElement;
    const doc = frame.contentDocument;
    if (!doc) throw new Error('no preview');
    doc.body.innerHTML = '<a id="out" href="/careers">Careers</a><a id="in" href="#more">More</a>';
    frame.dispatchEvent(new Event('load'));
    const click = (id: string) => { const e = new MouseEvent('click', { bubbles: true, cancelable: true }); doc.getElementById(id)?.dispatchEvent(e); return e.defaultPrevented; };
    expect(click('out')).toBe(true);
    expect(click('in')).toBe(false);
  });
});

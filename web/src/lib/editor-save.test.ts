// @vitest-environment jsdom
//
// Runs the real shared save code of the admin editors
// (public/assets/editor-save.js) and checks that nothing typed is lost.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readWeb } from './seed-rows';

const source = readWeb('public/assets/editor-save.js');

interface Editor { changed: (o?: { reload?: boolean }) => void; flush: () => Promise<boolean> }
type Answer = Partial<Response> | Error;
const ok = (data: object = {}): Answer => ({ status: 200, json: () => Promise.resolve({ ok: true, ...data }) });

/** The editor's page, with every request held until the test answers it. */
function start(base?: string, src = '') {
  document.body.innerHTML = `
    <a id="back" href="/admin">Back</a><span id="save"></span>
    <div id="errbar" hidden><span id="errmsg"></span><button id="retry"></button></div>
    <button id="publish"></button><p id="livenote"></p><iframe id="preview"${src && ` src="${src}"`}></iframe>`;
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
  const editor = make({ noun: 'page', delay: 700, base, save: { url: '/save', body: () => ({ text }) }, publish: { url: '/publish', body: () => ({}) } });
  const type = (t: string) => { text = t; editor.changed(); };
  const shown = (id: string) => document.getElementById(id)?.textContent ?? '';
  const isHidden = (id: string) => document.getElementById(id)?.hidden;
  const publish = document.getElementById('publish') as HTMLButtonElement;
  return { calls, type, shown, isHidden, publish };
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
    expect(calls.map((c) => c.body)).toEqual(['{"text":"one"}']);
    await calls[0].answer(ok());
    expect(calls.map((c) => c.body)).toEqual(['{"text":"one"}', '{"text":"two"}']);
    expect(shown('save')).toBe('Saving…');
    await calls[1].answer(ok());
    expect(shown('save')).toBe('Saved');
  });

  it('sends when the draft was last saved, as the last answer gave it', async () => {
    const { calls, type } = start('opened');
    type('one');
    await vi.advanceTimersByTimeAsync(700);
    expect(calls[0].body).toBe('{"text":"one","base":"opened"}');
    await calls[0].answer(ok({ base: 'later' }));
    type('two');
    await vi.advanceTimersByTimeAsync(700);
    expect(calls[1].body).toBe('{"text":"two","base":"later"}');
  });

  it('goes back to the draft in the preview as soon as something is typed', () => {
    const { type } = start(undefined, '/x?preview=1');
    const frame = document.getElementById('preview') as HTMLIFrameElement;
    (window as unknown as { shLook: (src: string) => void }).shLook('/admin/versions/7');
    expect(frame.getAttribute('src')).toBe('/admin/versions/7');
    type('x');
    expect(frame.getAttribute('src')).toBe('/x?preview=1');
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
    expect(calls[1].body).toBe('{"text":"kept"}');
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
    expect(calls[0]).toMatchObject({ body: '{"text":"last words"}', keepalive: true });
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
    expect(calls[1].body).toBe('{"text":"two"}');
  });

  it('finishes the save before following a link out of the editor', () => {
    const { calls, type } = start();
    type('last words');
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    document.getElementById('back')?.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(calls[0].body).toBe('{"text":"last words"}');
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

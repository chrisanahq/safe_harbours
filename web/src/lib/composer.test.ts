// @vitest-environment jsdom
//
// Runs the real editor script (public/assets/composer.js) in a DOM, the way the
// admin page loads it, and checks what it sends when an editor saves. Together
// with the server's cleaner this is the whole save path: stored section → form
// → what the form posts → cleanBlocks → what gets stored.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_KINDS, cleanBlocks, specsForEditor, storedValues, type KindAndBody } from './blocks';
import { readWeb, seededPages } from './seed-rows';

// The page loads the shared save code first, then the editor.
const composerSource = readWeb('public/assets/admin-request.js') + readWeb('public/assets/editor-save.js') + readWeb('public/assets/composer.js');

interface SavePayload {
  blocks: KindAndBody[];
}

/** Load the editor with these stored sections. Returns helpers to act on the form and read what it posts. */
function openEditor(blocks: KindAndBody[]) {
  const config = {
    config: { palette: BLOCK_KINDS, single: null, numbered: false, addLabel: null },
    specs: specsForEditor(),
    blocks,
    save: { url: '/save', body: {} },
    publish: { url: '/publish', body: {} },
  };
  document.body.innerHTML = `
    <script type="application/json" id="cms-composer-config"></script>
    <span id="save"></span>
    <div id="errbar" hidden><span id="errmsg"></span><button id="retry"></button></div>
    <iframe id="preview"></iframe>
    <button id="publish"></button>
    <p id="livenote"></p>
    <ul id="composer"></ul>
    <div id="palette"></div>`;
  const cfg = document.getElementById('cms-composer-config');
  if (cfg) cfg.textContent = JSON.stringify(config);

  const posts: { url: string; payload: SavePayload }[] = [];
  vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
    posts.push({ url, payload: JSON.parse(init.body) as SavePayload });
    return Promise.resolve({ json: () => Promise.resolve({ ok: true }) });
  });
  // The script is a plain browser script, not a module: run it as the page would.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped editor script under test
  (new Function(composerSource) as () => void)();

  /** What the form posts when asked to save now (Publish flushes a save first). */
  const save = async (): Promise<KindAndBody[]> => {
    posts.length = 0;
    const publish = document.getElementById('publish') as HTMLButtonElement;
    publish.disabled = false; // nothing was changed, so it may be off
    publish.click();
    await vi.advanceTimersByTimeAsync(0); // let the save and the publish be answered
    const first = posts.find((p) => p.url === '/save');
    if (!first) throw new Error('the editor did not post a save');
    return first.payload.blocks;
  };
  const card = (i: number) => document.querySelectorAll<HTMLElement>('[data-block]')[i];
  const change = (el: Element | null, apply: (el: HTMLInputElement) => void) => {
    if (!el) throw new Error('field not found in the form');
    apply(el as HTMLInputElement);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  return { save, card, change };
}

/** A section as its type plus its data, so comparisons cover both. */
const parse = (b: KindAndBody) => ({ kind: b.kind, data: JSON.parse(b.body) as Record<string, unknown> });

beforeEach(() => {
  vi.useFakeTimers(); // the form debounces its autosave; nothing here should fire later
  vi.unstubAllGlobals();
});

describe('the editor form', () => {
  const pages = seededPages();

  // The whole save path for a page nobody edited: what the real form posts, run
  // through the server's cleaner, must be exactly what was stored.
  it.each(Object.keys(pages))('saves %s back exactly as stored when nothing was edited', async (page) => {
    const stored = pages[page];
    const posted = await openEditor(stored).save();
    expect(posted.map(parse)).toEqual(stored.map(parse));
    const cleaned = cleanBlocks(posted, storedValues(stored));
    expect(cleaned.ok && cleaned.blocks.map(parse)).toEqual(stored.map(parse));
  });

  it('does not send a setting the section never had and the editor never touched', async () => {
    const stored = [{ kind: 'banner', body: JSON.stringify({ heading: 'Our Purpose', body: '<p>x</p>' }) }];
    const editor = openEditor(stored);
    editor.change(editor.card(0).querySelector('[data-field="heading"]'), (el) => { el.value = 'Our Purpose, edited'; });
    expect(parse((await editor.save())[0]).data).toEqual({ heading: 'Our Purpose, edited', body: '<p>x</p>' });
  });

  it('sends a setting once the editor changes it, including changing it back', async () => {
    const stored = [{ kind: 'banner', body: JSON.stringify({ heading: 'Our Purpose', body: '<p>x</p>' }) }];
    const editor = openEditor(stored);
    const toggle = editor.card(0).querySelector('[data-field="shorten"]');
    editor.change(toggle, (el) => { el.checked = true; });
    expect(parse((await editor.save())[0]).data.shorten).toBe(true);
    editor.change(toggle, (el) => { el.checked = false; });
    expect(parse((await editor.save())[0]).data.shorten).toBe(false);
  });

  it('treats list items the same way, and keeps values in them the form does not show', async () => {
    const stored = [{ kind: 'faqs', body: JSON.stringify({ heading: 'FAQ', items: [{ q: 'One?', note: 'kept' }, { q: 'Two?', a: '<p>2</p>' }] }) }];
    const editor = openEditor(stored);
    expect(parse((await editor.save())[0]).data).toEqual({ heading: 'FAQ', items: [{ q: 'One?', note: 'kept' }, { q: 'Two?', a: '<p>2</p>' }] });
    editor.change(editor.card(0).querySelector('[data-rep-item] [data-subfield="q"]'), (el) => { el.value = 'One, edited?'; });
    expect(parse((await editor.save())[0]).data.items).toEqual([{ q: 'One, edited?', note: 'kept' }, { q: 'Two?', a: '<p>2</p>' }]);
  });

  // A hand-edited row could hold a list whose items are not objects. The form
  // must not stop half-way through loading: the sections after it would never be
  // drawn, and the next save would store the page without them.
  it('still draws every section when one holds a list of the wrong shape', async () => {
    const stored = [
      { kind: 'faqs', body: JSON.stringify({ heading: 'FAQ', items: ['just text', 7, { q: 'Real?', a: '<p>yes</p>' }] }) },
      { kind: 'heading', body: JSON.stringify({ text: 'After it' }) },
    ];
    const editor = openEditor(stored);
    expect(document.querySelectorAll('[data-block]').length).toBe(2);
    const posted = await editor.save();
    expect(posted.length).toBe(2);
    // The entries that are not items drop out, as the server would drop them.
    expect(parse(posted[0]).data.items).toEqual([{ q: 'Real?', a: '<p>yes</p>' }]);
  });

  it('sends a section it cannot interpret back untouched, and shows no fields for it', async () => {
    const stored = [
      { kind: 'textBlock', body: '{"heading": "Privacy", "body": "<p><a href=\\&quot;broken' },
      { kind: 'retiredKind', body: '{"x": 1}' },
      { kind: 'heading', body: JSON.stringify({ text: 'Still editable' }) },
    ];
    const editor = openEditor(stored);
    expect(editor.card(0).querySelectorAll('input, textarea').length).toBe(0);
    expect(editor.card(1).querySelectorAll('input, textarea').length).toBe(0);
    editor.change(editor.card(2).querySelector('[data-field="text"]'), (el) => { el.value = 'Edited'; });
    const posted = await editor.save();
    expect(posted.slice(0, 2)).toEqual(stored.slice(0, 2));
    const cleaned = cleanBlocks(posted, storedValues(stored));
    expect(cleaned.ok && cleaned.blocks.slice(0, 2)).toEqual(stored.slice(0, 2));
  });

  it('shows a new heading in the preview without painting over a step’s title', () => {
    const editor = openEditor([{ kind: 'steps', body: JSON.stringify({ heading: '', steps: [{ heading: 'Apply', body: '<p>x</p>' }] }) }]);
    const doc = (document.getElementById('preview') as HTMLIFrameElement).contentDocument;
    if (!doc) throw new Error('no preview');
    doc.body.innerHTML = '<div data-cms-block="0"><div data-cms-item="0"><h4 data-cms-field="heading">Apply</h4></div></div>';
    editor.change(editor.card(0).querySelector('[data-field="heading"]'), (el) => { el.value = 'How it works'; });
    expect(doc.querySelector('h4')?.textContent).toBe('Apply');
  });
});

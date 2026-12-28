// @vitest-environment jsdom
//
// Runs the real editor script (public/assets/composer.js) in a DOM, the way the
// admin page loads it, and checks what it sends when an editor saves. Together
// with the server's cleaner this is the whole save path: stored section → form
// → what the form posts → cleanBlocks → what gets stored.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BLOCK_KINDS, cleanBlocks, specsForEditor, storedValues, type KindAndBody } from './blocks';
import { readWeb, seededPages } from './seed-rows';
import { startingBlocks } from './starting-blocks';

// The page loads the shared save code first, then the editor.
const composerSource = ['admin-request', 'pictures', 'editor-save', 'edit-on-page', 'composer'].map((f) => readWeb(`public/assets/${f}.js`)).join('');

// Things a browser does and jsdom lacks.
Element.prototype.scrollIntoView = () => undefined;
HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; };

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
  /** Draw the page in the preview, as loading it does. */
  const draw = (html: string) => {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (!doc?.defaultView) throw new Error('no preview');
    (doc.defaultView as unknown as typeof globalThis).Element.prototype.scrollIntoView = () => undefined;
    doc.body.innerHTML = html;
    const preview = document.getElementById('preview') as HTMLIFrameElement;
    Object.defineProperty(preview, 'contentDocument', { value: doc, configurable: true });
    preview.dispatchEvent(new Event('load'));
    return doc;
  };
  /** Type over one text on the page. */
  const typeOn = (el: Element | null, text: string) => {
    if (!el) throw new Error('not on the page');
    el.textContent = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const press = (sel: string, i = 0) => { document.querySelectorAll<HTMLButtonElement>(sel)[i].click(); };
  return { save, card, change, draw, typeOn, press };
}

/** A section as its type plus its data, so comparisons cover both. */
const parse = (b: KindAndBody) => ({ kind: b.kind, data: JSON.parse(b.body) as Record<string, unknown> });

beforeEach(() => {
  vi.useFakeTimers(); // the form debounces its autosave; nothing here should fire later
  vi.unstubAllGlobals();
});

describe('the editor form', () => {
  const pages: Record<string, KindAndBody[]> = { ...seededPages(), careers: startingBlocks('careers'), resources: startingBlocks('resources') };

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
    const doc = editor.draw('<div data-cms-block="0"><div data-cms-item="0"><h4 data-cms-field="heading">Apply</h4></div></div>');
    editor.change(editor.card(0).querySelector('[data-field="heading"]'), (el) => { el.value = 'How it works'; });
    expect(doc.querySelector('h4')?.textContent).toBe('Apply');
  });
});

describe('editing on the page', () => {
  const stored = [
    { kind: 'heading', body: JSON.stringify({ text: 'One' }) },
    { kind: 'faqs', body: JSON.stringify({ heading: 'FAQ', items: [{ q: 'First?', a: '<p>1</p>' }, { q: 'Second?', a: '<p>2</p>' }] }) },
    { kind: 'banner', body: JSON.stringify({ heading: 'Two', body: '<p>x</p>', bg: 'old-setting' }) },
  ];
  const PAGE = `
    <div data-cms-block="0"><h2 data-cms-field="text">One</h2></div>
    <div data-cms-block="1"><h3 data-cms-field="heading">FAQ</h3>
      <div data-cms-item="0"><a data-cms-field="q">First?</a><div data-cms-field="a"><p>1</p></div></div>
      <div data-cms-item="1"><a data-cms-field="q">Second?</a><div data-cms-field="a"><p>2</p></div></div></div>
    <div data-cms-block="2"><h2 data-cms-field="heading">Two</h2><div data-cms-field="body"><p>x</p></div></div>`;
  const kinds = (blocks: KindAndBody[]) => blocks.map((b) => b.kind);
  /** What the server would store. */
  const cleaned = (posted: KindAndBody[]) => {
    const r = cleanBlocks(posted, storedValues(stored));
    if (!r.ok) throw new Error(r.error);
    return r.blocks.map(parse);
  };

  it('saves what is typed there, in the right section and list item', async () => {
    const editor = openEditor(stored);
    const doc = editor.draw(PAGE);
    editor.typeOn(doc.querySelector('[data-cms-block="2"] h2'), 'Two, on the page');
    editor.typeOn(doc.querySelector('[data-cms-item="1"] a'), 'Second, on the page?');
    const data = cleaned(await editor.save()).map((b) => b.data);
    expect(data).toEqual([
      { text: 'One' },
      { heading: 'FAQ', items: [{ q: 'First?', a: '<p>1</p>' }, { q: 'Second, on the page?', a: '<p>2</p>' }] },
      { heading: 'Two, on the page', body: '<p>x</p>', bg: 'old-setting' },
    ]);
  });

  it('changes nothing on opening a page, and shows on the page what is typed in the form', async () => {
    const editor = openEditor(stored);
    const doc = editor.draw(PAGE);
    expect(cleaned(await editor.save())).toEqual(stored.map(parse));
    editor.change(editor.card(1).querySelectorAll('[data-subfield="q"]')[0], (el) => { el.value = 'First, in the form?'; });
    expect(doc.querySelector('[data-cms-item="0"] a')?.textContent).toBe('First, in the form?');
  });

  it('keeps to the right section while one is being moved and the page is not redrawn yet', async () => {
    const editor = openEditor(stored);
    const doc = editor.draw(PAGE);
    editor.press('[data-move="down"]', 0); // “One” goes below the FAQ
    editor.typeOn(doc.querySelector('[data-cms-block="0"] h2'), 'One, moved');
    editor.change(editor.card(0).querySelector('[data-field="heading"]'), (el) => { el.value = 'Questions'; });
    expect(doc.querySelector('h3')?.textContent).toBe('Questions');
    const posted = await editor.save();
    expect(kinds(posted)).toEqual(['faqs', 'heading', 'banner']);
    expect(parse(posted[1]).data).toEqual({ text: 'One, moved' });
  });

  it('matches nothing on a page drawn before a move that is still being saved', () => {
    const editor = openEditor(stored);
    editor.press('[data-move="down"]', 0);
    const doc = editor.draw(PAGE); // the old order
    expect(doc.querySelectorAll('[contenteditable]')).toHaveLength(0);
  });

  it('redraws the page once for a new section, however much is typed in it meanwhile', async () => {
    const editor = openEditor(stored);
    editor.draw(PAGE);
    const reload = vi.fn();
    vi.spyOn(document.getElementById('preview') as HTMLIFrameElement, 'contentWindow', 'get').mockReturnValue({ location: { reload } } as unknown as Window);
    editor.press('#palette button', BLOCK_KINDS.indexOf('heading'));
    const box = editor.card(3).querySelector('[data-field="text"]');
    for (const words of ['New', 'New words', 'New words here']) {
      editor.change(box, (el) => { el.value = words; });
      await vi.advanceTimersByTimeAsync(1000); // a pause: it saves
    }
    expect(reload).toHaveBeenCalledTimes(1);
    // The page as of the first save: what was typed since is put on it.
    const doc = editor.draw(`${PAGE}<div data-cms-block="3"><h2 data-cms-field="text">New</h2></div>`);
    expect(doc.querySelector('[data-cms-block="3"] h2')?.textContent).toBe('New words here');
    editor.change(box, (el) => { el.value = 'Done'; });
    expect(doc.querySelector('[data-cms-block="3"] h2')?.textContent).toBe('Done');
    await vi.advanceTimersByTimeAsync(1000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('redraws once for a text the page shows in its own words, such as a job’s hours', async () => {
    const editor = openEditor([{ kind: 'jobApplication', body: JSON.stringify({ title: 'Worker', hours: '40' }) }]);
    const page = '<div data-cms-block="0"><h1 data-cms-field="title">Worker</h1><p>40 hours a week</p></div>';
    editor.draw(page);
    const reload = vi.fn();
    vi.spyOn(document.getElementById('preview') as HTMLIFrameElement, 'contentWindow', 'get').mockReturnValue({ location: { reload } } as unknown as Window);
    for (const hours of ['3', '37', '37.5']) editor.change(editor.card(0).querySelector('[data-field="hours"]'), (el) => { el.value = hours; });
    await vi.advanceTimersByTimeAsync(1000);
    editor.draw(page.replace('40', '37.5'));
    await vi.advanceTimersByTimeAsync(3000);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(document.getElementById('save')?.textContent).toBe('Saved');
  });

  it('starts in the new section’s own box, formatted or not', async () => {
    const editor = openEditor(stored);
    for (const [kind, box] of [['heading', '.field'], ['text', '.rt-editor'], ['imageBlock', '.field']] as const) {
      editor.press('#palette button', BLOCK_KINDS.indexOf(kind));
      const cards = document.querySelectorAll('[data-block]');
      const target = cards[cards.length - 1].querySelector(box);
      target?.setAttribute('tabindex', '0'); // the text box makes itself one to type in just after
      await vi.advanceTimersByTimeAsync(0);
      expect(document.activeElement).toBe(target);
      // Its sample words are selected, so that typing replaces them.
      if (target instanceof HTMLInputElement) expect([target.selectionStart, target.selectionEnd]).toEqual([0, target.value.length]);
    }
  });

  it('adds a section above the one chosen', async () => {
    const editor = openEditor(stored);
    editor.press('[data-add-here]', 2);
    const chooser = document.querySelector<HTMLDialogElement>('.chooser');
    expect(chooser?.open).toBe(true);
    expect(chooser?.querySelector('p')?.textContent).toBe('It goes above “Banner”.');
    [...(chooser?.querySelectorAll('button') ?? [])].find((b) => b.textContent === '+ Text')?.click();
    expect(chooser?.open).toBe(false);
    expect(kinds(await editor.save())).toEqual(['heading', 'faqs', 'text', 'banner']);
    editor.press('#palette button', 0); // the list at the end still adds at the end
    expect(kinds(await editor.save())).toEqual(['heading', 'faqs', 'text', 'banner', BLOCK_KINDS[0]]);
  });

  it('duplicates a section as it stands in the form, layout settings included', async () => {
    const editor = openEditor(stored);
    editor.change(editor.card(2).querySelector('[data-field="heading"]'), (el) => { el.value = 'Two, edited'; });
    editor.press('[data-duplicate]', 2);
    editor.press('[data-duplicate]', 1);
    const after = cleaned(await editor.save());
    expect(after.map((b) => b.kind)).toEqual(['heading', 'faqs', 'faqs', 'banner', 'banner']);
    expect(after[2]).toEqual(parse(stored[1]));
    expect(after[4]).toEqual(after[3]);
    expect(after[4].data).toEqual({ heading: 'Two, edited', body: '<p>x</p>', bg: 'old-setting' });
    // The copy is its own: changing it leaves the first alone.
    editor.change(editor.card(4).querySelector('[data-field="heading"]'), (el) => { el.value = 'Copy'; });
    expect(cleaned(await editor.save()).map((b) => b.data.heading).slice(3)).toEqual(['Two, edited', 'Copy']);
  });

  it('duplicates a section it cannot read exactly as stored', async () => {
    const odd = [{ kind: 'retiredKind', body: '{"x": 1}' }];
    const editor = openEditor(odd);
    editor.press('[data-duplicate]');
    const posted = await editor.save();
    expect(posted).toEqual([...odd, ...odd]);
    expect(cleanBlocks(posted, storedValues(odd)).ok).toBe(true);
  });
});

describe('pictures in the form', () => {
  const thumb = (at: Element) => at.querySelector('.zz-thumb')?.getAttribute('src') ?? '';
  const box = (at: Element) => at.querySelector<HTMLInputElement>('[data-picture="image"]');

  it('shows the section’s own picture only where the page does, and stores neither', async () => {
    const stored = [{ kind: 'contactHero', body: '{"heading":"a"}' }, { kind: 'contactHero', body: '{"heading":"b","showImage":false}' }];
    const editor = openEditor(stored);
    expect(thumb(editor.card(0).querySelectorAll('.zz-image')[0])).toContain('Interview-ContactUs');
    expect(thumb(editor.card(1).querySelectorAll('.zz-image')[0])).toBe('');
    expect((await editor.save()).map(parse)).toEqual(stored.map(parse));
  });

  it('opens the same box for both copies of a picture that is drawn twice', () => {
    const editor = openEditor([{ kind: 'contactHero', body: '{"heading":"a"}' }]);
    const change = vi.spyOn((window as unknown as { shPictures: { change: (i: Element) => void } }).shPictures, 'change').mockImplementation(() => undefined);
    const doc = editor.draw('<div data-cms-block="0"><div class="hero" data-cms-field="bg"><picture data-cms-field="img"><img></picture><picture data-cms-field="img"><img></picture></div></div>');
    for (const img of doc.querySelectorAll('img')) img.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    expect(change.mock.calls.map(([i]) => i)).toEqual([box(editor.card(0)), box(editor.card(0))]);
  });
});

describe('the menu', () => {
  interface Drag { onStart: (e: { item: Element }) => void; onEnd: (e: { item: Element }) => void }

  /** A menu in one line: in "A -a B", “a” sits under “A”. */
  function openMenu(line: string) {
    const lists = new Map<Element | null, Drag>();
    vi.stubGlobal('Sortable', function (at: Element, on: Drag) { lists.set(at, on); });
    const main = line.split(' ').map((w) => ({ label: w.replace('-', ''), href: '/x', ...(w.startsWith('-') && { under: true }) }));
    const editor = openEditor([{ kind: 'menu', body: JSON.stringify({ main, footer: [] }) }]);
    vi.spyOn(document.getElementById('preview') as HTMLIFrameElement, 'contentWindow', 'get').mockReturnValue({ location: { reload: vi.fn() } } as unknown as Window);
    const items = () => [...editor.card(0).querySelectorAll('[data-rep="main"] > [data-rep-item]')];
    const part = (word: string, sel: string) => {
      const found = items().find((el) => el.querySelector<HTMLInputElement>('[data-subfield="label"]')?.value === word)?.querySelector<HTMLElement>(sel);
      if (!found) throw new Error(`no ${sel} in ${word}`);
      return found;
    };
    const arrow = (word: string, dir: string) => part(word, `[data-rep-move="${dir}"]`) as HTMLButtonElement;
    return {
      part, arrow,
      under: (word: string) => part(word, '[data-subfield="under"]') as HTMLInputElement,
      /** Let go of an item so that it is the nth, counted from 0. What it was dragged past has moved up. */
      drag: (word: string, n: number) => {
        const item = part(word, '.rep-head').parentElement;
        const list = item?.parentElement;
        const on = lists.get(list ?? null);
        if (!item || !list || !on) throw new Error('can’t be dragged');
        on.onStart({ item });
        item.remove();
        list.insertBefore(item, items().at(n) ?? null);
        on.onEnd({ item });
      },
      /** As it is saved. */
      saved: async () => (parse((await editor.save())[0]).data.main as typeof main).map((e) => (e.under ? '-' : '') + e.label).join(' '),
      switchUnder: (word: string, on: boolean) => { editor.change(part(word, '[data-subfield="under"]'), (el) => { el.checked = on; }); },
    };
  }
  /** Each item with the one it sits under, but for those left out. */
  const places = (line: string, leaveOut = '') => {
    let above = '';
    return line.split(' ').map((w) => { if (!w.startsWith('-')) above = w; return w.startsWith('-') ? `${w} of ${above}` : w; }).filter((w) => !leaveOut || !w.startsWith(`${leaveOut} of `)).sort();
  };

  it('moves an item with what sits under it, past the whole item beside it, and stays on the button', async () => {
    const menu = openMenu('A -a B -b -c C');
    menu.arrow('B', 'up').focus();
    menu.arrow('B', 'up').click();
    expect(await menu.saved()).toBe('B -b -c A -a C');
    expect(menu.arrow('B', 'up').disabled).toBe(true);
    expect(document.activeElement).toBe(menu.arrow('B', 'down')); // the other one: nothing is above it now
    for (let n = 0; n < 2; n += 1) (document.activeElement as HTMLElement).click();
    expect(await menu.saved()).toBe('A -a C B -b -c');
    expect(menu.arrow('B', 'down').disabled).toBe(true); // though two items follow it
    expect(document.activeElement).toBe(menu.arrow('B', 'up'));
    menu.drag('B', 1); // let go between A and what sits under it
    expect(await menu.saved()).toBe('A -a B -b -c C');
  });

  // Every item to every place: whatever is moved, the others stay under what they sat under.
  it('never leaves an item behind, hands it to another, or puts it under nothing', async () => {
    const line = 'A -a -b B C -c D';
    const words = line.split(' ');
    for (const w of words) {
      const word = w.replace('-', '');
      const moves: [string, (menu: ReturnType<typeof openMenu>) => void][] = [
        ...words.map((_, n): (typeof moves)[number] => [`drag ${word} to ${n}`, (menu) => { menu.drag(word, n); }]),
        ...['up', 'down'].map((dir): (typeof moves)[number] => [`${word} ${dir}`, (menu) => { menu.arrow(word, dir).click(); }]),
      ];
      for (const [what, move] of moves) {
        const menu = openMenu(line);
        move(menu);
        const after = await menu.saved();
        expect(after.startsWith('-'), `${what}: ${after}`).toBe(false);
        // One that sits under another goes where it is put.
        const own = w.startsWith('-') ? w : '';
        expect(places(after, own).filter((p) => !own || p !== word), `${what}: ${after}`).toEqual(places(line, own));
      }
    }
  });

  it('makes the first one an item of its own, also when it was stored as sitting under nothing', async () => {
    const menu = openMenu('A -a B');
    menu.arrow('a', 'up').click();
    expect(await menu.saved()).toBe('a A B');
    expect(menu.under('a').disabled).toBe(true);
    menu.arrow('a', 'down').click();
    expect(await menu.saved()).toBe('A a B');
    expect([menu.under('a').disabled, menu.under('A').disabled]).toEqual([false, true]);
    const odd = openMenu('-a -b C'); // visitors see “b” under “a”
    odd.drag('C', 0);
    expect(await odd.saved()).toBe('C a -b');
  });

  it('goes by the switch as it stands', async () => {
    const menu = openMenu('A -a');
    expect(menu.arrow('A', 'down').disabled).toBe(true);
    menu.switchUnder('a', false);
    expect(menu.arrow('A', 'down').disabled).toBe(false);
    menu.arrow('A', 'down').click();
    expect(await menu.saved()).toBe('a A');
    menu.switchUnder('A', true);
    expect(menu.arrow('a', 'down').disabled).toBe(true);
  });

  it('asks before removing an item, and what sat under it becomes items of their own', async () => {
    const menu = openMenu('A -a B -b -c C');
    const ask = (word: string) => { menu.part(word, '[data-rep-remove]').click(); return menu.part(word, '.confirm').firstChild?.textContent?.trim(); };
    expect(ask('C')).toBe('Delete this?');
    expect(ask('B')).toBe('Delete only this one?');
    menu.part('B', '.no').click();
    expect(await menu.saved()).toBe('A -a B -b -c C');
    ask('B');
    menu.part('B', '.yes').click();
    expect(await menu.saved()).toBe('A -a b c C');
  });
});

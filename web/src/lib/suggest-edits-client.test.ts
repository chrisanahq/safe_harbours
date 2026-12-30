// @vitest-environment jsdom
//
// The whole review in a DOM, with the real editor script, the real formatted text boxes and
// the pages the site has: ask, look, accept, change, discard, undo, and what is then saved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiEdits } from './ai-edits';
import type { TalkAnswer } from './ai-talk';
import { BLOCK_KINDS, cleanBlocks, specsForEditor, storedValues, type KindAndBody } from './blocks';
import { initRichText } from './rich-text-client';
import { readWeb, seededPages } from './seed-rows';
import { LEGAL_PAGES } from './seo-check';
import { startingBlocks } from './starting-blocks';
import { initSuggestEdits } from './suggest-edits-client';
import { pageImages, pageTexts, replaceIn, stillThere, type TextSpot } from './suggest-texts';

const editorScripts = ['admin-request', 'pictures', 'editor-save', 'edit-on-page', 'composer'].map((f) => readWeb(`public/assets/${f}.js`)).join('');
const pages: Record<string, KindAndBody[]> = { ...seededPages(), careers: startingBlocks('careers'), resources: startingBlocks('resources') };

// Things a browser does and jsdom lacks.
Element.prototype.scrollIntoView = () => undefined;
Range.prototype.getBoundingClientRect = () => new DOMRect();
window.scrollBy = () => undefined;

const settle = (ms = 20) => new Promise((r) => setTimeout(r, ms));
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- names the kind of element the test expects
const $ = <T extends HTMLElement>(sel: string, root: ParentNode = document): T => {
  const el = root.querySelector<T>(sel);
  if (!el) throw new Error(`nothing at ${sel}`);
  return el;
};

let asked: Record<string, unknown>[] = [];
let answer: { ok: boolean; result?: AiEdits; error?: string };
let saves: KindAndBody[][] = [];
let talked: { sent: Record<string, unknown>; answer: (r: Partial<TalkAnswer> | string) => Promise<void> }[] = [];
let notes: { sent: unknown; ok: boolean }[] = [];
let notesWork = true;
let saveAnswer: { status: number; body: Record<string, unknown> };

/** The page editor with these sections, as /admin/edit/<page> has it. */
async function openEditor(blocks: KindAndBody[]) {
  document.body.innerHTML = `<script type="application/json" id="cms-composer-config"></script>
    <div id="errbar" hidden><span id="errmsg"></span><button id="retry"></button></div>
    <div class="editor"><section class="pane pane--edit"><h1>About Fostering</h1><span id="save" data-state="saved">Saved</span><button id="publish" disabled>Publish changes</button><p id="livenote"></p>
      <span id="seo-pill-search">Search: Good</span><span id="seo-pill-ai">AI: Good</span>
      <input id="seo-title" maxlength="200"><textarea id="seo-description" maxlength="320"></textarea><span id="seo-save-status" data-state="saved">Saved</span><p id="seo-save-error" hidden></p>
      <button id="seo-ai-btn">Suggest edits</button><p id="seo-ai-status" hidden></p><p id="seo-ai-error" hidden></p><div id="seo-ai-output" hidden></div>
      <ol id="composer"></ol><div id="palette"></div></section>
      <section class="pane pane--preview"><div class="preview__bar"></div><iframe id="preview"></iframe></section></div>`;
  $('#cms-composer-config').textContent = JSON.stringify({
    config: { palette: BLOCK_KINDS, single: null, numbered: false, addLabel: null }, specs: specsForEditor(), blocks, save: { url: '/save', body: {} }, publish: { url: '/publish', body: {} },
  });
  vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (url === '/save') { saves.push(body.blocks as KindAndBody[]); return Promise.resolve({ status: saveAnswer.status, json: () => Promise.resolve(saveAnswer.body) }); }
    if (url.includes('ai-talk')) {
      return new Promise((resolve) => {
        talked.push({ sent: body, answer: async (r) => {
          const result: TalkAnswer | undefined = typeof r === 'string' ? undefined : { reply: 'Done.', edits: [], leave: [], refused: [], remember: '', ...r };
          resolve({ status: result ? 200 : 502, json: () => Promise.resolve(result ? { ok: true, result } : { ok: false, error: r }) });
          await settle();
        } });
      });
    }
    if (url.includes('ai-notes')) { notes.push({ sent: body, ok: notesWork }); return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: notesWork, error: 'No luck.' }) }); }
    if (url.includes('ai-edits')) { asked.push(body); return Promise.resolve({ status: 200, json: () => Promise.resolve(answer) }); }
    return Promise.resolve({ status: 200, json: () => Promise.resolve({ ok: true }) });
  });
  vi.stubGlobal('matchMedia', () => ({ matches: false }));
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped editor scripts under test
  (new Function(editorScripts) as () => void)();
  initRichText();
  initSuggestEdits({ kind: 'page', path: '/about-fostering', standard: { title: 'About Fostering | Safe Harbours', description: 'Old description.' }, about: () => ({ focusPhrase: '', problems: [] }) });
  await settle();
}

/** The page in the preview, drawn from the form as the site's components mark it. */
function drawPage() {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc?.defaultView) throw new Error('no preview');
  const view = doc.defaultView as unknown as typeof globalThis;
  view.matchMedia = (() => ({ matches: true })) as unknown as typeof matchMedia;
  view.scrollTo = () => undefined;
  const fields = (scope: Element, attr: string) => [...scope.querySelectorAll<HTMLInputElement>(`[${attr}]`)]
    .map((box) => (box.matches('.rt-value') ? `<div data-cms-field="${box.getAttribute(attr)}">${box.value}</div>` : `<span data-cms-field="${box.getAttribute(attr)}">${box.value.replace(/</g, '&lt;')}</span>`)).join('');
  doc.body.innerHTML = [...document.querySelectorAll('#composer > [data-block]')].map((li, i) => `<section data-cms-block="${i}">${fields(li, 'data-field')}<ul>${[...li.querySelectorAll('[data-rep-item]')].map((item, n) => `<li data-cms-item="${n}">${fields(item, 'data-subfield')}</li>`).join('')}</ul></section>`).join('');
  const preview = $<HTMLIFrameElement>('#preview');
  Object.defineProperty(preview, 'contentDocument', { value: doc, configurable: true });
  preview.dispatchEvent(new Event('load'));
  return doc;
}

const result = (edits: AiEdits['edits'], more: Partial<AiEdits> = {}): AiEdits => ({ summary: 'A good start.', edits, questions: [], altEdits: [], tips: ['Add a photo description.'], model: 'm', ...more });
const suggest = async (r: AiEdits) => { answer = { ok: true, result: r }; $('#seo-ai-btn').click(); await settle(); };
const press = async (what: string) => { $(`.rv [data-rv-do="${what}"]`).click(); await settle(); };
const rows = () => [...document.querySelectorAll('.rv-list > li')].map((li) => (li.className.includes('sheet') ? 'open' : li.className.includes('is-no') ? 'no' : li.className.includes('is-done') ? 'yes' : 'wait'));
const box = (sel: string) => $<HTMLInputElement>(`#composer ${sel}`);
const parse = (b: KindAndBody) => ({ kind: b.kind, data: JSON.parse(b.body) as Record<string, unknown> });

const PAGE: KindAndBody[] = [
  { kind: 'hero', body: JSON.stringify({ lead: 'HOPE', heading: 'About Fostering', intro: '<p>We train you. <a href="/contact-us">Call us</a>.</p><p>Second one.</p>', bg: '' }) },
  { kind: 'faqs', body: JSON.stringify({ heading: 'Questions', items: [{ q: 'Who can foster?', a: '<p>Adults.</p>' }] }) },
  { kind: 'text', body: JSON.stringify({ html: '<p>Last words.</p>' }) },
];
const EDITS: AiEdits['edits'] = [
  { id: 'search-description', text: 'New description.', why: 'Complete sentence.', check: '' },
  { id: 's0.heading', text: 'About Fostering in Ontario', why: 'Says where.', check: '' },
  { id: 's0.intro~0', text: 'We train every family. <a href="/contact-us">Call us</a>.', why: 'Clearer.', check: '' },
  { id: 's0.intro~1', text: 'Second one, with 30 hours.', why: 'Concrete.', check: '“30 hours” isn’t anywhere on this page.' },
  { id: 's2.html~0', text: 'Closing words.', why: 'Shorter.', check: '' },
];
const QUESTION = { question: 'How do I start?', answer: 'Call us & we visit.', why: 'Often asked.', check: '' };

beforeEach(() => {
  asked = []; saves = []; talked = []; notes = []; notesWork = true;
  saveAnswer = { status: 200, body: { ok: true } };
  vi.stubGlobal('ClipboardEvent', class extends Event {});
  vi.stubGlobal('DragEvent', class extends Event {});
});
afterEach(() => {
  document.querySelector<HTMLElement>('.rv [data-rv-do="leave"]')?.click(); // or it goes on listening
  vi.unstubAllGlobals();
});

describe('the texts of the site’s own pages', () => {
  it.each(Object.keys(pages).filter((p) => p !== 'menu' && !LEGAL_PAGES.has(p)))('%s: each can be changed and put back, and the page is saved as it was', async (page) => {
    const stored = pages[page];
    await openEditor(stored);
    const texts = pageTexts('page', { title: '', description: '' });
    expect(new Set(texts.map((t) => t.id)).size).toBe(texts.length);
    for (const t of texts) expect(t.where, t.id).not.toBe('');
    // Every fourth one, to keep this quick; the text boxes are the site's own.
    const mine = texts.filter((t: TextSpot, i) => !t.fixed && t.text !== '' && i % 4 === 0);
    for (const t of mine) {
      const was = t.format === 'line' ? t.raw.trim() : t.text;
      expect(replaceIn(t, [was], ['Something else entirely']), t.id).toBe(true);
      expect(stillThere(t, [was]), t.id).toBe(false);
      expect(replaceIn(t, ['Something else entirely'], [t.raw]), t.id).toBe(true);
    }
    $<HTMLButtonElement>('#publish').disabled = false;
    $('#publish').click();
    await settle();
    const cleaned = cleanBlocks(saves.at(-1) ?? [], storedValues(stored));
    expect(cleaned.ok && cleaned.blocks.map(parse)).toEqual(stored.map(parse));
  });
});

describe('where the texts of other editors are', () => {
  it('a campaign page: its own search fields wait for Publish, and its section headings name what is under them', async () => {
    await openEditor([{ kind: 'heading', body: '{"text":"Our promise"}' }, { kind: 'text', body: '{"html":"<p>One.</p><ul><li>A</li><li>B</li></ul><p><a href=\\"/x\\">Go</a></p>"}' }, { kind: 'richSection', body: '{"html":"<p>Old</p>"}' }]);
    document.body.insertAdjacentHTML('beforeend', '<input data-page-meta="title" value="Join us"><input data-page-meta="description" value="">');
    expect(pageTexts('campaign', { title: 'x', description: '' }).map((t) => [t.where, t.text, t.fixed, t.live])).toEqual([
      ['Search title', 'Join us', false, false], ['Search description', '', false, false],
      ['Heading “Our promise”', 'Our promise', false, false],
      ['Text under “Our promise”, paragraph 1', 'One.', false, false], ['Text under “Our promise”, item 1', 'A', false, false], ['Text under “Our promise”, item 2', 'B', false, false],
      ['Text under “Our promise”, paragraph 2', '<a href="/x">Go</a>', true, false], // a button
    ]);
  });

  it('an article: by the heading each text is under', () => {
    document.body.innerHTML = '<input id="f-title" value="Who?"><textarea id="f-excerpt">Short.</textarea><input class="rt-value" id="f-body">';
    $<HTMLInputElement>('#f-body').value = '<p>Start.</p><h2>How</h2><p>One.</p><p>Two.</p><table><tbody><tr><td>Cell</td></tr></tbody></table><blockquote>Said.</blockquote>';
    expect(pageTexts('article', { title: '', description: '' }).map((t) => [t.id, t.where, t.fixed])).toEqual([
      ['title', 'Title', false], ['excerpt', 'Excerpt, also the search description', false], ['body~0', 'Opening text, paragraph 1', false],
      ['body~1', 'Heading “How”', false], ['body~2', 'Text under “How”, paragraph 1', false], ['body~3', 'Text under “How”, paragraph 2', false], ['body~other', 'Tables and quotes', true],
    ]);
  });
});

describe('what may not change', () => {
  it('the facts of a job, wherever its page keeps them, and one of two texts that read the same', async () => {
    await openEditor([
      { kind: 'jobApplication', body: JSON.stringify({ title: '', intro: '<p>Join us.</p>', hours: '' }) },
      { kind: 'largeList', body: JSON.stringify({ heading: 'At a glance', items: [{ heading: 'Hours', text: 'Weekdays only' }] }) },
      { kind: 'text', body: JSON.stringify({ html: '<p>Contact us.</p><p>Other.</p><p>Contact us.</p>' }) },
    ]);
    document.body.insertAdjacentHTML('beforeend', '<input data-page-meta="title" value="Youth worker"><input data-page-meta="description" value="">');
    expect(pageTexts('campaign', { title: '', description: '' }).filter((t) => t.fixed).map((t) => t.text)).toEqual(['Youth worker', 'At a glance', 'Hours', 'Weekdays only', 'Contact us.', 'Contact us.']);
  });
});

describe('asking', () => {
  it('sends the texts with what may not change marked, and shows what came back', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS));
    expect(asked[0]).toMatchObject({ kind: 'page', takesQuestions: true });
    const texts = asked[0].texts as { id: string; where: string; text: string }[];
    expect(texts.map((t) => [t.id, t.where])).toEqual([
      ['search-title', 'Search title'], ['search-description', 'Search description'],
      ['s0.lead', 'Small line above the title'], ['s0.heading', 'Page title'], ['s0.intro~0', 'Intro text, paragraph 1'], ['s0.intro~1', 'Intro text, paragraph 2'],
      ['s1.heading', 'Heading “Questions”'], ['s1.items0.q', 'Question “Who can foster?”'], ['s1.items0.a~0', 'Answer to “Who can foster?”'],
      ['s2.html~0', 'Text under “Questions”'],
    ]);
    expect(rows()).toEqual(['open', 'wait', 'wait', 'wait', 'wait']);
    expect($('.editor').className).toContain('is-reviewing');
    expect($('.rv-text').textContent).toContain('New description.');
    expect(saves).toEqual([]);
  });

  it.each([
    ['a window is open', () => { document.body.insertAdjacentHTML('beforeend', '<dialog open></dialog>'); }],
    ['someone is typing in the form', () => { box('[data-field="heading"]').focus(); }],
    ['someone is typing in a formatted box', () => { $('#composer .rt-editor').focus(); }],
    ['someone is typing on the page', () => { $('#preview').focus(); }],
  ])('waits to be opened when %s', async (_, start) => {
    await openEditor(PAGE);
    answer = { ok: true, result: result(EDITS) };
    $('#seo-ai-btn').click();
    start();
    await settle();
    expect(document.querySelector('.rv')).toBeNull();
    expect($('#seo-ai-status').textContent).toBe('Claude’s edits are ready.');
    document.querySelector('dialog')?.remove();
    $('#seo-ai-resume').click();
    await settle();
    expect(rows()[0]).toBe('open');
    expect($('#seo-ai-status').hidden).toBe(true);
  });

  it('says so when it fails or finds nothing, and stays in the form', async () => {
    await openEditor(PAGE);
    answer = { ok: false, error: 'Claude is busy right now.' };
    $('#seo-ai-btn').click();
    await settle();
    expect($('#seo-ai-error').textContent).toBe('Claude is busy right now.');
    await suggest(result([]));
    expect($('#seo-ai-status').textContent).toContain('no new wording');
    expect($('#seo-ai-output').textContent).toContain('Add a photo description.');
    expect(document.querySelector('.rv')).toBeNull();
    expect($<HTMLButtonElement>('#seo-ai-btn').disabled).toBe(false);
  });
});

describe('deciding', () => {
  it('accepts into the form, one after the other, and saves that', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS));
    expect($('.rv [data-rv-do="yes"]').textContent).toBe('Accept and go live'); // a main page's search description
    await press('yes');
    expect($<HTMLTextAreaElement>('#seo-description').value).toBe('New description.');
    expect($('.rv [data-rv-do="yes"]').textContent).toBe('Accept');
    await press('yes');
    await press('yes');
    expect(rows()).toEqual(['yes', 'yes', 'yes', 'open', 'wait']);
    expect($('.rv-check').textContent).toContain('30 hours');
    await settle(750);
    const data = parse(saves.at(-1)?.[0] ?? PAGE[0]).data;
    expect(data.heading).toBe('About Fostering in Ontario');
    expect((cleanBlocks(saves.at(-1) ?? [], new Set()) as { blocks: KindAndBody[] }).blocks[0].body).toContain('<p>We train every family. <a href=\\"/contact-us\\">Call us</a>.</p><p>Second one.</p>');
  });

  it('undoes an accepted edit and a discarded one, and leaves the text exactly as it was', async () => {
    await openEditor(PAGE);
    const before = [box('[data-field="heading"]').value, box('[data-field="intro"]').value];
    await suggest(result(EDITS));
    await press('no');
    await press('yes');
    await press('yes');
    expect(rows().slice(0, 3)).toEqual(['no', 'yes', 'yes']);
    for (const n of [2, 1, 0]) { $(`[data-rv-undo="${n}"]`).click(); await settle(); }
    expect(rows().filter((r) => r === 'open' || r === 'wait')).toHaveLength(5);
    expect(box('[data-field="heading"]').value).toBe(before[0]);
    expect(box('[data-field="intro"]').value).toBe(before[1]);
  });

  it('“Accept the rest” leaves what needs a look of its own', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS, { questions: [QUESTION] }));
    expect($('.rv-foot p').textContent).toBe('“Live at once”, “Check this” and “New” stay for you to decide.');
    await press('rest');
    expect(rows()).toEqual(['open', 'yes', 'yes', 'wait', 'wait', 'yes']);
    expect($<HTMLTextAreaElement>('#seo-description').value).toBe('');
    expect(document.querySelector('.rv [data-rv-do="rest"]')).toBeNull();
    await press('none');
    expect($('.rv h1').textContent).toBe('All edits reviewed');
    expect($('.rv-sub').textContent).toBe('3 accepted, 3 discarded');
  });

  it('adds a new question at the end of the list, and takes it away again', async () => {
    await openEditor(PAGE);
    await suggest(result([], { questions: [QUESTION] }));
    await press('yes');
    expect([...document.querySelectorAll<HTMLInputElement>('#composer [data-subfield="q"]')].map((q) => q.value)).toEqual(['Who can foster?', 'How do I start?']);
    expect([...document.querySelectorAll<HTMLInputElement>('#composer [data-subfield="a"]')].at(-1)?.value).toBe('<p>Call us &amp; we visit.</p>');
    $('[data-rv-undo="0"]').click();
    await settle();
    expect(document.querySelectorAll('#composer [data-subfield="q"]')).toHaveLength(1);
  });

  it('takes someone’s own words instead, but not empty ones', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 4)));
    await press('change');
    const words = $<HTMLTextAreaElement>('.rv-words');
    expect(words.value).toBe('About Fostering in Ontario');
    words.value = ' ';
    words.dispatchEvent(new Event('input', { bubbles: true }));
    expect($<HTMLButtonElement>('[data-rv-do="mine"]').disabled).toBe(true);
    words.value = 'Fostering\nwith us';
    words.dispatchEvent(new Event('input', { bubbles: true }));
    await press('mine');
    expect(box('[data-field="heading"]').value).toBe('Fostering with us');
    await press('change');
    const rich = $<HTMLInputElement>('.rv-sheet .rt-value');
    rich.closest('.rt')?.dispatchEvent(new CustomEvent('rt-set', { detail: '<p>One. <a href="/contact-us">Call us</a>.</p><p>Two.</p>' }));
    await press('mine');
    expect(pageTexts('page', { title: '', description: '' }).filter((t) => t.id.startsWith('s0.intro')).map((t) => t.text)).toEqual(['One. <a href="/contact-us">Call us</a>.', 'Two.', 'Second one.']);
    $('[data-rv-undo="1"]').click();
    await settle();
    expect(box('[data-field="intro"]').value).toBe('<p>We train you. <a href="/contact-us">Call us</a>.</p><p>Second one.</p>');
  });

  it('never writes over a text that has changed since', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2)));
    await press('leave');
    const heading = box('[data-field="heading"]');
    heading.value = 'My own title';
    heading.dispatchEvent(new Event('input', { bubbles: true }));
    $('#seo-ai-resume').click();
    await settle();
    expect($('.rv-check').textContent).toContain('no longer fits');
    expect(document.querySelector('.rv [data-rv-do="yes"]')).toBeNull();
    expect(heading.value).toBe('My own title');
  });

  it('publishes from the end of the review, and says when it is live', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2)));
    await press('yes');
    expect($('.rv-end p').textContent).toBe('Saving…');
    expect(document.activeElement).toBe($('.rv-end [data-rv-do="publish"]'));
    await settle(750);
    expect($('.rv-end p').textContent).toBe('Your draft has the new wording. Visitors see it once you publish.');
    expect($('.rv-end').textContent).toContain('Add a photo description.');
    expect(document.activeElement).toBe($('.rv-end [data-rv-do="publish"]')); // drawn again, and the cursor stayed
    await press('publish');
    await settle();
    expect($('.rv-end p').textContent).toBe('The new wording is on the live site.');
    expect(document.querySelector('.rv-end [data-rv-do="publish"]')).toBeNull();

    // Taken back after that: visitors still see it, so don't say that nothing changed.
    $('[data-rv-undo="0"]').click();
    await settle();
    await press('no');
    await settle(750);
    expect($('.rv-end p').textContent).toBe('Your draft has changes that visitors don’t see yet.');
    expect($<HTMLButtonElement>('.rv-end [data-rv-do="publish"]').disabled).toBe(false);
  });

  it('doesn’t claim that anything is saved when the save was refused', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2)));
    saveAnswer = { status: 409, body: { ok: false, error: 'Someone else changed this page.' } };
    await press('yes');
    await settle(750);
    expect($('.rv .save').textContent).toBe('Not saved');
    expect($('.rv-end p').textContent).toBe('Not everything is saved. The reason is above.');
    expect(document.querySelector('.rv-end [data-rv-do="publish"]')).toBeNull();
  });

  it('keeps someone’s unfinished words, and lets nothing else be decided meanwhile', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 4)));
    await press('change');
    const write = (text: string) => { const w = $<HTMLTextAreaElement>('.rv-words'); w.value = text; w.dispatchEvent(new Event('input', { bubbles: true })); };
    write('My own careful words');
    expect(document.querySelector('.rv-foot')).toBeNull();
    expect([...document.querySelectorAll<HTMLButtonElement>('.rv-row')].every((b) => b.disabled)).toBe(true);
    await press('leave');
    $('#seo-ai-resume').click();
    await settle();
    expect($<HTMLTextAreaElement>('.rv-words').value).toBe('My own careful words');
    await press('cancel');
    expect(document.querySelector('.rv-foot')).not.toBeNull();
    await press('rest');
    expect(box('[data-field="heading"]').value).toBe('About Fostering in Ontario');
  });

  it('keeps under the button only what is still of use', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 3)));
    await press('yes');
    await press('leave');
    expect($('#seo-ai-output').textContent).toContain('1 edit still to decide');
    expect($('#seo-ai-output').textContent).toContain('A good start.');
    $('#seo-ai-resume').click();
    await press('no');
    await press('leave');
    // All are decided: what Claude said about the old wording is out of date, its tips aren't.
    expect(document.querySelector('#seo-ai-resume')).toBeNull();
    expect($('#seo-ai-output').textContent).not.toContain('A good start.');
    expect($('#seo-ai-output details').textContent).toContain('Add a photo description.');
    await suggest(result(EDITS.slice(4), { tips: [] }));
    await press('yes');
    await press('leave');
    expect($('#seo-ai-output').hidden).toBe(true); // nothing to say, so no empty box
    expect(document.activeElement).toBe($('#seo-ai-btn'));
  });

  it('can’t swap the edits under an open review: the way back is gone while Claude is asked again', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 3)));
    await press('leave');
    expect($('#seo-ai-output').hidden).toBe(false);
    answer = { ok: false, error: 'Busy.' };
    $('#seo-ai-btn').click();
    expect($('#seo-ai-output').hidden).toBe(true);
    await settle();
    expect($('#seo-ai-output').hidden).toBe(false); // it failed: the old ones are still there
    await suggest(result(EDITS.slice(4)));
    expect(rows()).toEqual(['open']);
  });

  it('won’t take away a question that someone has rewritten since', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2), { questions: [QUESTION] }));
    $('[data-rv-open="1"]').click();
    await settle();
    await press('yes');
    expect(document.querySelector('[data-rv-undo="1"]')).not.toBeNull();
    await press('leave');
    const answers = [...document.querySelectorAll<HTMLInputElement>('#composer [data-subfield="a"]')];
    answers.at(-1)?.closest('.rt')?.dispatchEvent(new CustomEvent('rt-set', { detail: '<p>Written by hand.</p>' }));
    $('#seo-ai-resume').click();
    await settle();
    expect(document.querySelector('[data-rv-undo="1"]')).toBeNull();
    expect(answers.at(-1)?.value).toContain('Written by hand.');
  });

  it('nor one with something added to its answer', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2), { questions: [QUESTION] }));
    $('[data-rv-open="1"]').click();
    await settle();
    await press('yes');
    await press('leave');
    const last = [...document.querySelectorAll<HTMLInputElement>('#composer [data-subfield="a"]')].at(-1);
    last?.closest('.rt')?.dispatchEvent(new CustomEvent('rt-set', { detail: `${last.value}<blockquote>Evenings too.</blockquote>` }));
    $('#seo-ai-resume').click();
    await settle();
    expect(document.querySelector('[data-rv-undo="1"]')).toBeNull();
  });

  it('Undo never touches another paragraph that has come to read the same', async () => {
    await openEditor([{ kind: 'text', body: JSON.stringify({ html: '<p>Call today.</p><p>Contact us.</p><p>Third one.</p>' }) }]);
    await suggest(result([{ id: 's0.html~0', text: 'Contact us.', why: '', check: '' }, { id: 's0.html~2', text: 'Last one.', why: '', check: '' }]));
    await press('yes');
    await press('leave');
    $('#composer .rt').dispatchEvent(new CustomEvent('rt-set', { detail: '<p>My own revision.</p><p>Contact us.</p><p>Third one.</p>' }));
    $('#seo-ai-resume').click();
    await settle();
    expect(document.querySelector('[data-rv-undo="0"]')).toBeNull();
    await press('yes');
    expect(pageTexts('page', { title: '', description: '' }).filter((t) => t.id.startsWith('s0')).map((t) => t.text)).toEqual(['My own revision.', 'Contact us.', 'Last one.']);
    // Those words are gone from the page: don't say that they wait for Publish.
    await settle(750);
    expect($('.rv-end p').textContent).toBe('Your draft has the new wording. Visitors see it once you publish.'); // the last one stands
  });

  it('doesn’t credit an edit that someone has replaced', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2)));
    await press('yes');
    await press('leave');
    const heading = box('[data-field="heading"]');
    heading.value = 'My latest title';
    heading.dispatchEvent(new Event('input', { bubbles: true }));
    await settle(750);
    $('#publish').click();
    await settle();
    await suggest(result(EDITS.slice(4)));
    await press('no');
    expect($('.rv-end p').textContent).toBe('Nothing on the page was changed.');
  });

  it('keeps an answer someone wrote while its question is still empty', async () => {
    await openEditor(PAGE);
    await suggest(result([], { questions: [QUESTION] }));
    await press('change');
    const q = $<HTMLTextAreaElement>('.rv-words');
    q.value = '';
    q.dispatchEvent(new Event('input', { bubbles: true }));
    $('.rv-sheet .rt').dispatchEvent(new CustomEvent('rt-set', { detail: '<p>My careful answer.</p>' }));
    expect($<HTMLButtonElement>('[data-rv-do="mine"]').disabled).toBe(true);
    await press('leave');
    $('#seo-ai-resume').click();
    await settle();
    expect($<HTMLTextAreaElement>('.rv-words').value).toBe('');
    expect($<HTMLInputElement>('.rv-sheet .rt-value').value).toContain('My careful answer.');
    expect($<HTMLButtonElement>('[data-rv-do="mine"]').disabled).toBe(true);
  });

  it('says why someone’s own words can’t go in when the text has changed, and keeps them', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2)));
    await press('change');
    const words = $<HTMLTextAreaElement>('.rv-words');
    words.value = 'My words';
    words.dispatchEvent(new Event('input', { bubbles: true }));
    await press('leave');
    const heading = box('[data-field="heading"]');
    heading.value = 'Changed in the form';
    heading.dispatchEvent(new Event('input', { bubbles: true }));
    $('#seo-ai-resume').click();
    await settle();
    expect($('.rv-check').textContent).toContain('has changed since');
    expect($<HTMLTextAreaElement>('.rv-words').value).toBe('My words');
    expect($<HTMLButtonElement>('[data-rv-do="mine"]').disabled).toBe(true);
  });

  it('decides once on a double click, and a link in the wording leads nowhere', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1)));
    $('.rv [data-rv-do="yes"]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1 }));
    $('.rv [data-rv-do="yes"]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    expect(rows()).toEqual(['yes', 'open', 'wait', 'wait']);
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    $('.rv-text a').dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
  });

  it('keeps to the length a box takes, in Claude’s words and in someone’s own', async () => {
    await openEditor(PAGE);
    await suggest(result([{ ...EDITS[0], text: 'x'.repeat(321) }, { id: 'search-title', text: 'Fostering', why: '', check: '' }]));
    expect(rows()).toEqual(['open']);
    await press('change');
    expect($<HTMLTextAreaElement>('.rv-words').maxLength).toBe(200);
  });

  it('shows a question as words, never as markup', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2), { questions: [{ ...QUESTION, question: 'What is <img src=x alt="<" onerror=alert(1)> care?' }] }));
    expect($('.rv-row__words').textContent).toBe('What is <img src=x alt="<" onerror=alert(1)> care?');
    await press('yes');
    expect(document.querySelector('.rv img')).toBeNull();
  });
});

describe('talking about an edit', () => {
  const ask = () => $<HTMLTextAreaElement>('.rv-ask textarea');
  const write = (text: string) => { ask().value = text; ask().dispatchEvent(new Event('input', { bubbles: true })); };
  const enter = (over: KeyboardEventInit = {}) => { const e = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...over }); ask().dispatchEvent(e); return e; };
  const HEAD = { id: 's0.heading', question: '', why: 'Says where.', check: '' };

  it('sends the comment with the page and the open edits, and takes the new wording', async () => {
    await openEditor(PAGE);
    const doc = drawPage();
    await suggest(result(EDITS.slice(1), { questions: [QUESTION] }));
    expect($<HTMLButtonElement>('[data-rv-do="send"]').disabled).toBe(true);
    ask().focus();
    write('We aren’t only in Hamilton.');
    expect(enter({ shiftKey: true }).defaultPrevented).toBe(false); // a new line
    expect(enter({ isComposing: true }).defaultPrevented).toBe(false);
    expect(talked).toHaveLength(0);
    expect(enter().defaultPrevented).toBe(true);
    expect(talked[0].sent).toMatchObject({ kind: 'page', about: 's0.heading', talk: [{ from: 'you', text: 'We aren’t only in Hamilton.' }] });
    expect((talked[0].sent.texts as unknown[]).length).toBe(10);
    expect(talked[0].sent.open).toContainEqual({ id: 'question-0', question: 'How do I start?', text: 'Call us & we visit.' });
    expect($('.rv-wait').textContent).toBe('Claude is answering…');
    for (const what of ['yes', 'change', 'no']) expect($<HTMLButtonElement>(`.rv [data-rv-do="${what}"]`).disabled).toBe(true);
    write('And another thing'); // while Claude answers
    enter();
    expect(talked).toHaveLength(1);
    ask().setSelectionRange(3, 3);

    await talked[0].answer({ reply: 'I took <b>Hamilton</b> out.', edits: [{ ...HEAD, text: 'Fostering in Ontario' }, { id: 's0.intro~0', question: '', why: '', check: 'Look.', text: 'We train all. <a href="/contact-us">Call us</a>.' }] });
    expect($('.rv-log').textContent).toBe('YouWe aren’t only in Hamilton.ClaudeI took <b>Hamilton</b> out.Also updated: Intro text, paragraph 1.');
    expect($('.rv-updated').textContent).toBe('Updated');
    expect($('[data-cms-field="heading"]', doc).textContent).toContain('Fostering');
    expect($('.rv-say').textContent).toContain('I took <b>Hamilton</b> out.');
    expect([ask().value, document.activeElement === ask(), ask().selectionStart]).toEqual(['And another thing', true, 3]);
    await press('yes');
    expect(box('[data-field="heading"]').value).toBe('Fostering in Ontario');
    expect($('.rv-check').textContent).toBe('Look.');
    expect(ask().value).toBe('');
    $('[data-rv-undo="0"]').click();
    await settle();
    expect(box('[data-field="heading"]').value).toBe('About Fostering');
    expect(ask().value).toBe('And another thing');
  });

  it('rewords a question too', async () => {
    await openEditor(PAGE);
    await suggest(result([], { questions: [QUESTION] }));
    write('Shorter');
    $('[data-rv-do="send"]').click();
    await talked[0].answer({ edits: [{ id: 'question-0', question: 'How do I start?', text: 'Call <us> & go.', why: '', check: '' }] });
    await press('yes');
    expect([...document.querySelectorAll<HTMLInputElement>('#composer [data-subfield="a"]')].at(-1)?.value).toBe('<p>Call &lt;us&gt; &amp; go.</p>');
  });

  it('gives the comment back when there is no answer', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2)));
    write('Why?');
    enter();
    write('Please');
    await talked[0].answer('Claude is busy right now.');
    expect($('.rv-problem').textContent).toBe('Claude is busy right now.');
    expect(ask().value).toBe('Why?\nPlease');
    expect(document.querySelector('.rv-log')).toBeNull();
    expect($<HTMLButtonElement>('.rv [data-rv-do="yes"]').disabled).toBe(false);
  });

  it('never changes an edit that was decided on, or is being written, while Claude answered', async () => {
    await openEditor(PAGE);
    await suggest(result([EDITS[1], EDITS[2], EDITS[4]]));
    write('General comment');
    enter();
    $('[data-rv-open="1"]').click();
    await settle();
    await press('yes'); // the intro
    await press('change'); // the last words
    const own = $('.rv-sheet .rt');
    own.dispatchEvent(new CustomEvent('rt-set', { detail: '<p>My words.</p>' }));
    const news = (id: string) => ({ id, question: '', why: '', check: '', text: 'From Claude' });
    await talked[0].answer({ edits: [news('s0.heading'), news('s0.intro~0'), news('s2.html~0')] });
    expect(own.isConnected).toBe(true); // not drawn again under their fingers
    expect(box('[data-field="intro"]').value).toContain('We train every family.');
    await press('mine');
    expect(box('[data-field="html"]').value).toContain('My words.');
    await press('yes');
    expect(box('[data-field="heading"]').value).toBe('From Claude');
  });

  it('“Accept the rest” leaves the one Claude is still working on', async () => {
    await openEditor(PAGE);
    await suggest(result([EDITS[1], EDITS[2], EDITS[4]]));
    write('Hm');
    enter();
    await press('rest');
    expect(rows()).toEqual(['open', 'yes', 'yes']);
    await talked[0].answer({ edits: [{ ...HEAD, text: 'Better' }] });
    await press('yes');
    expect(box('[data-field="heading"]').value).toBe('Better');
  });

  it('says when the new wording broke a rule or is too long, and keeps the edit', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(0, 1)));
    write('Longer');
    enter();
    await talked[0].answer({ edits: [{ ...HEAD, id: 'search-description', text: 'x'.repeat(321) }] });
    expect($('.rv-log__note').textContent).toContain('This edit stays as it was.');
    expect(document.querySelector('.rv-updated')).toBeNull();
    write('Again');
    enter();
    expect(talked[1].sent.talk).toHaveLength(3);
    await talked[1].answer({ refused: ['search-description'] });
    expect(document.querySelectorAll('.rv-log__note')).toHaveLength(2);
    await press('yes');
    expect($<HTMLTextAreaElement>('#seo-description').value).toBe('New description.');
  });

  it('answers one comment at a time, and nothing decides on that edit meanwhile', async () => {
    await openEditor(PAGE);
    await suggest(result([EDITS[1], EDITS[2], EDITS[4]]));
    write('Hm');
    enter();
    $('[data-rv-open="1"]').click();
    await settle();
    write('And here?');
    expect($('.rv-wait').textContent).toBe('Claude is still answering your comment on “Page title”.');
    expect($<HTMLButtonElement>('[data-rv-do="send"]').disabled).toBe(true);
    enter();
    expect(talked).toHaveLength(1);
    await press('none');
    expect(rows()).toEqual(['open', 'no', 'no']);
    await talked[0].answer({ edits: [{ ...HEAD, text: 'Better' }, { ...HEAD, id: 's0.intro~0', text: 'Too late' }] });
    expect($('.rv-log__note').textContent).toBe('Not updated, because you decided on it meanwhile: Intro text, paragraph 1.');
    await press('yes');
    expect(box('[data-field="heading"]').value).toBe('Better');
  });

  it('says so too when another edit couldn’t take its new wording', async () => {
    await openEditor(PAGE);
    await suggest(result([EDITS[1], EDITS[2]]));
    write('Hm');
    enter();
    await talked[0].answer({ edits: [{ ...HEAD, text: 'Better' }], refused: ['s0.intro~0'] });
    expect($('.rv-log__note').textContent).toMatch(/^Not updated, because the new wording changed a link .*: Intro text, paragraph 1\.$/);
  });

  it('keeps the keyboard’s place when an answer is drawn', async () => {
    await openEditor(PAGE);
    await suggest(result([EDITS[1], EDITS[2]]));
    write('Note this');
    enter();
    $('[data-rv-open="1"]').focus();
    await talked[0].answer({ remember: 'Our office is in Hamilton.' });
    expect((document.activeElement as HTMLElement).dataset.rvOpen).toBe('1');
    // A button of the open edit, under its heading.
    write('And?');
    enter();
    $('[data-rv-do="none"]').focus();
    await talked[1].answer({ remember: 'Our office is in Hamilton.' });
    expect((document.activeElement as HTMLElement).dataset.rvDo).toBe('none');
    $('[data-rv-do="keep"]').focus();
    $('[data-rv-do="keep"]').click();
    expect(document.activeElement?.id).toBe('rv-now'); // that button is gone
    await settle();
    expect(document.activeElement?.id).toBe('rv-now');
  });

  it('says when Claude would now leave a text as it is, and leaves that to the person', async () => {
    await openEditor(PAGE);
    await suggest(result([EDITS[1], EDITS[2], EDITS[4]]));
    write('Leave it as it was');
    enter();
    await talked[0].answer({ leave: ['s0.heading', 's0.intro~0'] });
    expect($('.rv-sheet .rv-check').textContent).toContain('discard this edit');
    expect($('.rv-log__note').textContent).toBe('Claude would now leave as it is: Intro text, paragraph 1.');
    await press('rest');
    expect(rows()).toEqual(['open', 'wait', 'yes']);
    await press('no');
    expect(box('[data-field="heading"]').value).toBe('About Fostering');
  });

  it('remembers something only when told to', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 2)));
    const offer = async () => { write('Note this'); enter(); await talked.at(-1)?.answer({ remember: 'Our office is in Hamilton.' }); };
    await offer();
    expect($('.rv-keep strong').textContent).toBe('Our office is in Hamilton.');
    await press('forget');
    expect(document.querySelector('.rv-keep')).toBeNull();
    expect(notes).toEqual([]);
    notesWork = false;
    await offer();
    await press('keep');
    expect($('.rv-keep .rv-problem').textContent).toBe('No luck.');
    notesWork = true;
    await press('keep');
    expect(notes.at(-1)?.sent).toEqual({ add: 'Our office is in Hamilton.' });
    expect($('.rv-keep').textContent).toContain('Claude will remember this');
    expect($<HTMLAnchorElement>('.rv-keep a').target).toBe('_blank');
  });

  it('keeps a talk and an unsent comment when someone goes back to the form', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 3)));
    write('First');
    enter();
    await press('leave');
    await talked[0].answer({ edits: [{ ...HEAD, text: 'Meanwhile' }] });
    $('#seo-ai-resume').click();
    await settle();
    expect($('.rv-text').textContent).toContain('Meanwhile');
    expect($('.rv-log').textContent).toContain('First');
    write('Not sent');
    await press('leave');
    $('#seo-ai-resume').click();
    await settle();
    expect(ask().value).toBe('Not sent');
  });

  it('doesn’t ask for new edits over something unfinished', async () => {
    await openEditor(PAGE);
    await suggest(result(EDITS.slice(1, 3)));
    write('Not sent');
    await press('leave');
    $('#seo-ai-btn').click();
    await settle();
    expect(ask().value).toBe('Not sent');
    expect($('.rv-problem').textContent).toContain('You haven’t sent this yet.');
    write('');
    await press('change');
    $<HTMLTextAreaElement>('.rv-words').value = 'Mine';
    $('.rv-words').dispatchEvent(new Event('input', { bubbles: true }));
    await press('leave');
    $('#seo-ai-btn').click();
    await settle();
    expect($<HTMLTextAreaElement>('.rv-words').value).toBe('Mine');
    expect($('.rv-problem').textContent).toContain('You haven’t used this wording yet.');
    await press('cancel');
    expect(document.querySelector('.rv-problem')).toBeNull();
    await press('leave');
    await suggest(result(EDITS.slice(4)));
    expect(rows()).toEqual(['open']);
  });
});

describe('the page in the preview', () => {
  it('shows the marks, nobody can type on them, and is itself again afterwards', async () => {
    await openEditor(PAGE);
    const doc = drawPage();
    /** The page as text: every element with its attributes, in one order. */
    const page = () => [...doc.body.querySelectorAll('*')].map((el) => `${el.localName} ${el.getAttributeNames().sort().map((n) => `${n}=${el.getAttribute(n) ?? ''}`).join(' ')} ${el.children.length === 0 ? el.textContent : ''}`);
    const clean = page();
    const title = () => $('[data-cms-field="heading"]', doc);
    expect(title().getAttribute('contenteditable') ?? title().dataset.shOpens).not.toBeNull();
    await suggest(result(EDITS.slice(1), { questions: [QUESTION] }));
    expect(title().innerHTML).toBe('About Fostering <ins>in Ontario</ins>');
    expect(title().dataset.rvNow).toBe('');
    expect(title().hasAttribute('contenteditable')).toBe(false);
    expect($('[data-rv-new]', doc).textContent).toBe('How do I start?Call us & we visit.');
    const typed = vi.fn();
    doc.addEventListener('input', typed, true);
    title().dispatchEvent(new Event('input', { bubbles: true }));
    expect(typed).not.toHaveBeenCalled();
    expect(box('[data-field="heading"]').value).toBe('About Fostering');

    $('.rv-bar button:last-child').click(); // "New wording"
    expect(title().innerHTML).toBe('About Fostering in Ontario');
    $('.rv-bar button').click();
    $('[data-cms-field="intro"] p', doc).click(); // a click on a mark opens its edit
    await settle();
    expect(rows()).toEqual(['wait', 'open', 'wait', 'wait', 'wait']);

    await press('leave');
    expect(page()).toEqual(clean);
    expect(doc.querySelectorAll('del, ins')).toHaveLength(0);
  });

  it('keeps the marks when the page is drawn again from an older save', async () => {
    await openEditor(PAGE);
    drawPage();
    await suggest(result(EDITS.slice(1, 4)));
    await press('yes'); // newer than what the page is drawn from
    const again = drawPage();
    expect(again.querySelectorAll('ins').length).toBeGreaterThan(0);
    expect($('[data-cms-field="heading"]', again).textContent).toBe('About Fostering in Ontario');
  });

  it('keeps the marks of the other edits in a text when one of them is accepted', async () => {
    await openEditor(PAGE);
    const doc = drawPage();
    await suggest(result(EDITS.slice(2, 4)));
    await press('yes');
    const [first, second] = doc.querySelectorAll('[data-cms-field="intro"] p');
    expect(first.textContent).toBe('We train every family. Call us.');
    expect(first.querySelector('ins')).toBeNull();
    expect(second.innerHTML).toContain('<ins>');
  });
});

describe('legal pages, duplicate contact hero headings, and image alt edits', () => {
  it('marks legal page body texts fixed and labels a later contactHero heading as a section heading', async () => {
    await openEditor([
      { kind: 'hero', body: JSON.stringify({ heading: 'Book a call', intro: '<p>Fostering in Ontario.</p>' }) },
      { kind: 'contactHero', body: JSON.stringify({ heading: 'Contact Us today', description: '<p>Reach out.</p>' }) },
    ]);
    const texts = pageTexts('page', { title: 'Book | Safe Harbours', description: '' }, false);
    expect(texts.find((t) => t.id === 's1.heading')?.where).toBe('Heading “Contact Us today”');
    const legalTexts = pageTexts('page', { title: 'Privacy | Safe Harbours', description: '' }, true);
    expect(legalTexts.find((t) => t.id === 'search-description')?.fixed).toBe(false);
    expect(legalTexts.find((t) => t.id === 's0.heading')?.fixed).toBe(true);
    expect(legalTexts.find((t) => t.id === 's0.intro~0')?.fixed).toBe(true);
  });

  it('collects images missing alt text and lets editors accept, change, and undo alt descriptions', async () => {
    await openEditor([
      {
        kind: 'imageText',
        body: JSON.stringify({
          heading: 'Trauma-informed care',
          body: '<p>Support for families.</p>',
          img: { jpg: '/assets/uploads/2024/10/Frame-34130-2.jpg', w: 834, h: 468 },
        }),
      },
      {
        kind: 'imageText',
        body: JSON.stringify({
          heading: 'Already described',
          body: '<p>More support.</p>',
          img: { jpg: '/assets/uploads/2024/10/Frame-34130-3.jpg', w: 834, h: 468, alt: 'Existing alt' },
        }),
      },
    ]);
    const imgs = pageImages();
    expect(imgs.map((i) => [i.id, i.where])).toEqual([['img.s0.img', 'Image under “Trauma-informed care”']]);

    await suggest({
      summary: 'Good.',
      edits: [],
      questions: [],
      altEdits: [{ id: 'img.s0.img', alt: 'Two people embracing warmly', why: 'Describes the photo.' }],
      tips: [],
      model: 'm',
    });
    expect(asked[0].images).toEqual([{ id: 'img.s0.img', where: 'Image under “Trauma-informed care”', src: '/assets/uploads/2024/10/Frame-34130-2.jpg' }]);
    expect($('.rv-thumb').getAttribute('src')).toBe('/assets/uploads/2024/10/Frame-34130-2.jpg');
    await press('yes');
    const imgInput = $<HTMLInputElement>('#composer [data-block] input[data-picture="image"]');
    const imgAlt = () => (JSON.parse(imgInput.value) as { alt?: string }).alt;
    expect(imgAlt()).toBe('Two people embracing warmly');
    $('.rv-undo').click();
    await settle();
    expect(imgAlt()).toBeUndefined();
    await press('change');
    $<HTMLTextAreaElement>('.rv-words').value = 'Custom alt description';
    $('.rv-words').dispatchEvent(new Event('input', { bubbles: true }));
    expect($<HTMLButtonElement>('[data-rv-do="mine"]').disabled).toBe(false);
    await press('mine');
    expect(imgAlt()).toBe('Custom alt description');
    // Undo removes only `alt` and keeps any other field added to the same image object.
    imgInput.value = JSON.stringify({ ...(JSON.parse(imgInput.value) as Record<string, unknown>), w: 999 });
    $('.rv-undo').click();
    await settle();
    expect(JSON.parse(imgInput.value)).toMatchObject({ jpg: '/assets/uploads/2024/10/Frame-34130-2.jpg', w: 999 });
    expect(imgAlt()).toBeUndefined();
  });

  it('refuses to accept or undo an alt edit when the picture was replaced or removed', async () => {
    await openEditor([
      {
        kind: 'imageText',
        body: JSON.stringify({
          heading: 'Trauma-informed care',
          body: '<p>Support.</p>',
          img: { jpg: '/assets/uploads/2024/10/Frame-34130-2.jpg', w: 834, h: 468 },
        }),
      },
    ]);
    await suggest({
      summary: 'Good.',
      edits: [],
      questions: [],
      altEdits: [{ id: 'img.s0.img', alt: 'Old picture alt', why: 'Describes old photo.' }],
      tips: [],
      model: 'm',
    });
    const imgInput = $<HTMLInputElement>('#composer [data-block] input[data-picture="image"]');
    const replacement = { jpg: '/assets/uploads/2024/10/Frame-34130-3.jpg', w: 834, h: 468 };
    imgInput.value = JSON.stringify(replacement);
    await press('leave');
    $('#seo-ai-resume').click();
    await settle();
    expect(document.querySelector('[data-rv-do="yes"]')).toBeNull();
    expect($('.rv-check').textContent).toContain('This picture has changed');
    expect(JSON.parse(imgInput.value)).toEqual(replacement);

    imgInput.value = '{}';
    await press('leave');
    $('#seo-ai-resume').click();
    await settle();
    expect(document.querySelector('[data-rv-do="yes"]')).toBeNull();

    // After accepting on picture A, replacing it with picture B (even with the same alt) stops Undo from touching B.
    imgInput.value = JSON.stringify({ jpg: '/assets/uploads/2024/10/Frame-34130-2.jpg', w: 834, h: 468 });
    await press('leave');
    $('#seo-ai-resume').click();
    await settle();
    await press('yes');
    const swapped = { jpg: '/assets/uploads/2024/10/Frame-34130-3.jpg', w: 834, h: 468, alt: 'Old picture alt' };
    imgInput.value = JSON.stringify(swapped);
    $('.rv-undo').click();
    await settle();
    expect(document.querySelector('.rv-undo')).toBeNull();
    expect(JSON.parse(imgInput.value)).toEqual(swapped);
  });
});

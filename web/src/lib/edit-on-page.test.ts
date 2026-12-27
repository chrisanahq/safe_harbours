// @vitest-environment jsdom
//
// Runs the real script for typing on the page itself (public/assets/edit-on-page.js)
// on a page in a frame with its form beside it, as in the editors.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readWeb } from './seed-rows';

// Things a browser does and jsdom lacks.
Element.prototype.scrollIntoView = () => undefined;

interface Hooks { onPlace?: (box: Element) => void; onElsewhere?: (el: Element) => void }
const editOnPage = (doc: Document, fields: Map<Element, Element>, hooks?: Hooks) => {
  (window as unknown as { shEditOnPage: (d: Document, f: Map<Element, Element>, h?: Hooks) => void }).shEditOnPage(doc, fields, hooks);
};

const get = (root: ParentNode, sel: string) => {
  const el = root.querySelector<HTMLElement>(sel);
  if (!el) throw new Error(`nothing matches ${sel}`);
  return el;
};

const FORM = `
  <div><label>Heading</label><input id="heading" value="Our values"></div>
  <div class="rt"><div class="rt-editor" contenteditable="true" tabindex="0"><p>First words.</p><p>Second words here.</p></div><input type="hidden" id="text" class="rt-value"></div>
  <div><label>Question</label><input id="question" value="Why?"></div>`;
const PAGE = `<h2>Our values</h2><div class="text"><p>First words.</p>\n<p>Second words here.</p></div><details><summary>Why?</summary></details><img alt="">`;

/** Draw the page in a new frame, as a reload of the preview does. */
function draw(html = PAGE, hooks?: Hooks) {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  if (!doc) throw new Error('no frame');
  doc.body.innerHTML = html;
  editOnPage(doc, new Map([[get(doc, 'h2'), get(document, '#heading')], [get(doc, '.text'), get(document, '#text')], [get(doc, 'summary'), get(document, '#question')]]), hooks);
  return doc;
}
/** What the browser does when someone types: the text changes, then `input` is sent. */
const type = (el: Element, text: string) => { el.textContent = text; el.dispatchEvent(new Event('input', { bubbles: true })); };
const send = (el: Element, name: string, more: object = {}) => {
  const e = Object.assign(new Event(name, { bubbles: true, cancelable: true }), more);
  el.dispatchEvent(e);
  return e;
};
const cursor = (doc: Document, node: Node, at: number) => {
  doc.getSelection()?.collapse(node, at);
  doc.dispatchEvent(new Event('selectionchange'));
};

beforeEach(() => {
  document.body.innerHTML = FORM;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped editor script under test
  (new Function(readWeb('public/assets/edit-on-page.js')) as () => void)();
});

describe('typing on the page', () => {
  it('puts what is typed in a heading in its box, and tells the form', () => {
    const placed = vi.fn(), changed = vi.fn();
    const h = get(draw(PAGE, { onPlace: placed }), 'h2');
    const box = get(document, '#heading') as HTMLInputElement;
    document.body.addEventListener('input', changed);
    expect(h.getAttribute('contenteditable')).toBe('plaintext-only');
    expect(h.getAttribute('aria-label')).toBe('Heading');
    h.focus();
    expect(placed).toHaveBeenCalledWith(box);
    type(h, 'Our values & hopes');
    expect(box.value).toBe('Our values & hopes');
    expect(changed).toHaveBeenCalledTimes(1);
    h.innerHTML = '<br>'; // what a browser leaves when the last letter is deleted
    send(h, 'input');
    expect([box.value, h.innerHTML]).toEqual(['', '']);
  });

  it('keeps the site’s own keys out of it, and ends on Enter', () => {
    const doc = draw();
    const h = get(doc, 'h2');
    const sites = vi.fn(); // an FAQ question opens and closes on the space bar
    h.addEventListener('keydown', sites);
    h.focus();
    expect(send(h, 'keydown', { key: ' ' }).defaultPrevented).toBe(false);
    expect(sites).not.toHaveBeenCalled();
    expect(send(h, 'keydown', { key: 'Enter' }).defaultPrevented).toBe(true);
    expect(doc.activeElement).not.toBe(h);
  });

  it('stays one line of plain text', () => {
    const doc = draw();
    const h = get(doc, 'h2');
    const insert = vi.fn();
    Object.assign(doc, { execCommand: insert });
    for (const inputType of ['insertParagraph', 'insertLineBreak', 'formatBold', 'insertFromDrop']) expect(send(h, 'beforeinput', { inputType }).defaultPrevented).toBe(true);
    expect(send(h, 'beforeinput', { inputType: 'insertText' }).defaultPrevented).toBe(false);
    expect(send(h, 'paste', { clipboardData: { getData: () => 'one\r\n  two\n\nthree' } }).defaultPrevented).toBe(true);
    expect(insert).toHaveBeenCalledWith('insertText', false, 'one two three');
  });

  it('opens the box of formatted text at the word that was clicked', () => {
    const elsewhere = vi.fn();
    const doc = draw(PAGE, { onElsewhere: elsewhere });
    const p = get(doc, '.text p:last-child');
    expect(get(doc, '.text').hasAttribute('contenteditable')).toBe(false);
    cursor(doc, p.firstChild as Node, 7);
    p.click();
    expect(document.activeElement).toBe(get(document, '.rt-editor'));
    const at = document.getSelection();
    expect([at?.anchorNode?.textContent, at?.anchorOffset]).toEqual(['Second words here.', 7]);
    expect(elsewhere).not.toHaveBeenCalled();
    get(doc, 'img').click();
    expect(elsewhere).toHaveBeenCalledWith(get(doc, 'img'));
  });

  it('leaves a click that selected words alone, so they can be copied', () => {
    const doc = draw();
    const p = get(doc, '.text p');
    doc.getSelection()?.selectAllChildren(p);
    p.click();
    expect(document.activeElement).toBe(document.body);
  });

  it('edits a question in the form where the page’s own control would take the space bar', () => {
    const doc = draw();
    expect(get(doc, 'summary').hasAttribute('contenteditable')).toBe(false);
    get(doc, 'summary').click();
    expect(document.activeElement).toBe(get(document, '#question'));
  });

  it('puts the person back where they were typing when the page is redrawn under them', () => {
    const doc = draw();
    const h = get(doc, 'h2');
    h.focus();
    type(h, 'Our real values');
    cursor(doc, h.firstChild as Node, 8);
    const next = draw('<h2>Our real values</h2><div class="text"></div><summary></summary>');
    expect(next.activeElement).toBe(get(next, 'h2'));
    expect(next.getSelection()?.anchorOffset).toBe(8);
    // Not once they have left it.
    get(next, 'h2').blur();
    const last = draw();
    expect(last.activeElement).toBe(last.body);
  });
});

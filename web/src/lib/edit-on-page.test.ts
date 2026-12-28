// @vitest-environment jsdom
//
// Runs the real script for typing on the page itself (public/assets/edit-on-page.js)
// on a page in a frame with its form beside it, as in the editors.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readWeb } from './seed-rows';

// Things a browser does and jsdom lacks.
Element.prototype.scrollIntoView = () => undefined;

interface Hooks { onPlace?: (box: Element) => void; onOpen?: (box: Element) => void; onElsewhere?: (el: Element) => void }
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

/** A click with the pointer on a spot. Browsers move the selection there too, but not on a link. */
const clickAt = (doc: Document, node: Node, at: number, detail = 1) => {
  Object.assign(doc, { caretPositionFromPoint: () => ({ offsetNode: node, offset: at }) });
  node.parentElement?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail }));
};
/** The words around the cursor in the form's box, with a bar where it is. */
const cursorIn = () => {
  const c = document.getSelection();
  const words = c?.anchorNode?.textContent ?? '';
  return c?.isCollapsed ? `${words.slice(0, c.anchorOffset)}|${words.slice(c.anchorOffset)}` : c?.toString();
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
    // Enter and Escape while choosing a word belong to the keyboard (229 is Safari's way to say so).
    for (const more of [{ key: 'Enter', isComposing: true }, { key: 'Enter', keyCode: 229 }, { key: 'Escape', isComposing: true }]) send(h, 'keydown', more);
    expect(doc.activeElement).toBe(h);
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
    const elsewhere = vi.fn(), opened = vi.fn();
    const doc = draw(PAGE, { onElsewhere: elsewhere, onOpen: opened });
    expect(get(doc, '.text').hasAttribute('contenteditable')).toBe(false);
    clickAt(doc, get(doc, '.text p:last-child').firstChild as Node, 6);
    expect(document.activeElement).toBe(get(document, '.rt-editor'));
    expect(cursorIn()).toBe('Second| words here.');
    expect(opened).toHaveBeenCalledWith(get(document, '#text'));
    expect(elsewhere).not.toHaveBeenCalled();
    get(doc, 'img').click();
    expect(elsewhere).toHaveBeenCalledWith(get(doc, 'img'));
  });

  // The page holds the text as it is stored; the box leaves out the line breaks between
  // list items and after a <br>, and puts bare text in a paragraph.
  const STORED = '<p>Do you have:</p>\n<ul>\n<li>Food and <a href="/x">our guide</a></li>\n<li>Rent</li>\n</ul>\n<p>Two<br>\nlines</p>';
  const BOX = '<p>Do you have:</p><ul><li>Food and <a href="/x">our guide</a></li><li>Rent</li></ul><p>Two<br>lines</p>';
  it.each([
    ['a list item', STORED, BOX, 'Food and ', 2, 'Fo|od and '],
    ['the start of a list item', STORED, BOX, 'Rent', 0, '|Rent'],
    ['the end of a list item', STORED, BOX, 'Rent', 4, 'Rent|'],
    ['a word after a space', STORED, BOX, 'Food and ', 5, 'Food |and '],
    ['a link', STORED, BOX, 'our guide', 4, 'our |guide'],
    ['a line after a break', STORED, BOX, '\nlines', 4, 'lin|es'],
    ['text with no paragraph', '517 Upper Sherman<br>\nHamilton', '<p>517 Upper Sherman<br>Hamilton</p>', '\nHamilton', 4, 'Ham|ilton'],
  ])('finds the spot in %s', (_, page, box, words, at, expected) => {
    get(document, '.rt-editor').innerHTML = box;
    const doc = draw(`<h2></h2><div class="text">${page}</div><summary></summary>`);
    const texts = doc.createTreeWalker(get(doc, '.text'), NodeFilter.SHOW_TEXT);
    while (texts.nextNode() && texts.currentNode.nodeValue !== words);
    clickAt(doc, texts.currentNode, at);
    expect(cursorIn()).toBe(expected);
  });

  it('selects the same word in the box after a double click', () => {
    const doc = draw();
    const words = get(doc, '.text p:last-child').firstChild as Node;
    clickAt(doc, words, 9);
    doc.getSelection()?.setBaseAndExtent(words, 7, words, 12); // the browser picks out “words”
    get(document, '.rt-editor').blur(); // and moves the focus back to the page
    clickAt(doc, words, 9, 2);
    expect(document.activeElement).toBe(get(document, '.rt-editor'));
    expect(cursorIn()).toBe('words');
    // A triple click ends at the start of what follows.
    doc.getSelection()?.setBaseAndExtent(words, 0, get(doc, 'details'), 0);
    clickAt(doc, words, 9, 3);
    expect(cursorIn()).toBe('Second words here.');
  });

  it('goes by the click on a link, not by words selected before', () => {
    get(document, '.rt-editor').innerHTML = '<p>Help with rent.</p><p>Read our guide first.</p>';
    const doc = draw('<h2></h2><div class="text"><p>Help with rent.</p><p>Read <a href="/x">our guide</a> first.</p></div><summary></summary>');
    const rent = get(doc, '.text p').firstChild as Node, link = get(doc, '.text a').firstChild as Node;
    const press = (detail: number) => link.parentElement?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, detail }));
    doc.getSelection()?.setBaseAndExtent(rent, 10, rent, 14); // “rent”, from a double click or a drag
    press(1);
    clickAt(doc, link, 6);
    expect(document.activeElement).toBe(get(document, '.rt-editor'));
    expect(cursorIn()).toBe('Read our gu|ide first.');
    press(2);
    clickAt(doc, link, 6, 2);
    expect(cursorIn()).toBe('guide');
  });

  it('leaves words selected by dragging alone, so they can be copied', () => {
    const doc = draw();
    const p = get(doc, '.text p');
    doc.getSelection()?.selectAllChildren(p);
    clickAt(doc, p.firstChild as Node, 3);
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
    // A browser takes the focus away with the page: that is not leaving the text.
    next.defaultView?.dispatchEvent(new Event('pagehide'));
    get(next, 'h2').blur();
    const third = draw();
    expect(third.activeElement).toBe(get(third, 'h2'));
    // Not when they have gone on to the form meanwhile…
    get(document, '#question').focus();
    const fourth = draw();
    expect(fourth.activeElement).toBe(fourth.body);
    get(document, '#question').blur();
    // …nor once they have left it.
    get(fourth, 'h2').focus();
    get(fourth, 'h2').blur();
    const last = draw();
    expect(last.activeElement).toBe(last.body);
  });
});

describe('pictures on the page', () => {
  const setUp = (inside = '') => {
    document.body.insertAdjacentHTML('beforeend', '<input type="hidden" data-picture="background" id="photo"><input type="hidden" data-picture="image" id="picture">');
    const change = vi.fn();
    Object.assign(window, { shPictures: { change } });
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    if (!doc) throw new Error('no frame');
    doc.body.innerHTML = `<div class="hero">${inside}<div class="content"><h2>Our values</h2><a class="button">Go</a><form><p>Form</p></form></div><picture class="wide"><img></picture><picture class="narrow"><img></picture></div>`;
    editOnPage(doc, new Map([[get(doc, '.hero'), get(document, '#photo')], [get(doc, 'h2'), get(document, '#heading')], [get(doc, '.wide'), get(document, '#picture')], [get(doc, '.narrow'), get(document, '#picture')]]));
    const click = (sel: string) => {
      const at = get(doc, sel);
      for (const name of ['mousedown', 'click']) at.dispatchEvent(new MouseEvent(name, { bubbles: true, cancelable: true, detail: 1 }));
      return (change.mock.calls.splice(0) as [Element][]).map(([box]) => box.id);
    };
    return { doc, click };
  };

  it('open the library for the picture that was clicked, whichever copy of it', () => {
    const { click } = setUp();
    expect(click('.wide img')).toEqual(['picture']);
    expect(click('.narrow img')).toEqual(['picture']);
    expect(click('.content')).toEqual(['photo']); // the photo behind it
    for (const sel of ['form p', 'a.button', 'h2']) expect(click(sel), sel).toEqual([]);
  });

  it('leave a click alone that only ends typing', () => {
    const { doc, click } = setUp();
    get(doc, 'h2').focus();
    expect(click('.content')).toEqual([]);
    expect(click('.wide img')).toEqual(['picture']); // clearly meant for the picture
    get(doc, 'h2').blur();
    expect(click('.content')).toEqual(['photo']);
  });

  it('leave a photo alone that a video hides', () => {
    const { doc, click } = setUp('<div class="background-video"></div>');
    expect(click('.content')).toEqual(['photo']);
    Object.defineProperty(get(doc, '.background-video'), 'offsetHeight', { value: 500 });
    expect(click('.content')).toEqual([]);
  });
});

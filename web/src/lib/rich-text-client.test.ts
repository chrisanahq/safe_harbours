// @vitest-environment jsdom
//
// Runs the real formatted text box on a page like the admin's, and checks what
// it writes back to the form.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initRichText } from './rich-text-client';
import { sanitizeArticle, sanitizeRich } from './sanitize';

// Things a browser has and jsdom lacks: the text box tells pastes and drops apart
// by their event types, and measures the selection to keep it in view.
Range.prototype.getBoundingClientRect = () => new DOMRect();
class FakeClipboardEvent extends Event { clipboardData: unknown = null; }

const settle = () => new Promise((r) => setTimeout(r, 20));

async function open(html: string, attrs = '') {
  document.body.innerHTML = `<div class="pane--edit"><div class="rt" ${attrs}><div class="rt-toolbar">
    ${['bold', 'link', 'hr', 'h2', 'picture'].map((c) => `<button type="button" data-rt="${c}"></button>`).join('')}
    <button type="button" data-rt="undo" disabled></button><button type="button" data-rt="redo" disabled></button>
    </div><div class="rt-editor"></div><input type="hidden" class="rt-value"></div></div>`;
  const value = document.querySelector<HTMLInputElement>('.rt-value');
  const surface = document.querySelector<HTMLElement>('.rt-editor');
  if (!value || !surface) throw new Error('the box is missing');
  value.value = html;
  initRichText();
  await settle();
  const press = async (cmd: string) => { document.querySelector<HTMLButtonElement>(`[data-rt="${cmd}"]`)?.click(); await settle(); };
  /** Select from one text to another (the same one: that text). */
  const select = async (text: string, collapsed = false) => {
    const walker = document.createTreeWalker(surface, NodeFilter.SHOW_TEXT);
    let node = walker.nextNode();
    while (node && !node.textContent?.includes(text)) node = walker.nextNode();
    if (!node) throw new Error(`no text ${text}`);
    const at = node.textContent?.indexOf(text) ?? 0;
    surface.focus();
    const range = document.createRange();
    range.setStart(node, at);
    range.setEnd(node, collapsed ? at : at + text.length);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
  };
  const paste = async (clip: string) => {
    const event = new FakeClipboardEvent('paste', { bubbles: true, cancelable: true });
    event.clipboardData = { getData: (t: string) => (t === 'text/html' ? clip : ''), types: ['text/html'], files: [] };
    surface.dispatchEvent(event);
    await settle();
  };
  return { value, surface, press, select, paste };
}

beforeEach(() => {
  vi.stubGlobal('alert', vi.fn());
  vi.stubGlobal('prompt', vi.fn());
  vi.stubGlobal('ClipboardEvent', FakeClipboardEvent);
  vi.stubGlobal('DragEvent', class extends Event {});
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('the formatted text box', () => {
  it('undoes back to the stored text, and no further, then redoes', async () => {
    const box = await open('<p>Hello there</p>');
    await box.select('Hello');
    await box.press('bold');
    expect(box.value.value).toMatch(/<strong[^>]*>Hello<\/strong>/);
    await box.press('undo');
    expect(box.value.value).toBe('<p>Hello there</p>');
    expect(document.querySelector<HTMLButtonElement>('[data-rt="undo"]')?.disabled).toBe(true);
    await box.press('undo');
    expect(box.surface.textContent).toBe('Hello there');
    await box.press('redo');
    expect(box.value.value).toMatch(/<strong[^>]*>Hello<\/strong>/);
  });

  it('does not take the cursor when a page is opened', async () => {
    getSelection()?.removeAllRanges(); // an earlier test's
    await open('<p>Hello there</p>');
    expect(getSelection()?.rangeCount).toBe(0);
  });

  it('keeps a dividing line when the text around it is edited', async () => {
    const box = await open('<p>One</p><hr><p>Two</p>');
    await box.select('One');
    await box.press('bold');
    expect(box.value.value).toMatch(/One.*<hr>.*Two/);
  });

  it('shows where a link goes, and completes a new address', async () => {
    const box = await open('<p>See <a href="/our-story">our story</a> today</p>');
    vi.mocked(prompt).mockReturnValue('contact-us');
    await box.select('our story');
    await box.press('link');
    expect(vi.mocked(prompt).mock.calls[0][1]).toBe('/our-story');
    expect(box.value.value).toContain('href="/contact-us"');
  });

  it('can undo a new address given to one word of a link', async () => {
    const stored = '<p>Please <a href="https://old.example.org/form">fill in the form</a> today.</p>';
    const box = await open(stored);
    vi.mocked(prompt).mockReturnValue('/contact-us');
    await box.select('form');
    await box.press('link');
    expect(box.value.value).toContain('/contact-us');
    await box.press('undo');
    expect(box.value.value).toBe(stored);
  });

  it('finds a link in the middle of the selection, and a blank answer to a new link changes nothing', async () => {
    const stored = '<p>Call <a href="tel:+19055550100">us</a> today</p>';
    const box = await open(stored);
    const [first, last] = [box.surface.querySelector('span')?.firstChild, [...box.surface.querySelectorAll('span')].at(-1)?.firstChild];
    if (!first || !last) throw new Error('text not found');
    const range = document.createRange();
    range.setStart(first, 0);
    range.setEnd(last, 3);
    getSelection()?.removeAllRanges();
    getSelection()?.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    vi.mocked(prompt).mockReturnValue(null);
    await box.press('link');
    expect(vi.mocked(prompt).mock.calls[0][1]).toBe('tel:+19055550100');
    vi.mocked(prompt).mockReturnValue('');
    await box.select('Call');
    await box.press('link');
    expect(box.value.value).toBe(stored);
  });

  it('asks for words first, and refuses an address it cannot use', async () => {
    const box = await open('<p>Plain words</p>');
    await box.select('Plain', true);
    await box.press('link');
    expect(prompt).not.toHaveBeenCalled();
    expect(alert).toHaveBeenCalledTimes(1);
    vi.mocked(prompt).mockReturnValue('javascript:alert(1)');
    await box.select('Plain');
    await box.press('link');
    expect(alert).toHaveBeenCalledTimes(2);
    expect(box.value.value).toBe('<p>Plain words</p>');
  });

  it('turns a pasted main heading into one the site keeps, and a Word list into a list', async () => {
    const box = await open('<p>Start</p>');
    await box.select('Start');
    await box.paste('<h1>Big</h1><p>Text</p>');
    expect(box.value.value).toContain('<h2>');
    expect(box.value.value).not.toContain('<h1>');
    await box.select('Text');
    await box.paste("<p style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·&nbsp;</span>One</p><p style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>·&nbsp;</span>Two</p>");
    expect(box.value.value.match(/<li/g)).toHaveLength(2);
  });

  it('keeps the numbers of steps pasted from Word through the save', async () => {
    const box = await open('<p>Start</p>');
    await box.select('Start');
    const step = (n: number, text: string) => `<p style='mso-list:l0 level1 lfo1'><span style='mso-list:Ignore'>${n}.&nbsp;</span>${text}</p>`;
    await box.paste(`${step(1, 'Call')}<p>We answer.</p>${step(2, 'Meet')}`);
    expect(sanitizeRich(box.value.value)).toMatch(/<ol>.*Call.*<\/ol><p>We answer\.<\/p><ol start="2">.*Meet/);
  });

  it.each([
    ['between two steps', 'aa', '<ol><li>aaq</li></ol><p>r</p><ol start="2"><li>bb<ol><li>xx</li><li>yy</li></ol></li><li>cc</li></ol>'],
    ['at a step with steps under it, which stay with it', 'bb', '<ol><li>aa</li><li>bbq<ol><li>xx</li><li>yy</li></ol></li></ol><p>r</p><ol start="3"><li>cc</li></ol>'],
    ['between the steps under it', 'xx', '<ol><li>aa</li><li>bb<ol><li>xxq</li></ol><p>r</p><ol start="2"><li>yy</li></ol></li><li>cc</li></ol>'],
  ])('repeats no number when text is pasted into a numbered list: %s', async (_, text, expected) => {
    const stored = '<ol><li>aa</li><li>bb<ol><li>xx</li><li>yy</li></ol></li><li>cc</li></ol>';
    const box = await open(stored);
    for (const clip of ['<p>q</p><p>r</p>', "<p>q</p><p>r</p><!-- <p style='mso-list:l0 level1 lfo1'> -->"]) { // the second one as from Word
      await box.select(text);
      getSelection()?.collapseToEnd();
      document.dispatchEvent(new Event('selectionchange'));
      await settle();
      await box.paste(clip);
      expect(sanitizeRich(box.value.value)).toBe(expected);
      await box.press('undo');
      expect(box.value.value).toBe(stored);
    }
  });

  it.each([
    ['before its words', true, '<ol><li>aa</li><li>q</li><li>m</li><li>nbdb<ol><li>xx</li><li>yy</li></ol></li><li>cc</li></ol>'],
    ['in the middle of them', false, '<ol><li>aa</li><li>bq</li><li>m</li><li>ndb<ol><li>xx</li><li>yy</li></ol></li><li>cc</li></ol>'],
  ])('leaves the steps under a step with the end of its words when a list is pasted %s', async (_, start, expected) => {
    const box = await open('<ol><li>aa</li><li>bdb<ol><li>xx</li><li>yy</li></ol></li><li>cc</li></ol>');
    await box.select(start ? 'bdb' : 'db', true);
    await box.paste('<p>q</p><ol><li>m</li><li>n</li></ol>');
    expect(sanitizeRich(box.value.value)).toBe(expected);
  });

  it('keeps the selected words when nothing of what is pasted can be put in', async () => {
    const box = await open('<p>one two</p><p>three</p>');
    const theirs = '<img src="https://other.example/a.jpg" alt="x">';
    for (const clip of [theirs, `<a href="https://other.example/">${theirs}</a>`, `<p>${theirs}</p>`, `<ul><li>${theirs}</li></ul>`, `<p>${theirs}</p><!-- <p style='mso-list:l0 level1 lfo1'> -->`]) {
      await box.select('two');
      await box.paste(clip);
      expect([...box.surface.children].map((c) => c.textContent), clip).toEqual(['one two', 'three']);
      expect(box.surface.querySelector('a'), clip).toBeNull();
    }
    // A table refuses another one inside it, and all that was copied with it.
    const table = await open('<table><tbody><tr><td>one two</td><td>x</td></tr></tbody></table>', 'data-rt-tables');
    await table.select('two', true); // a click in the cell comes first
    await table.select('two');
    await table.paste('<p>q</p><table><tbody><tr><td>t</td></tr></tbody></table>');
    expect(table.surface.textContent).toBe('one twox');
  });
});

describe('pictures in an article', () => {
  const SRC = '/media/uploads/0f8fad5b-d9cb-469f-a165-70867728950e-600.jpg';
  const FIGURE = `<figure><img src="${SRC}" alt="A boat" width="600" height="400"></figure>`;
  const article = (html: string) => open(html, 'data-rt-pictures data-rt-tables');
  /** The kinds of blocks a text is stored as, empty paragraphs marked. */
  const shape = (html: string) => {
    const at = document.createElement('div');
    at.innerHTML = sanitizeArticle(html);
    return [...at.children].map((c) => c.localName + (c.textContent || c.localName === 'figure' ? '' : ' (empty)') + (c.getAttribute('start') ? ` from ${c.getAttribute('start')}` : ''));
  };
  /** What is stored, block by block, with the words of each and the items of a list. */
  const blocks = (html: string) => {
    const at = document.createElement('div');
    at.innerHTML = sanitizeArticle(html);
    const words = (c: Element) => { c.querySelectorAll('figure').forEach((f) => { f.textContent = '[figure]'; }); return c.textContent; };
    return [...at.children].map((c) => (c.localName === 'figure' ? 'figure' : `${c.localName}${c.getAttribute('start') ?? ''}:${/^[ou]l$/.test(c.localName) ? [...c.children].map(words).join() : words(c)}`)).join(' ');
  };
  const choose = () => { vi.stubGlobal('shPictures', { choose: () => Promise.resolve({ src: SRC, alt: 'A boat', img: { w: 600, h: 400 } }) }); };

  it('stay as they are however often the article is opened and edited', async () => {
    let stored = `${FIGURE}<p>One</p>${FIGURE}${FIGURE}<p>Two</p>${FIGURE}`;
    for (let day = 0; day < 4; day++) {
      const box = await article(stored);
      await box.select('One');
      await box.press('bold');
      expect(box.value.value).not.toBe(stored);
      stored = sanitizeArticle(box.value.value);
      expect(stored).toContain(FIGURE);
      expect(shape(stored)).toEqual(['figure', 'p', 'figure', 'figure', 'p', 'figure']);
    }
  });

  it.each([
    ['at the end of a paragraph', '<p>One</p><p>Two</p>', 'One', 3, 'p:One figure p:Two'],
    ['at the start of one', '<p>One</p><p>Two</p>', 'Two', 0, 'p:One figure p:Two'],
    ['in the middle of one, which stays whole', '<p>One</p><p>Two <strong>and</strong> three</p><p>Four</p>', 'and', 0, 'p:One p:Two and three figure p:Four'],
    ['at the start of a heading', '<p>One</p><h2>Two</h2>', 'Two', 0, 'p:One figure h2:Two'],
    ['at the start of a quote', '<p>One</p><blockquote>Two</blockquote>', 'Two', 0, 'p:One figure blockquote:Two'],
    ['at the end of the text', '<p>One</p>', 'One', 3, 'p:One figure p:'],
    ['in a step', '<ol><li>a</li><li>b</li><li>c</li></ol>', 'b', 1, 'ol:a,b figure ol3:c'],
    ['at the start of a step', '<ol><li>a</li><li>b</li><li>c</li></ol>', 'b', 0, 'ol:a figure ol2:b,c'],
    ['at the start of the first step', '<ol><li>a</li><li>b</li></ol>', 'a', 0, 'figure ol:a,b'],
    ['in the last step', '<ol><li>a</li><li>b</li></ol><p>One</p>', 'b', 1, 'ol:a,b figure p:One'],
    ['in the last step, with nothing after it', '<ol><li>a</li><li>b</li></ol>', 'b', 1, 'ol:a,b figure p:'],
    ['at the start of a bullet', '<ul><li>a</li><li>b</li></ul>', 'b', 0, 'ul:a figure ul:b'],
    ['in a list that starts at 4', '<ol start="4"><li>a</li><li>b</li></ol>', 'a', 1, 'ol4:a figure ol5:b'],
    ['in a step with bullets under it', '<ol><li>a</li><li>b<ul><li>x</li><li>y</li></ul></li><li>c</li></ol>', 'b', 1, 'ol:a,bxy figure ol3:c'],
    ['in the last of those bullets', '<ol><li>a</li><li>b<ul><li>x</li><li>y</li></ul></li><li>c</li></ol>', 'y', 1, 'ol:a,bxy figure ol3:c'],
    ['between two lists', '<ol><li>a</li></ol><p>One</p><ol><li>b</li></ol>', 'One', 3, 'ol:a p:One figure ol:b'],
    ['in a table', '<table><tbody><tr><td><p>x</p></td><td><p>y</p></td></tr></tbody></table><p>One</p>', 'x', 1, 'table:x[figure]y p:One'],
  ])('go below what the cursor is in, or above it at its start, with no gap: %s', async (_, html, text, offset, expected) => {
    choose();
    const box = await article(html);
    await box.select(text, true);
    const s = getSelection();
    s?.collapse(s.anchorNode, s.anchorOffset + offset);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    await box.press('picture');
    await settle();
    expect(blocks(box.value.value)).toBe(expected);
    await box.press('undo');
    expect(box.value.value).toBe(html);
  });

  it.each([
    ['a paragraph', '<p>One</p><p><br></p><p>Two</p>', 'p:nth-child(2)', 'p:One figure p:Two'],
    ['the only one', '', 'p', 'figure p:'],
    ['a heading', '<h2><br></h2><p>Two</p>', 'h2', 'figure p:Two'],
    ['a step', '<ol><li>a</li><li></li><li>c</li></ol>', 'li:nth-child(2)', 'ol:a figure ol2:c'],
    ['the last step', '<ol><li>a</li><li></li></ol><p>Two</p>', 'li:nth-child(2)', 'ol:a figure p:Two'],
    ['the only step', '<ol><li></li></ol><p>Two</p>', 'li', 'figure p:Two'],
    ['one between two lists, whose numbers stay', '<ol><li>a</li></ol><p><br></p><ol><li>b</li></ol>', 'p', 'ol:a figure ol:b'],
  ])('take the place of an empty one: %s', async (_, html, sel, expected) => {
    choose();
    const box = await article(html);
    box.surface.focus();
    getSelection()?.collapse(box.surface.querySelector(sel), 0);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    await box.press('picture');
    await settle();
    expect(blocks(box.value.value)).toBe(expected);
  });

  const IMG = `<img src="${location.origin}${SRC}" alt="A boat" width="600" height="400">`;
  it.each([
    ['at the end of a step', '<ol><li>aa</li><li>bb</li></ol>', 'aa', 2, 2, IMG, 'ol:aa figure ol2:bb'],
    ['after the third of four', '<ol><li>aa</li><li>bb</li><li>cc</li><li>dd</li></ol>', 'cc', 2, 2, IMG, 'ol:aa,bb,cc figure ol4:dd'],
    ['at the end of a step with bullets under it', '<ol><li>aa<ul><li>xx</li></ul></li><li>bb</li></ol>', 'aa', 2, 2, IMG, 'ol:aaxx figure ol2:bb'],
    ['in the middle of a paragraph', '<p>aaaa</p><p>zz</p>', 'aaaa', 2, 2, `<figure>${IMG}</figure>`, 'p:aaaa figure p:zz'],
    ['in a paragraph of its own, in the middle of a step', '<ol><li>aaaa</li><li>bb</li></ol>', 'aaaa', 2, 2, `<p>${IMG}</p>`, 'ol:aaaa figure ol2:bb'],
    ['two at once, copied from a browser', '<p>aa</p><p>zz</p>', 'aa', 2, 2, `<html>\n<body>\n<!--StartFragment-->${IMG}\n${IMG}<!--EndFragment-->\n</body>\n</html>`, 'p:aa figure figure p:zz'],
    ['over selected words, which it replaces', '<p>aa bb</p><p>zz</p>', 'aa bb', 2, 5, IMG, 'p:aa figure p:zz'],
    ['over a whole paragraph', '<p>aa</p><p>zz</p>', 'aa', 0, 2, IMG, 'figure p:zz'],
    ['inside a link and a box', '<p>aa</p><p>zz</p>', 'aa', 2, 2, `<a href="/a"><div>${IMG}</div></a>`, 'p:aa figure p:zz'],
  ])('pasted go where the button would put them: %s', async (_, html, text, from, to, clip, expected) => {
    const box = await article(html);
    await box.select(text);
    const node = getSelection()?.anchorNode;
    if (!node) throw new Error('nothing is selected');
    getSelection()?.setBaseAndExtent(node, from, node, to);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    await box.paste(clip);
    expect(blocks(box.value.value)).toBe(expected);
    await box.press('undo');
    expect(box.value.value).toBe(html);
  });

  const STEPS = '<ol><li>aa</li><li>bb</li><li>cc</li></ol>';
  it.each([
    ['at the end of a step', STEPS, 'aa', 2, 2, `<p>q</p>${IMG}<p>r</p>`, 'ol:aaq figure p:r ol2:bb,cc'],
    ['with the picture last', STEPS, 'bb', 2, 2, `<p>q</p>${IMG}`, 'ol:aa,bbq figure ol3:cc'],
    ['with the picture first', STEPS, 'aa', 2, 2, `${IMG}<p>r</p>`, 'ol:aa figure p:r ol2:bb,cc'],
    ['with the picture in the words', STEPS, 'aa', 2, 2, `<p>q${IMG}</p><p>r</p>`, 'ol:aaq figure p:r ol2:bb,cc'],
    ['in the middle of a step', STEPS, 'bb', 1, 1, `<p>q</p>${IMG}`, 'ol:aa,bq figure ol3:b,cc'],
    ['in a list that starts at 4', '<ol start="4"><li>aa</li><li>bb</li></ol>', 'aa', 2, 2, `<p>q</p>${IMG}<p>r</p>`, 'ol4:aaq figure p:r ol5:bb'],
    ['at a step with steps under it', '<ol><li>aa<ol><li>xx</li><li>yy</li></ol></li><li>bb</li></ol>', 'aa', 2, 2, `<p>q</p>${IMG}<p>r</p>`, 'ol:aaqxxyy figure p:r ol2:bb'],
    ['at the last step, with steps under it', '<ol><li>aa<ol><li>xx</li></ol></li></ol><p>zz</p>', 'aa', 2, 2, `<p>q</p>${IMG}<p>r</p>`, 'ol:aaqxx figure p:r p:zz'],
    ['steps with a picture between them, which join the list', STEPS, 'aa', 2, 2, `<ol><li>m</li></ol>${IMG}<ol start="2"><li>n</li></ol>`, 'ol:aa,m figure ol3:n,bb,cc'],
    ['a list of its own between two paragraphs', STEPS, 'aa', 2, 2, `${IMG}<ol><li>m</li><li>n</li></ol><p>r</p>`, 'ol:aa figure ol:m,n p:r ol2:bb,cc'],
    ['a list of its own after the last step', STEPS, 'cc', 2, 2, `${IMG}<ol><li>m</li><li>n</li></ol>`, 'ol:aa,bb,cc figure ol:m,n'],
    ['at the start of the first step, whose words leave the list', '<ol><li>aa<ol><li>xx</li></ol></li><li>bb</li></ol>', 'aa', 0, 0, `${IMG}<p>r</p>`, 'figure p:raa ol:xx,bb'],
    ['in a list with bullets', '<ul><li>aa<ul><li>xx</li></ul></li><li>bb</li></ul>', 'aa', 2, 2, `<p>q</p>${IMG}<p>r</p>`, 'ul:aaqxx figure p:r ul:bb'],
  ])('pasted together with text leave the numbers of a list as they were: %s', async (_, html, text, from, to, clip, expected) => {
    const box = await article(html);
    await box.select(text);
    const node = getSelection()?.anchorNode;
    if (!node) throw new Error('nothing is selected');
    getSelection()?.setBaseAndExtent(node, from, node, to);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    await box.paste(clip);
    expect(blocks(box.value.value)).toBe(expected);
    await box.press('undo');
    expect(box.value.value).toBe(html);
  });

  it('pasted with text over the end of a list and the words below it go on counting too', async () => {
    const box = await article('<ol><li>aa</li><li>bb</li></ol><p>zz</p><p>yy</p>');
    const [first, last] = ['aa', 'zz'].map((t) => [...box.surface.querySelectorAll('span')].find((s) => s.textContent === t)?.firstChild);
    if (!first || !last) throw new Error('text not found');
    await box.select('aa');
    getSelection()?.setBaseAndExtent(first, 1, last, 1);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    await box.paste(`<p>q</p>${IMG}`);
    expect(blocks(box.value.value)).toBe('ol:aq figure ol2:z p:yy');
  });

  it('go at the end when the cursor was never in the text', async () => {
    choose();
    const box = await article('<p>One</p>');
    await box.press('picture');
    await settle();
    expect(blocks(box.value.value)).toBe('p:One figure p:');
  });

  it.each([
    ['as a section draws it', (img: string) => `<div><p>x</p><picture><source srcset="x">${img}</picture><p>y</p></div>`, /^p:One ?x figure p:y$/],
    ['in a link', (img: string) => `<p>x</p><p><a href="/a">${img}</a></p><p>y</p>`, /^p:One ?x figure p:y$/],
    ['in the words, two of them', (img: string) => `<p>x</p><p>before ${img}${img.replace('A boat', 'Two')} after</p><p>y</p>`, /^p:One ?x p:before ? ?after figure figure p:y$/],
    ['in a step', (img: string) => `<p>x</p><ol><li>a ${img}</li><li>b</li></ol><p>y</p>`, /^p:One ?x ol:a ? figure ol2:b p:y$/],
  ])('pasted from a page of this site gain no blank lines: %s', async (_, clip, expected) => {
    const box = await article('<p>One</p>');
    await box.select('One');
    getSelection()?.collapseToEnd();
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    await box.paste(clip(`<img src="${location.origin}${SRC}" alt="A boat" width="600" height="400">`));
    const stored = sanitizeArticle(box.value.value);
    expect(blocks(stored)).toMatch(expected);
    if (stored.includes('"Two"')) expect(stored.indexOf('"A boat"')).toBeLessThan(stored.indexOf('"Two"'));
    const again = await article(stored);
    await again.select('x');
    await again.press('bold');
    expect(blocks(again.value.value)).toMatch(expected);
  });

  it.each([
    ['a line break before a picture', `A<br>${FIGURE}`],
    ['a blank line before a picture', `A<br><br>${FIGURE}`],
    ['a line break before a paragraph', 'A<br><p>B</p>'],
    ['a blank line at the start', '<br><p>B</p>'],
    ['a blank line at the end', 'A<br><br>'],
    ['nothing', '<br>'],
  ])('and line breaks in a table cell stay as they are however often it is saved: %s', async (_, cell) => {
    let stored = `<p>One</p><table><tbody><tr><td>${cell}</td><td>x</td></tr></tbody></table>`;
    for (let day = 0; day < 3; day++) {
      const box = await article(stored);
      await box.select('One', true);
      await box.paste('<p>More</p>');
      expect(box.value.value).not.toBe(stored);
      stored = sanitizeArticle(box.value.value);
      expect(stored).toContain(`<td>${cell}</td>`);
    }
  });

  it('come along when copied from this site, and only then', async () => {
    const box = await article('<p>One</p>');
    await box.select('One', true);
    await box.paste(`<figure><picture><source srcset="x"><img src="${location.origin}${SRC}" alt="A boat" width="600" height="400"></picture></figure><p>ours</p><figure><img src="https://evil.example${SRC}"><figcaption>theirs</figcaption></figure>`);
    const stored = sanitizeArticle(box.value.value);
    expect(stored.match(/<img[^>]*>/g)).toEqual([`<img src="${SRC}" alt="A boat" width="600" height="400">`]);
    expect(stored).toContain('theirs');
  });

  it('have no place in the other text boxes', async () => {
    const box = await open(`<p>One</p>${FIGURE}`);
    expect(box.surface.querySelector('img')).toBeNull();
  });
});

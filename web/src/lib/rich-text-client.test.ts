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
});

describe('pictures in an article', () => {
  const SRC = '/media/uploads/0f8fad5b-d9cb-469f-a165-70867728950e-600.jpg';
  const FIGURE = `<figure><img src="${SRC}" alt="A boat" width="600" height="400"></figure>`;
  const article = (html: string) => open(html, 'data-rt-pictures');
  /** The kinds of blocks a text is stored as, empty paragraphs marked. */
  const shape = (html: string) => {
    const at = document.createElement('div');
    at.innerHTML = sanitizeArticle(html);
    return [...at.children].map((c) => c.localName + (c.textContent || c.localName === 'figure' ? '' : ' (empty)') + (c.getAttribute('start') ? ` from ${c.getAttribute('start')}` : ''));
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
    ['at the end of a paragraph', '<p>One</p><p>Two</p>', 'One', 3, ['p', 'figure', 'p']],
    ['at the start of one', '<p>One</p><p>Two</p>', 'Two', 0, ['p', 'figure', 'p']],
    ['in the middle of one', '<p>One</p><p>Two and three</p>', ' and', 0, ['p', 'p', 'figure', 'p']],
    ['in a numbered list', '<ol><li>a</li><li>b</li><li>c</li></ol>', 'b', 1, ['ol', 'figure', 'ol from 3']],
  ])('go where the cursor is, with no gap: %s', async (_, html, text, offset, expected) => {
    choose();
    const box = await article(html);
    await box.select(text, true);
    const s = getSelection();
    s?.collapse(s.anchorNode, s.anchorOffset + offset);
    document.dispatchEvent(new Event('selectionchange'));
    await settle();
    await box.press('picture');
    await settle();
    expect(shape(box.value.value)).toEqual(expected);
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

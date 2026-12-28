// @vitest-environment jsdom
//
// Runs the real "Choose a picture" window and picture boxes (public/assets/pictures.js).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readWeb } from './seed-rows';

HTMLDialogElement.prototype.showModal = function () { this.open = true; };
HTMLDialogElement.prototype.close = function () { this.open = false; this.dispatchEvent(new Event('close')); };
Element.prototype.scrollIntoView = () => undefined;

const picture = (n: number, more: object = {}) => ({ src: `/p${n}.jpg`, img: { jpg: `/p${n}.jpg`, webpset: `/p${n}-480.webp 480w`, w: 480, h: 320 }, name: `Picture ${n}`, alt: '', uploaded: true, ...more });
let sent: { url: string; method: string; json?: { src?: string; alt?: string } }[];
let uses: { on: string[]; old: number };
let listed: boolean; // whether the list of pictures can be read
let library: ReturnType<typeof picture>[]; // what the site has, newest first
let uploading: Promise<unknown> | null; // held back until the test lets it end
let listing: Promise<unknown> | null; // the same, for the list of pictures
let shown: { box: (o: object) => string; show: (i: Element, untouched?: boolean) => void };

const settle = () => new Promise((r) => setTimeout(r, 0));
const q = (sel: string) => { const el = document.querySelector<HTMLElement>(sel); if (!el) throw new Error(`no ${sel}`); return el; };
const words = () => q('#pictures-alt') as HTMLTextAreaElement;
const button = (text: string) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent === text); if (!b) throw new Error(`no button ${text}`); return b; };
const press = async (text: string) => { button(text).click(); await settle(); };
const describeAs = (text: string) => { words().value = text; };

/** A page with one picture box. Returns its hidden input, and hears each change. */
function page(o: object) {
  document.querySelector('.zz-image')?.remove();
  document.body.insertAdjacentHTML('afterbegin', shown.box(o));
  const input = q('[data-picture]') as HTMLInputElement;
  shown.show(input, true);
  const changed = vi.fn();
  input.addEventListener('input', changed);
  return { input, changed };
}

beforeEach(() => {
  sent = [];
  uses = { on: [], old: 0 };
  listed = true;
  library = [picture(1), picture(2, { alt: 'Two boats' }), picture(3, { uploaded: false })];
  uploading = null;
  listing = null;
  const w = window as unknown as Record<string, unknown>;
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- runs the shipped scripts under test
  (new Function(readWeb('public/assets/admin-request.js')) as () => void)();
  w.shRequest = (url: string, { json, method }: { json?: { src?: string }; method?: string } = {}) => {
    sent.push({ url, method: method ?? (json ? 'POST' : 'GET'), json });
    if (url === '/api/admin/pictures' && !json && !listed) return Promise.resolve({ ok: false, error: 'No connection' });
    const data = url.includes('uses=') ? uses : json ? {} : { pictures: library.map((p) => ({ ...p })) };
    return Promise.resolve('pictures' in data ? listing : null).then(() => ({ ok: true, data }));
  };
  w.shUploadImage = async () => { await uploading; library.unshift(picture(9)); return { ok: true, picture: picture(9) }; };
  // Each test's own copy: the listeners of earlier ones find no box of theirs.
  document.body.replaceWith(document.createElement('body'));
  const add = vi.spyOn(document, 'addEventListener').mockImplementation((_n: string, f: EventListenerOrEventListenerObject) => { document.body.addEventListener('click', f); });
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- as above
  (new Function(readWeb('public/assets/pictures.js')) as () => void)();
  add.mockRestore();
  shown = w.shPictures as typeof shown;
});

describe('a picture box', () => {
  it('puts the chosen picture in the form, with its description, and says that it changed', async () => {
    const { input, changed } = page({ kind: 'image', value: '{}' });
    await press('Choose a picture…');
    document.querySelectorAll<HTMLButtonElement>('.pictures__one')[1].click();
    expect(words().value).toBe('Two boats'); // the library's own words
    describeAs('  Two  boats at dawn ');
    await press('Use this picture');
    expect(JSON.parse(input.value)).toEqual({ ...picture(2).img, alt: 'Two boats at dawn' });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(sent.at(-1)).toMatchObject({ method: 'POST', json: { src: '/p2.jpg', alt: 'Two boats at dawn' } });
    expect([q('.zz-thumb').getAttribute('src'), q('.zz-alt').textContent]).toEqual(['/p2.jpg', '“Two boats at dawn”']);
    await press('Remove');
    expect(input.value).toBe('{}');
    expect(q('.zz-thumb').hidden && q('.zz-remove').hidden).toBe(true);
  });

  it('opens on its own picture and words, and changes nothing when cancelled', async () => {
    const value = JSON.stringify({ jpg: '/p1.jpg', alt: 'Its own words here' });
    const { input, changed } = page({ kind: 'image', value });
    await press('Choose a picture…');
    expect(document.querySelectorAll('.pictures__one')[0].getAttribute('aria-pressed')).toBe('true');
    expect(words().value).toBe('Its own words here');
    await press('Cancel');
    expect([input.value, changed.mock.calls.length]).toEqual([value, 0]);
  });

  it('holds a background as CSS and an article’s picture as its address, with nothing to describe', async () => {
    for (const [kind, expected] of [['background', "url('/p1.jpg')"], ['address', '/p1.jpg']]) {
      const { input } = page({ kind, value: '' });
      await press('Choose a picture…');
      document.querySelectorAll<HTMLButtonElement>('.pictures__one')[0].click();
      expect(document.querySelector('#pictures-alt')).toBeNull();
      await press('Use this picture');
      expect(input.value).toBe(expected);
    }
  });

  it('shows the picture the page shows until another is chosen, without storing it', () => {
    const { input, changed } = page({ kind: 'image', value: '{}', shows: '/standard.png' });
    expect(q('.zz-thumb').getAttribute('src')).toBe('/standard.png');
    expect([input.value, changed.mock.calls.length]).toEqual(['{}', 0]);
    button('Remove').click();
    expect(q('.zz-thumb').hidden).toBe(true);
    expect(changed).toHaveBeenCalledTimes(1);
  });
});

describe('the library in the window', () => {
  const open = async (i: number) => {
    page({ kind: 'image', value: '{}' });
    await press('Choose a picture…');
    document.querySelectorAll<HTMLButtonElement>('.pictures__one')[i].click();
    await settle();
  };

  const upload = async () => {
    const file = q('.pictures input[type="file"]');
    Object.defineProperty(file, 'files', { value: [new File(['x'], 'x.jpg')], configurable: true });
    file.dispatchEvent(new Event('change'));
    await settle();
  };

  it('adds an upload at the front and picks it', async () => {
    await open(0);
    await upload();
    expect(document.querySelectorAll('.pictures__one')).toHaveLength(4);
    expect(document.querySelectorAll('.pictures__one')[0].getAttribute('aria-pressed')).toBe('true');
    expect(q('.pictures__name').textContent).toBe('Picture 9');
  });

  it('does not take the person away from another picture when an upload ends', async () => {
    let end: (v?: unknown) => void = () => undefined;
    uploading = new Promise((r) => { end = r; });
    await open(0);
    await upload();
    document.querySelectorAll<HTMLButtonElement>('.pictures__one')[1].click();
    describeAs('My careful words');
    end();
    await settle();
    expect([q('.pictures__name').textContent, words().value]).toEqual(['Picture 2', 'My careful words']);
    expect(document.querySelectorAll('.pictures__one')).toHaveLength(4);
    expect(q('.pictures__status').textContent).toContain('Uploaded');
  });

  it('asks for the list again after it could not be read, and keeps what was uploaded meanwhile', async () => {
    listed = false;
    page({ kind: 'image', value: '{}' });
    await press('Choose a picture…');
    expect(q('.pictures__status').textContent).toBe('No connection');
    await upload();
    await press('Cancel');
    listed = true;
    await press('Choose a picture…');
    expect([...document.querySelectorAll('.pictures__one')].map((b) => b.getAttribute('title'))).toEqual(['Picture 9', 'Picture 1', 'Picture 2', 'Picture 3']);
  });

  const names = () => [...document.querySelectorAll('.pictures__one')].map((b) => b.getAttribute('title'));
  /** Hold the list back from now on. Returns what lets it come. */
  const holdList = () => {
    let come: (v?: unknown) => void = () => undefined;
    listing = new Promise((r) => { come = r; });
    return async () => { come(); await settle(); };
  };

  it('offers a picture no longer once someone else has deleted it, and shows the ones they added', async () => {
    page({ kind: 'image', value: JSON.stringify({ jpg: '/p1.jpg', alt: 'Its own words here' }) });
    await press('Choose a picture…');
    await press('Cancel');
    library = [picture(4), ...library.slice(1)];
    const come = holdList();
    await press('Choose a picture…');
    expect(names()).toEqual(['Picture 1', 'Picture 2', 'Picture 3']); // the last list, until the new one is there
    expect(words().value).toBe('Its own words here');
    await come();
    expect(names()).toEqual(['Picture 4', 'Picture 2', 'Picture 3']);
    expect(q('.pictures__status').textContent).toBe('That picture was deleted. Choose another one.');
    expect(() => button('Use this picture')).toThrow();
  });

  it('leaves the person where they are when the list comes', async () => {
    const { input } = page({ kind: 'image', value: JSON.stringify({ jpg: '/p1.jpg' }) });
    await press('Choose a picture…');
    await press('Cancel');
    library = [picture(4), ...library];
    let come = holdList();
    await press('Choose a picture…');
    document.querySelectorAll<HTMLButtonElement>('.pictures__one')[1].focus();
    await come();
    expect(document.activeElement).toBe(document.querySelector('.pictures__one[title="Picture 2"]'));
    await press('Cancel');
    come = holdList();
    await press('Choose a picture…');
    document.querySelector<HTMLButtonElement>('.pictures__one[title="Picture 2"]')?.click();
    describeAs('My careful words');
    await come();
    expect([q('.pictures__name').textContent, words().value]).toEqual(['Picture 2', 'My careful words']);
    expect(q('[aria-pressed="true"]').title).toBe('Picture 2');
    await press('Use this picture');
    expect(JSON.parse(input.value)).toEqual({ ...picture(2).img, alt: 'My careful words' });
  });

  it('goes by the newest list, also when an older one comes after it', async () => {
    page({ kind: 'image', value: '{}' });
    const come = holdList();
    await press('Choose a picture…');
    await press('Cancel');
    listing = null;
    library = library.slice(1);
    await press('Choose a picture…');
    await come();
    expect(names()).toEqual(['Picture 2', 'Picture 3']);
  });

  it('moves a keyboard on to the picture that was picked', async () => {
    page({ kind: 'image', value: '{}' });
    await press('Choose a picture…');
    q('.pictures__one').click(); // no pointer: detail is 0, as for Enter
    expect(document.activeElement).toBe(q('.pictures__side'));
    await press('Use this picture');
    button('Remove').click();
    expect(document.activeElement).toBe(button('Choose a picture…'));
  });

  it('keeps the library’s words when one use of the picture has none', async () => {
    const { input } = page({ kind: 'image', value: '{}' });
    await press('Choose a picture…');
    document.querySelectorAll<HTMLButtonElement>('.pictures__one')[1].click();
    describeAs('');
    await press('Use this picture');
    expect(JSON.parse(input.value)).not.toHaveProperty('alt');
    expect(sent.some((s) => s.method === 'POST')).toBe(false);
  });

  it('deletes only on a second click, and says what would have a gap', async () => {
    uses = { on: [], old: 2 };
    await open(0);
    await press('Delete');
    button('Click again to delete it for good').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 })); // a double click is one click
    await settle();
    expect(sent.some((s) => s.method === 'DELETE')).toBe(false);
    expect(q('.pictures__used').textContent).toContain('2 old versions or deleted pages show it');
    await press('Click again to delete it for good');
    expect(sent.at(-1)).toMatchObject({ method: 'DELETE', json: { src: '/p1.jpg' } });
    expect(document.querySelectorAll('.pictures__one')).toHaveLength(2);
  });

  it('offers no delete for one in use, or one that came with the site', async () => {
    uses = { on: ['Our Story', 'Spring'], old: 0 };
    await open(0);
    expect(q('.pictures__used').textContent).toBe('Used on: Our Story, Spring');
    expect(() => button('Delete')).toThrow();
    uses = { on: [], old: 0 };
    document.querySelectorAll<HTMLButtonElement>('.pictures__one')[2].click();
    await settle();
    // Not "not used": the site's own screens may show it.
    expect(q('.pictures__used').textContent).toBe('Came with the website, so it can’t be deleted.');
    expect(() => button('Delete')).toThrow();
  });
});

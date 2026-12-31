import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { afterEach, assert, beforeEach, expect, it } from 'vitest';
import { env } from '../../test/cloudflare-workers';
import { testDb } from '../../test/d1';
import { openPage, readHtml } from '../../test/dom';
import { replaceBlocks, type FaqsData } from './content';
import { SCREENING_QUESTIONS } from './enquiry';
import { STANDARD_PICTURES } from './picture';
import { publishDraft } from './publish';
import { extractFromBlocks } from './seo-check';
import { readWeb, seededPages } from './seed-rows';

type Component = Parameters<AstroContainer['renderToResponse']>[0];
const pages = import.meta.glob<Component>('../pages/{index,about-fostering,become-a-foster-parent,contact-us,thank-you-fostering}.astro', { import: 'default' });
const seeds = seededPages();
beforeEach(() => { Object.assign(env, { DB: testDb().d1 }); });
afterEach(() => { Reflect.deleteProperty(env, 'DB'); });

async function visit(key: string, blocks = seeds[key]) {
  await replaceBlocks(key, 'main', blocks);
  expect((await publishDraft('page', key, '')).ok).toBe(true);
  const route = key === 'home' ? 'index' : key;
  const page = await pages[`../pages/${route}.astro`]();
  const request = new Request('https://x.example/' + (key === 'home' ? '' : key));
  const html = await (await AstroContainer.create()).renderToString(page, { request });
  const document = readHtml(html);
  expect(document.querySelectorAll('main h1')).toHaveLength(1);
  expect([...document.querySelectorAll('[data-cms-block]')].map(b => b.getAttribute('data-cms-block')))
    .toEqual(blocks.map((_, i) => String(i)));
  return document;
}

it('offers both routes in the first section, with an editable photograph and consent outside the menu', async () => {
  const doc = await visit('home');
  const hero = doc.querySelector('main section');
  assert.isOk(hero);
  expect(hero.querySelector('video')).toBeNull();
  expect(hero.querySelector('[data-cms-field="bg"]')?.getAttribute('style')).toContain(STANDARD_PICTURES.homeLead.src.split('.jpg')[0]);
  expect(hero.querySelector('a[href="/contact-us"]')?.textContent).toContain('Ask about fostering');
  expect(hero.querySelector('a[href="/become-a-foster-parent#enquiry"]')?.textContent).toContain('Start a fostering enquiry');
  expect(doc.querySelector('[data-off-canvas-content] > #consent')).toBeTruthy();
  expect(doc.querySelector('footer a[href="/program-description/complaints"]')).toBeTruthy();

  const win = openPage(doc.documentElement.outerHTML, () => undefined);
  const link = win.document.querySelector('main a[href="/become-a-foster-parent#enquiry"]');
  assert.isOk(link);
  link.addEventListener('click', event => { event.preventDefault(); });
  link.dispatchEvent(new win.MouseEvent('click', { bubbles: true, cancelable: true }));
  expect(Reflect.get(win, 'dataLayer')).toContainEqual(expect.objectContaining({ event: 'cta_click', cta_url: '/become-a-foster-parent#enquiry' }));
  win.close();
});

it('links to native questions, keeps every answer and preserves the editor hooks', async () => {
  const doc = await visit('about-fostering');
  expect(doc.querySelector('main a[href="#questions"]')).toBeTruthy();
  const items = doc.querySelectorAll('#questions details');
  const block = seeds['about-fostering'].find(b => b.kind === 'faqs');
  assert.isOk(block);
  const { items: expected = [] } = JSON.parse(block.body) as FaqsData;
  expect(items).toHaveLength(expected.length);
  items.forEach((row, index) => {
    expect(row.getAttribute('data-cms-item')).toBe(String(index));
    expect(row.querySelector('summary[data-cms-field="q"]')?.textContent).toBe(expected[index].q);
    expect(row.querySelector('[data-cms-field="a"]')).toBeTruthy();
  });
});

it('keeps screening separate from general questions and anchors the closing invitation to the form', async () => {
  const doc = await visit('become-a-foster-parent');
  const form = doc.querySelector('#enquiry form[data-endpoint="/api/contact"]');
  assert.isOk(form);
  expect(doc.querySelector('#enquiry a[href="/contact-us"]')).toBeTruthy();
  expect(doc.querySelector('main a[data-cta]')?.getAttribute('href')).toBe('/become-a-foster-parent#enquiry');
  expect(form.querySelectorAll('fieldset')).toHaveLength(SCREENING_QUESTIONS.length);
  for (const { key, question } of SCREENING_QUESTIONS) {
    const options = form.querySelectorAll(`input[name="${key}"][required]`);
    expect([...options].map(input => input.getAttribute('value'))).toEqual(['yes', 'no']);
    expect(options[0].closest('fieldset')?.querySelector('legend')?.textContent).toContain(question);
  }
  const contact = (await visit('contact-us')).querySelector('main form[data-endpoint="/api/contact"]');
  assert.isOk(contact);
  expect(contact.querySelector('input[type="radio"]')).toBeNull();
  for (const enquiry of [contact, form]) {
    expect(enquiry.querySelector('.cf-turnstile')).toBeTruthy();
    expect(enquiry.querySelector('input[name="hp"]')).toBeTruthy();
    expect(enquiry.querySelector('button[type="submit"]')?.textContent).toMatch(/^Send my/);
  }
});

it('keeps the directory and daily scenarios usable with motion disabled', async () => {
  const doc = await visit('home');
  for (const name of ['navigation', 'day']) {
    const script = doc.querySelector(`script[src^="/assets/fostering/${name}.js?v="]`);
    assert.isOk(script);
    script.removeAttribute('src');
    script.textContent = readWeb(`public/assets/fostering/${name}.js`);
  }
  const win = openPage(doc.documentElement.outerHTML, window => {
    Object.assign(window, { matchMedia: () => ({ matches: true }), scrollBy: () => undefined });
  });
  try {
    const page = win.document;
    const menu = page.querySelector<HTMLButtonElement>('.toggle');
    assert.isOk(menu);
    menu.click();
    expect(menu.getAttribute('aria-expanded')).toBe('true');
    expect(page.querySelector('#directory:not([hidden]) a[href="/our-impact"]')).toBeTruthy();
    page.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape' }));
    expect(page.activeElement).toBe(menu);
    expect(page.querySelector('#directory[hidden]')).toBeTruthy();

    expect(page.querySelector('.playback')?.getAttribute('aria-label')).toBe('Play slideshow');
    const times = page.querySelectorAll<HTMLButtonElement>('.time');
    expect(times).toHaveLength(3);
    times[2].dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Home' }));
    expect(page.activeElement).toBe(times[0]);
    expect(page.querySelector('.scene:not([hidden])')?.id).toBe('time0');
    expect(page.querySelectorAll('.frame.visible')).toHaveLength(1);
    expect(page.querySelector('.night.waiting')).toBeNull();

    const picks = page.querySelectorAll<HTMLButtonElement>('.pick');
    expect(picks).toHaveLength(4);
    picks[2].click();
    expect(page.querySelector('.answer:not([hidden])')?.id).toBe(picks[2].getAttribute('aria-controls'));
    const choices = page.querySelectorAll<HTMLButtonElement>('.choices button');
    expect(choices).toHaveLength(3);
    for (const button of choices) {
      button.click();
      const answer = page.querySelector('.response:not([hidden])');
      assert.isOk(answer);
      expect(page.activeElement).toBe(answer.querySelector('h2'));
      expect(answer.querySelector('a')?.getAttribute('href')).toMatch(/^\/resources\//);
      answer.querySelector('button')?.click();
      expect(page.activeElement).toBe(button);
    }
  } finally {
    win.close();
  }
});

it('keeps the story when editors put another section above the home introduction', async () => {
  const [intro, next, ...rest] = seeds.home;
  const doc = await visit('home', [next, intro, ...rest]);
  expect(doc.querySelectorAll('.fostering-day')).toHaveLength(1);
  expect(doc.querySelector('[data-cms-block="1"] .fostering-day')).toBeTruthy();
  expect(doc.querySelector('main h1')?.getAttribute('data-cms-field')).toBe('heading');
  expect(doc.querySelector('.mast .contact')?.textContent.trim()).toBe('Contact Us');
});

it('uses the same title in the confirmation page and its heading audit', async () => {
  const key = 'thank-you-fostering';
  const doc = await visit(key);
  expect(extractFromBlocks(seeds[key], { path: '/' + key }).h1s).toEqual([doc.querySelector('main h1')?.textContent]);
});

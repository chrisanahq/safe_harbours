// The texts of the page in an open editor, for "Suggest edits": finding them in the form,
// telling two wordings apart word by word, and putting new words in the right box.
//
// One text is one line of a plain box, or one paragraph, heading or list item of a
// formatted box, however long that box is. Browser code without a screen of its own (that
// is lib/suggest-edits-client.ts). See docs/plans/suggest-edits.md.
import { diffArrays } from 'diff';
import { escapeAttribute, escapeText } from 'entities';
import type { PageImage, PageText } from './ai-edits';
import { cleanHtmlText } from './article-contents';
import { BLOCK_SPECS, isBlockKind, type BlockSpec, type FieldSpec } from './blocks';
import { IMAGE_SRC_RE, MAX_AI_IMAGES } from './picture';
import type { SeoKind } from './seo-meta';

type Box = HTMLInputElement | HTMLTextAreaElement;

/** A text and where it is kept. */
export interface TextSpot extends PageText {
  box: Box;
  /** In a formatted box: the how-manieth of its texts it is, and how many there are. */
  leaf: number;
  count: number;
  /** What the box holds for it now: '' for a search title that is still the standard one. */
  raw: string;
  /** A paragraph, so someone's own wording may be more than one. */
  paragraph: boolean;
  /** Kept without a draft: visitors get it as soon as it is saved. */
  live: boolean;
}

/** A picture field whose alt text is empty, and where its stored JSON lives. */
export interface ImageSpot extends PageImage {
  box: HTMLInputElement;
}

/** Picture address from a stored ZigImage JSON string, or ''. */
export function imageSrcFromJson(raw: string): string {
  try {
    const data: unknown = JSON.parse(raw || '{}');
    if (!data || typeof data !== 'object' || Array.isArray(data)) return '';
    const rec = data as Record<string, unknown>;
    return typeof rec.jpg === 'string' ? rec.jpg : typeof rec.src === 'string' ? rec.src : typeof rec.webp === 'string' ? rec.webp : '';
  } catch {
    return '';
  }
}

// ---- Words -------------------------------------------------------------------------

/** One word, space or sign, with the tags it is in (`a:/contact-us`, `strong`). '\n' is a line break. */
interface Token { t: string; m: string }

const SAME_TAG: Record<string, string> = { b: 'strong', i: 'em', strong: 'strong', em: 'em', u: 'u', sup: 'sup', sub: 'sub' };
const TAG_ORDER = ['a', 'strong', 'em', 'u', 'sup', 'sub'];
const WORD = /\s+|[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|[^\s\p{L}\p{N}]/gu;

function tokensOf(root: Node, marks: string[] = []): Token[] {
  const m = marks.join(' ');
  return [...root.childNodes].flatMap((node): Token[] => {
    if (node.nodeType === Node.TEXT_NODE) {
      return ((node.textContent ?? '').match(WORD) ?? []).map((w) => ({ t: /^[ \t\r\n]+$/.test(w) ? ' ' : w, m }));
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return []; // a comment
    const el = node as Element;
    if (el.localName === 'br') return [{ t: '\n', m }];
    const tag = el.localName === 'a' ? `a:${encodeURI(el.getAttribute('href') ?? '').replace(/%25/g, '%')}` : SAME_TAG[el.localName];
    const rank = (x: string) => TAG_ORDER.indexOf(x.split(':')[0]);
    return tokensOf(el, tag && !marks.includes(tag) ? [...marks, tag].sort((a, b) => rank(a) - rank(b)) : marks);
  });
}

/** The parts next to each other for which `of` gives the same. */
function runs<T>(items: T[], of: (item: T) => string): T[][] {
  const out: T[][] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (last && of(last[0]) === of(item)) last.push(item);
    else out.push([item]);
  }
  return out;
}

/** The words as HTML. A link stays one link when only part of it is bold. */
function htmlOf(tokens: Token[], depth = 0): string {
  return runs(tokens, (x) => x.m.split(' ')[depth] ?? '').map((run) => {
    const tag = run[0].m.split(' ')[depth];
    if (!tag) return run.map((x) => (x.t === '\n' ? '<br>' : escapeText(x.t))).join('');
    const inner = htmlOf(run, depth + 1);
    return tag.startsWith('a:') ? `<a href="${escapeAttribute(tag.slice(2))}">${inner}</a>` : `<${tag}>${inner}</${tag}>`;
  }).join('');
}

/** The contents of a stored text box, with loose words put in a paragraph, as the box itself does. */
function contentsOf(html: string): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = html;
  const root = template.content;
  const isLoose = (n: Node) => n.nodeType === Node.TEXT_NODE ? (n.textContent ?? '').trim() !== '' : /^(?:a|b|strong|i|em|u|sup|sub|span|br)$/i.test(n.nodeName);
  let paragraph: HTMLElement | null = null;
  for (const node of [...root.childNodes]) {
    if (!isLoose(node)) { paragraph = null; continue; }
    if (!paragraph) {
      paragraph = document.createElement('p');
      root.insertBefore(paragraph, node);
    }
    paragraph.appendChild(node);
  }
  return root;
}

const tokensIn = (html: string): Token[] => {
  const holder = document.createElement('template');
  holder.innerHTML = html;
  return tokensOf(holder.content);
};
/** The same words written one way, however the box or Claude writes their tags. */
export const tidy = (html: string): string => htmlOf(tokensIn(html)).replace(/ {2,}/g, ' ').replace(/ ?<br> ?/g, '<br>').trim();

type Step = { same: Token[] } | { out: Token[]; in: Token[] };

const wordsIn = (tokens: Token[]): number => tokens.filter((x) => /[\p{L}\p{N}]/u.test(x.t)).length;

/** What was taken out and what was put in, in pieces someone can read. */
function steps(before: Token[], after: Token[]): Step[] {
  const raw: Step[] = [];
  let kept = 0;
  for (const part of diffArrays(before, after, { comparator: (a, b) => a.t === b.t && a.m === b.m })) {
    const last = raw.at(-1);
    if (!part.added && !part.removed) {
      kept += wordsIn(part.value);
      // One or two words that happen to be in both would cut a rewritten sentence in scraps.
      raw.push({ same: part.value });
    } else if (last && 'out' in last) (part.added ? last.in : last.out).push(...part.value);
    else raw.push(part.added ? { out: [], in: [...part.value] } : { out: [...part.value], in: [] });
  }
  // Little in common: the old text and the new one read better whole.
  if (kept < 0.35 * Math.max(wordsIn(before), wordsIn(after))) return [{ out: before, in: after }];

  const out: Step[] = [];
  raw.forEach((step, i) => {
    const last = out.at(-1);
    const scrap = 'same' in step && i > 0 && i < raw.length - 1 && wordsIn(step.same) <= (step.same.some((x) => x.t === '\n') ? 0 : 1);
    if (last && 'out' in last && ('out' in step || scrap)) {
      last.out.push(...('out' in step ? step.out : step.same));
      last.in.push(...('out' in step ? step.in : step.same));
    } else if ('out' in step) out.push({ out: [...step.out], in: [...step.in] });
    else out.push(step);
  });
  return out;
}

/** Two wordings in one text, with what goes in <del> and what comes in <ins>. `say` puts words before each for screen readers. */
export function markedUp(before: string, after: string, say = false): string {
  const wrap = (tag: 'del' | 'ins', tokens: Token[]): string => {
    const text = tokens.map((x) => x.t).join('');
    if (!text) return '';
    // Spaces at the ends stay outside, so that no mark starts or ends in the air.
    const lead = tokens.findIndex((x) => x.t !== ' ');
    if (lead < 0) return tag === 'ins' ? ' ' : '';
    const tail = tokens.length - [...tokens].reverse().findIndex((x) => x.t !== ' ');
    const spoken = say ? `<span class="vh">${tag === 'del' ? 'removed: ' : 'added: '}</span>` : '';
    return `${lead > 0 ? ' ' : ''}<${tag}>${spoken}${htmlOf(tokens.slice(lead, tail))}</${tag}>${tail < tokens.length ? ' ' : ''}`;
  };
  return steps(tokensIn(before), tokensIn(after))
    .map((s) => ('same' in s ? htmlOf(s.same) : `${wrap('del', s.out)}${s.out.length > 0 && s.in.length > 0 ? ' ' : ''}${wrap('ins', s.in)}`))
    .join('')
    .replace(/ {2,}/g, ' ')
    .trim();
}

// ---- The texts in a formatted box ------------------------------------------------------

const NOT_WORDS = 'p, h2, h3, h4, ul, ol, li, table, blockquote, figure, hr, img';

/** The paragraphs, headings and list items that hold words and nothing but words: none with a picture in it. Tables and quotes stay as they are. */
export function leavesOf(root: Element | DocumentFragment): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>('p, h2, h3, h4, li')]
    .filter((el) => !el.closest('table, figure, blockquote') && !el.querySelector(NOT_WORDS) && el.textContent.trim() !== '');
}

/**
 * Where a run of texts is in `leaves`: at `hint`, or else as far from it as texts came or
 * went since there were `count`. -1 when it is gone or could be several: another text that
 * happens to read the same is not it.
 */
export function findRun(leaves: Element[], hint: number, texts: string[], count: number): number {
  const now = leaves.map((el) => tidy(el.innerHTML));
  const fits = now.flatMap((_, i) => (texts.every((t, n) => now[i + n] === tidy(t)) ? [i] : []));
  if (fits.includes(hint)) return hint;
  const more = leaves.length - count;
  const moved = fits.length === 1 ? fits[0] - hint : 0;
  return moved !== 0 && Math.sign(moved) === Math.sign(more) && Math.abs(moved) <= Math.abs(more) ? fits[0] : -1;
}

/** Give links back what the words of an edit leave out (a new tab, for example). */
function keepLinks(el: Element, from: Element): void {
  for (const link of el.querySelectorAll('a')) {
    const old = [...from.querySelectorAll('a')].find((a) => a.getAttribute('href') === link.getAttribute('href'));
    for (const name of ['target', 'rel']) {
      const value = old?.getAttribute(name);
      if (value) link.setAttribute(name, value);
    }
  }
}

type Place = Pick<TextSpot, 'leaf' | 'count'>;

/** A box's contents with the run of texts `was` replaced by `now`, or null when `was` isn't there any more. */
export function replaceTexts(value: string, { leaf, count }: Place, was: string[], now: string[]): string | null {
  const root = contentsOf(value);
  const leaves = leavesOf(root);
  const at = findRun(leaves, leaf, was, count);
  if (at < 0 || now.length === 0) return null;
  const [first, ...rest] = leaves.slice(at, at + was.length);
  const old = first.cloneNode(true) as Element;
  first.innerHTML = now[0];
  keepLinks(first, old);
  for (const el of rest) el.remove();
  let last: Element = first;
  for (const text of now.slice(1)) {
    const p = document.createElement('p');
    p.innerHTML = text;
    last.parentNode?.insertBefore(p, last.nextSibling);
    last = p;
  }
  const holder = document.createElement('div');
  holder.appendChild(root);
  return holder.innerHTML;
}

/** The texts in the box where someone wrote their own wording: one for a heading or list item, any number for a paragraph. */
export function ownTexts(value: string, single: boolean): string[] {
  // All of it, unlike leavesOf: a quotation someone pasted is their wording too.
  const texts = [...contentsOf(value).querySelectorAll('p, h2, h3, h4, li, blockquote')].filter((el) => !el.querySelector('p, h2, h3, h4, li, blockquote')).map((el) => tidy(el.innerHTML)).filter((t) => cleanHtmlText(t) !== '');
  return single && texts.length > 1 ? [texts.join(' ')] : texts;
}

// ---- The boxes of the form ---------------------------------------------------------------

const isFormatted = (box: Box): boolean => box.classList.contains('rt-value');

/** Put new contents in a box, as if someone typed them there: it is saved, drawn and can be undone like that. */
export function fillBox(box: Box, value: string): void {
  if (isFormatted(box)) {
    box.closest('.rt')?.dispatchEvent(new CustomEvent('rt-set', { detail: value }));
    return;
  }
  box.value = value;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Is `texts` still what the box holds there? */
export function stillThere(spot: Place & Pick<TextSpot, 'box'>, texts: string[]): boolean {
  if (!spot.box.isConnected) return false;
  if (!isFormatted(spot.box)) return spot.box.value.trim() === texts[0].trim();
  return findRun(leavesOf(contentsOf(spot.box.value)), spot.leaf, texts, spot.count) >= 0;
}

/** Replace `was` by `now` in its box. False when `was` isn't there any more. */
export function replaceIn(spot: Place & Pick<TextSpot, 'box'>, was: string[], now: string[]): boolean {
  if (!stillThere(spot, was)) return false;
  if (!isFormatted(spot.box)) { fillBox(spot.box, now[0]); return true; }
  const value = replaceTexts(spot.box.value, spot, was, now);
  if (value === null) return false;
  fillBox(spot.box, value);
  return true;
}

// ---- The page's texts ----------------------------------------------------------------------

const SPECS: Record<string, BlockSpec> = BLOCK_SPECS;
const short = (s: string): string => (s.length > 40 ? `${s.slice(0, 39).trimEnd()}…` : s);

/** The texts of one formatted box. `under` is the heading it belongs to. */
function textsInBox(box: Box, id: string, name: (part: string) => string, under: string, fixed: boolean): TextSpot[] {
  const root = contentsOf(box.value);
  const leaves = leavesOf(root);
  const out: TextSpot[] = [];
  let heading = under;
  const inBox = (tag: string) => leaves.filter((el) => el.localName === tag).length;
  const seen: Record<string, number> = {}; // under this heading
  const all = leaves.map((el) => tidy(el.innerHTML));
  leaves.forEach((el, leaf) => {
    const words = cleanHtmlText(el.innerHTML);
    const tag = el.localName;
    const headed = /^h[2-4]$/.test(tag);
    if (headed) { heading = words; seen.p = seen.li = 0; }
    const nth = seen[tag] = (seen[tag] ?? 0) + 1;
    const part = inBox(tag) > 1 ? `, ${tag === 'li' ? 'item' : 'paragraph'} ${nth}` : '';
    const what = headed ? `Heading “${short(words)}”` : heading === under ? name(part) : `Text under “${short(heading)}”${part}`;
    // A paragraph that is one link and nothing else is a button. And of two that read the
    // same, the wrong one could be changed.
    const button = tokensOf(el).every((x) => x.m.startsWith('a:') || !/[\p{L}\p{N}]/u.test(x.t));
    const twice = all.indexOf(all[leaf]) !== all.lastIndexOf(all[leaf]);
    out.push({ id: `${id}~${leaf}`, where: what, format: 'html', text: all[leaf], fixed: fixed || button || twice, box, leaf, count: leaves.length, raw: el.innerHTML, paragraph: el.localName === 'p', live: false });
  });
  // What can't be edited here, for context: Claude should know what a table already says.
  const others = [...root.querySelectorAll('table, blockquote')].map((el) => cleanHtmlText(el.innerHTML)).filter(Boolean);
  if (others.length > 0) out.push({ id: `${id}~other`, where: 'Tables and quotes', format: 'line', text: others.join(' '), fixed: true, box, leaf: -1, count: 0, raw: '', paragraph: false, live: false });
  return out;
}

const line = (id: string, where: string, box: Box, o: Partial<TextSpot> = {}): TextSpot =>
  ({ id, where, format: 'line', text: box.value.trim(), fixed: false, box, leaf: 0, count: 0, raw: box.value, paragraph: false, live: false, ...o });

const label = (f: FieldSpec): string => f.l.replace(/ \(.*\)$/, '');
const isHeading = (f: FieldSpec): boolean => f.seo === 'h1' || f.seo === 'h2';

/**
 * The texts of one section, or of one item of a list in it. `about` is the heading they
 * are under; `item` names an item that has no title of its own.
 */
function textsInFields(scope: Element, fields: FieldSpec[], id: string, about: string, item = '', subH1 = false): TextSpot[] {
  const boxOf = (f: FieldSpec) => scope.querySelector<Box>(`[${item ? 'data-subfield' : 'data-field'}="${f.n}"]`);
  const wordsOf = (f?: FieldSpec) => (f && ['plain', 'text', 'rich'].includes(f.t) ? cleanHtmlText(boxOf(f)?.value ?? '') : '');
  // An item is known by its first line: the title of a card, the question of an answer.
  const own = item ? fields.find((f) => f.t === 'plain' && !f.fixed && wordsOf(f)) : undefined;
  let heading = wordsOf(own) || about;
  let bare = false; // under the page's title: 'Intro text' says enough
  return fields.flatMap((f): TextSpot[] => {
    if (f.part) heading = '';
    if (f.t === 'repeater') {
      return [...scope.querySelectorAll(`[data-rep="${f.n}"] > [data-rep-item]`)]
        .flatMap((el, n) => textsInFields(el, f.item ?? [], `${id}.${f.n}${n}`, heading, `${label(f)}, ${n + 1}`));
    }
    const words = wordsOf(fields.find((x) => x.n === f.hiddenWhen)) ? '' : wordsOf(f);
    const box = words ? boxOf(f) : null;
    if (!box) return [];
    const asSubHeading = f.seo === 'h1' && subH1;
    if (isHeading(f)) { heading = words; bare = f.seo === 'h1' && !asSubHeading; }
    const where = f.seo === 'h1' && !asSubHeading ? 'Page title'
      : isHeading(f) ? `Heading “${short(words)}”`
      : f.seo === 'faq-q' ? `Question “${short(words)}”`
      : f.seo === 'faq-a' ? `Answer to “${short(heading)}”`
      : f === own ? `Title “${short(words)}”`
      : item && !own ? item
      : bare || !heading ? label(f)
      : `${label(f)} under “${short(heading)}”`;
    return f.t === 'rich'
      ? textsInBox(box, `${id}.${f.n}`, (part) => `${where}${part}`, heading, f.fixed === true)
      : [line(`${id}.${f.n}`, where, box, { fixed: f.fixed === true })];
  });
}

const typedIn = (box: Box | null): string => box?.value.trim() ?? '';

export interface Standard { title: string; description: string }

/** Every text of the page in the open editor, in the order of the page: the search fields first. */
export function pageTexts(kind: SeoKind, standard: Standard, legal = false): TextSpot[] {
  const byId = (id: string) => document.getElementById(id) as Box | null;
  const meta = (name: string) => document.querySelector<Box>(`[data-page-meta="${name}"]`);
  const search = (id: string, where: string, box: Box | null, o: Partial<TextSpot> = {}): TextSpot[] => (box ? [line(id, where, box, o)] : []);
  if (kind === 'article') {
    const body = byId('f-body');
    return [
      ...search('title', 'Title', byId('f-title')),
      ...search('excerpt', 'Excerpt, also the search description', byId('f-excerpt')),
      ...(body ? textsInBox(body, 'body', (part) => `Opening text${part}`, '', false) : []),
    ];
  }
  const [title, description] = kind === 'page' ? [byId('seo-title'), byId('seo-description')] : [meta('title'), meta('description')];
  const live = kind === 'page';
  // A job page takes facts from its list of facts and, without a job title, from its title (lib/job-pages.ts).
  const job = document.querySelector('#composer > [data-kind="jobApplication"]') !== null;
  let above = ''; // the last heading, for a section that has none of its own
  let seenH1 = false;
  const sections = [...document.querySelectorAll<HTMLElement>('#composer > [data-block]')].flatMap((li, i) => {
    const type = li.dataset.kind ?? '';
    if (li.dataset.raw !== undefined || !isBlockKind(type)) return [];
    const { fields } = SPECS[type];
    const head = fields.find(isHeading);
    const subH1 = type === 'contactHero' && seenH1;
    const h1Field = fields.find((f) => f.seo === 'h1');
    const texts = textsInFields(li, fields, `s${i}`, head ? '' : above, '', subH1)
      .map((t) => (legal || (job && type === 'largeList') ? { ...t, fixed: true } : t));
    if (h1Field && typedIn(li.querySelector<Box>(`[data-field="${h1Field.n}"]`))) seenH1 = true;
    if (head) above = typedIn(li.querySelector<Box>(`[data-field="${head.n}"]`)) || above;
    return texts;
  });
  return [
    ...search('search-title', 'Search title', title, { live, fixed: job, text: typedIn(title) || standard.title }),
    ...search('search-description', 'Search description', description, { live, text: typedIn(description) || standard.description }),
    ...sections,
  ];
}

function imagesInFields(scope: Element, fields: FieldSpec[], id: string, about: string, hideImage: boolean, item = ''): ImageSpot[] {
  const attr = item ? 'data-subfield' : 'data-field';
  const wordsOf = (f?: FieldSpec) => (f && ['plain', 'text', 'rich'].includes(f.t) ? cleanHtmlText(scope.querySelector<Box>(`[${attr}="${f.n}"]`)?.value ?? '') : '');
  const own = item ? fields.find((f) => f.t === 'plain' && !f.fixed && wordsOf(f)) : undefined;
  let heading = wordsOf(own) || about;
  return fields.flatMap((f): ImageSpot[] => {
    if (f.part) heading = '';
    if (f.t === 'repeater') {
      return [...scope.querySelectorAll(`[data-rep="${f.n}"] > [data-rep-item]`)]
        .flatMap((el, n) => imagesInFields(el, f.item ?? [], `${id}.${f.n}${n}`, heading, false, `${label(f)}, ${n + 1}`));
    }
    if (isHeading(f)) {
      const words = wordsOf(f);
      if (words) heading = words;
      return [];
    }
    if (f.t !== 'image' || hideImage) return [];
    const box = scope.querySelector<HTMLInputElement>(`input[data-picture="image"][${attr}="${f.n}"]`);
    if (!box) return [];
    let data: unknown;
    try { data = JSON.parse(box.value || '{}'); } catch { return []; }
    if (!data || typeof data !== 'object') return [];
    const rec = data as Record<string, unknown>;
    const src = imageSrcFromJson(box.value);
    const alt = typeof rec.alt === 'string' ? rec.alt.trim() : '';
    if (!src || alt !== '' || !IMAGE_SRC_RE.test(src) || src.includes('..')) return [];
    const where = item && !own
      ? (heading ? `${label(f)} (${item}) under “${short(heading)}”` : `${label(f)} (${item})`)
      : (heading ? `${label(f)} under “${short(heading)}”` : label(f));
    return [{ id: `img.${id}.${f.n}`, where, src, box }];
  });
}

/** Pictures in the open composer editor that have no alt text yet, up to MAX_AI_IMAGES. */
export function pageImages(): ImageSpot[] {
  let above = '';
  return [...document.querySelectorAll<HTMLElement>('#composer > [data-block]')].flatMap((li, i) => {
    const type = li.dataset.kind ?? '';
    if (li.dataset.raw !== undefined || !isBlockKind(type)) return [];
    const { fields } = SPECS[type];
    const head = fields.find(isHeading);
    const hideImage = type === 'contactHero' && li.querySelector<HTMLInputElement>('[data-field="showImage"]')?.checked === false;
    const found = imagesInFields(li, fields, `s${i}`, head ? '' : above, hideImage);
    if (head) above = typedIn(li.querySelector<Box>(`[data-field="${head.n}"]`)) || above;
    return found;
  }).slice(0, MAX_AI_IMAGES);
}

/** The list of questions a new one can be added to. */
export const questionList = (): HTMLElement | null => document.querySelector<HTMLElement>('#composer > [data-kind="faqs"]:not([data-raw])');

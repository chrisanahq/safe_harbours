// The review of "Suggest edits" in the three /admin editors: Claude's new wording as
// tracked changes, one open at a time, marked on the page in the preview as well. The form
// steps aside meanwhile. Accepting puts the words in the box they belong to, so that the
// editor saves, draws and publishes them like anything typed (lib/suggest-texts.ts).
// Under an edit one can talk about it with Claude, who rewords it, and can remember
// something for every page (lib/ai-talk.ts, lib/ai-notes.ts). Edits and talks live in this
// open editor only. See docs/plans/suggest-edits.md.
import { escapeAttribute, escapeText as esc } from 'entities';
import type { AiEdits } from './ai-edits';
import type { OpenEdit, Reworded, TalkAnswer, Turn } from './ai-talk';
import { cleanHtmlText } from './article-contents';
import { MAX_ALT } from './picture';
import type { SeoKind } from './seo-meta';
import { findRun, leavesOf, markedUp, ownTexts, pageImages, pageTexts, questionList, replaceIn, stillThere, tidy, type ImageSpot, type Standard, type TextSpot } from './suggest-texts';
import '../styles/suggest-edits.css';

interface Edit {
  /** The text's own, img.<id>, or question-0, question-1 … */
  id: string;
  where: string;
  why: string;
  check: string;
  /** Null for a new question or an image alt text edit. */
  spot: TextSpot | null;
  /** Set for an image alt text suggestion. */
  img?: ImageSpot;
  /** The old wording as its box holds it, and the new one (in someone's own words: maybe several paragraphs). */
  was: string[];
  now: string[];
  state: 'open' | 'yes' | 'no';
  /** Someone's own wording for it, while they are still writing: kept when they go back to the form. */
  draft?: string[];
  /** What was said about it. `note` is from the site: what came of Claude's answer. */
  talk: (Turn & { note?: string })[];
  /** A comment that isn't sent yet. */
  comment: string;
  /** Claude is answering: it can't be decided on until then. */
  busy?: boolean;
  /** Why the last comment got no answer. */
  problem?: string;
  /** Claude changed the wording since it was first suggested. */
  updated?: boolean;
  /** Something Claude offers to remember for every page. */
  remember?: { text: string; state: 'ask' | 'saving' | 'kept'; problem?: string };
  /** The question's entry in the form, once accepted. */
  item?: HTMLElement;
}

declare global {
  interface Window {
    /** composer.js, or the article editor (which has no lists to add to) */
    shForm?: {
      drawn: (part: Element) => HTMLElement | null | undefined;
      addItem?: (section: HTMLElement, field: string, data: Record<string, string>) => HTMLElement;
      removeItem?: (item: HTMLElement) => void;
    };
    /** editor-save.js: what the preview shows; null: the draft */
    shLook?: (src: string | null) => void;
    shRichBox?: (o: { label: string; value?: string; attrs?: string; lists?: boolean }) => string;
  }
}

export interface SuggestEditsOptions {
  kind: SeoKind;
  path: string;
  legal?: boolean;
  standard: Standard;
  /** What the Search & AI check says now. */
  about: () => { focusPhrase: string; problems: string[] };
}

const WAIT_MS = 160_000; // a little more than the server waits for Claude
const TALK_WAIT_MS = 90_000;
const MAX_COMMENT = 1000; // as in lib/ai-talk.ts, which is not for the browser

const svg = (inner: string, size = 20) => `<svg viewBox="0 0 20 20" width="${size}" height="${size}" aria-hidden="true">${inner}</svg>`;
const ICONS = {
  yes: svg('<circle cx="10" cy="10" r="10" fill="var(--ok)"/><path d="m5.8 10.3 2.8 2.8 5.6-6" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>'),
  no: svg('<circle cx="10" cy="10" r="9.25" fill="none" stroke="#a3a9b6" stroke-width="1.5"/><path d="M6.6 10h6.8" stroke="#6b7280" stroke-width="2" stroke-linecap="round"/>'),
  open: svg('<circle cx="10" cy="10" r="9.25" fill="#fff" stroke="#c3c8d3" stroke-width="1.5"/>'),
  send: '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 16V4.5M5 9.2l5-4.9 5 4.9"/></svg>',
  check: svg('<path d="M10 2.2 18.6 17a.9.9 0 0 1-.8 1.3H2.2a.9.9 0 0 1-.8-1.3z" fill="var(--warn)"/><path d="M10 7.6v4.6" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/><circle cx="10" cy="15.1" r="1.15" fill="#fff"/>', 18),
};

const byId = (id: string) => document.getElementById(id);
const isLine = (e: Edit): boolean => e.spot?.format === 'line' || e.img !== undefined;
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** Someone should look at it before it is accepted with the rest. */
const flagOf = (e: Edit): '' | 'Check this' | 'New' | 'Live at once' => (e.check ? 'Check this' : !e.spot && !e.img ? 'New' : e.spot?.live ? 'Live at once' : '');

/** Longer than its box takes: it would be cut off when it is saved. */
const tooLong = (spot: TextSpot, words: string): boolean => spot.box.maxLength > 0 && spot.format === 'line' && words.length > spot.box.maxLength;
const imageData = (img: ImageSpot): Record<string, unknown> | null => {
  try {
    const parsed: unknown = JSON.parse(img.box.value || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
};
const imageSrc = (img: ImageSpot): string => {
  const data = imageData(img);
  if (!data) return '';
  return typeof data.jpg === 'string' ? data.jpg : typeof data.src === 'string' ? data.src : typeof data.webp === 'string' ? data.webp : '';
};
const currentAlt = (img: ImageSpot): string => {
  const alt = imageData(img)?.alt;
  return typeof alt === 'string' ? alt.trim() : '';
};

/** Claude's answer as edits, in the order of the page; new questions come where the list of questions is. */
export function editsFrom(result: AiEdits, spots: TextSpot[], imgSpots: ImageSpot[] = []): Edit[] {
  const edits = result.edits.flatMap((e): Edit[] => {
    const spot = spots.find((s) => s.id === e.id);
    return spot && !tooLong(spot, e.text) ? [{ id: e.id, where: spot.where, why: e.why, check: e.check, spot, was: [spot.format === 'line' ? spot.raw.trim() : spot.text], now: [e.text], state: 'open', talk: [], comment: '' }] : [];
  });
  const questions = result.questions.map((q, i): Edit => ({ id: `question-${i}`, where: 'New question', why: q.why, check: q.check, spot: null, was: [], now: [q.question, esc(q.answer)], state: 'open', talk: [], comment: '' }));
  const list = questionList();
  const after = list ? edits.findIndex((e) => e.spot && !e.spot.live && (list.compareDocumentPosition(e.spot.box) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0 && !list.contains(e.spot.box)) : -1;
  edits.splice(after < 0 ? edits.length : after, 0, ...questions);
  const alts = result.altEdits.flatMap((a): Edit[] => {
    const img = imgSpots.find((s) => s.id === a.id);
    return img ? [{ id: a.id, where: img.where, why: a.why, check: '', spot: null, img, was: [''], now: [a.alt], state: 'open', talk: [], comment: '' }] : [];
  });
  for (const alt of alts) {
    const imgBox = alt.img?.box;
    const at = imgBox
      ? edits.findIndex((x) => {
          const node = x.spot?.box ?? x.img?.box;
          return node !== undefined && node !== imgBox && node.closest('#composer') !== null && (imgBox.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        })
      : -1;
    edits.splice(at < 0 ? edits.length : at, 0, alt);
  }
  return edits;
}

export function initSuggestEdits(opts: SuggestEditsOptions): void {
  const askBtn = byId('seo-ai-btn') as HTMLButtonElement | null;
  const statusEl = byId('seo-ai-status');
  const errorEl = byId('seo-ai-error');
  const outEl = byId('seo-ai-output');
  const editor = document.querySelector<HTMLElement>('.editor');
  const pane = document.querySelector<HTMLElement>('.pane--edit');
  if (!askBtn || !editor || !pane) return;

  let edits: Edit[] = [];
  let tips: string[] = [];
  let asked: Record<string, unknown> = {}; // the page as it was sent for these edits
  let current: Edit | null = null; // the one that is open; null: all are decided
  let marks = true; // the page shows the marks, or only the new wording
  let review: HTMLElement | null = null;
  let endShown = ''; // the end of the review, as drawn last
  let closing: AbortController | null = null; // undoes what the review did to the editor

  // ---- Asking ----------------------------------------------------------------------------

  const setStatus = (text: string) => { if (statusEl) { statusEl.textContent = text; statusEl.hidden = text === ''; } };
  const setError = (text: string) => { if (errorEl) { errorEl.textContent = text; errorEl.hidden = text === ''; } };

  /** Under the button: the way back to edits that wait, what Claude said about the page as it was, and what is left to do. */
  function showOutput(): void {
    if (!outEl) return;
    const left = edits.filter((e) => e.state === 'open').length;
    outEl.innerHTML = `${left > 0 ? `<div class="rv-resume"><span>${left === 1 ? '1 edit' : `${left} edits`} still to decide</span><button type="button" class="btn btn--ghost" id="seo-ai-resume">Continue</button></div>` : ''}
      ${summary && (left > 0 || edits.length === 0) ? `<p class="rv-summary">${esc(summary)}</p>` : ''}
      ${tips.length > 0 ? `<details><summary>${TIPS_HEAD} (${tips.length})</summary>${tipList()}</details>` : ''}`;
    outEl.hidden = outEl.childElementCount === 0;
    byId('seo-ai-resume')?.addEventListener('click', () => { open(); });
  }
  const TIPS_HEAD = 'What new wording can’t fix';
  const tipList = () => `<ul class="rv-tips">${tips.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>`;

  /** Someone is writing, or has a window open: the review would pull that away from them. They press Continue. */
  function isBusy(): boolean {
    const at = document.activeElement;
    return document.querySelector('dialog[open]') !== null || at?.matches('input, textarea, select, iframe, [contenteditable="true"]') === true;
  }

  let summary = '';
  askBtn.addEventListener('click', () => {
    if (!window.shRequest) return;
    // New edits take the place of these, and of what someone is still writing about one.
    const unfinished = edits.find((e) => e.state === 'open' && (e.draft ?? e.comment.trim()));
    if (unfinished) {
      unfinished.problem = `${unfinished.draft ? 'You haven’t used this wording yet. Use it or cancel it' : 'You haven’t sent this yet. Send it, or empty the box,'} before you ask for new edits.`;
      open();
      return;
    }
    const spots = pageTexts(opts.kind, opts.standard, opts.legal);
    const imgSpots = opts.kind === 'article' ? [] : pageImages();
    const label = askBtn.textContent;
    askBtn.disabled = true;
    askBtn.textContent = 'Reading the page…';
    setError('');
    if (outEl) outEl.hidden = true; // no way into the edits that are about to be replaced
    setStatus('Claude is reading your page. This can take a minute or two. You can keep working.');
    const page = {
      kind: opts.kind,
      path: opts.path,
      ...opts.about(),
      takesQuestions: !opts.legal && questionList() !== null && window.shForm?.addItem !== undefined,
      texts: spots.map(({ id, where, format, text, fixed }) => ({ id, where, format, text, fixed })),
      ...(imgSpots.length > 0 ? { images: imgSpots.map(({ id, where, src }) => ({ id, where, src })) } : {}),
    };
    void window.shRequest('/api/admin/seo/ai-edits', { json: page, timeout: WAIT_MS }).then((r) => {
      askBtn.disabled = false;
      askBtn.textContent = label;
      setStatus('');
      const result = r.ok ? (r.data?.result as AiEdits | undefined) : undefined;
      if (!result) {
        setError(r.error ?? 'Claude couldn’t suggest edits right now. Please try again.');
        if (outEl) outEl.hidden = outEl.childElementCount === 0;
        return;
      }
      edits = editsFrom(result, spots, imgSpots);
      asked = page;
      ({ tips, summary } = result);
      if (edits.length === 0) setStatus('Claude has no new wording to suggest for this page.');
      showOutput();
      if (edits.length === 0) return;
      if (isBusy()) setStatus('Claude’s edits are ready.');
      else open();
    });
  });

  // ---- Deciding ----------------------------------------------------------------------------

  /** Can it still be accepted: is the old wording (or exact same picture) still where it was? */
  const fits = (e: Edit): boolean => (
    e.img
      ? e.img.box.isConnected && Boolean(imageData(e.img)) && imageSrc(e.img) === e.img.src && currentAlt(e.img) === e.was[0].trim()
      : e.spot ? stillThere(e.spot, e.was) : questionList() !== null
  );

  /** Put `now` where `was` is. One text that became several moves the ones after it. */
  function replace(spot: TextSpot, was: string[], now: string[]): boolean {
    if (!replaceIn(spot, was, now)) return false;
    const more = now.length - was.length;
    for (const other of edits) {
      if (other.spot?.box !== spot.box) continue;
      other.spot.count += more;
      if (other.spot.leaf > spot.leaf) other.spot.leaf += more;
    }
    return true;
  }
  function accept(e: Edit): boolean {
    if (e.img) {
      const data = imageData(e.img);
      if (!data || !fits(e)) return false;
      data.alt = e.now[0];
      e.img.box.value = JSON.stringify(data);
      window.shPictures.show?.(e.img.box);
      e.img.box.dispatchEvent(new Event('input', { bubbles: true }));
      e.img.box.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (e.spot) {
      if (!replace(e.spot, e.was, e.now)) return false;
    } else {
      const list = questionList();
      if (!list || !window.shForm?.addItem) return false;
      e.item = window.shForm.addItem(list, 'items', { q: e.now[0], a: `<p>${e.now.slice(1).join('</p><p>')}</p>` });
    }
    e.state = 'yes';
    return true;
  }
  /** Is an added question still there, as it was accepted? */
  function questionStands({ item, now }: Edit): boolean {
    const held = (field: string) => item?.querySelector<HTMLInputElement>(`[data-subfield="${field}"]`)?.value ?? '';
    return item?.isConnected === true && held('q') === now[0] && ownTexts(held('a'), false).join('\n') === now.slice(1).map(tidy).join('\n');
  }
  /** Is an accepted edit still on the page, or has someone changed those words (or picture) since? */
  const stands = (e: Edit): boolean => (
    e.img
      ? e.img.box.isConnected && imageSrc(e.img) === e.img.src && currentAlt(e.img) === e.now[0].trim()
      : e.spot ? stillThere(e.spot, e.now) : questionStands(e)
  );
  /** Undo would take someone's own words away. */
  const canUndo = (e: Edit): boolean => e.state === 'no' || stands(e);
  function undo(e: Edit): void {
    if (!canUndo(e)) { draw('', false); return; }
    if (e.state === 'yes') {
      if (e.img) {
        const data = imageData(e.img);
        if (!data || imageSrc(e.img) !== e.img.src) { draw('', false); return; }
        const prevAlt = e.was[0].trim();
        if (prevAlt) data.alt = prevAlt;
        else Reflect.deleteProperty(data, 'alt');
        e.img.box.value = JSON.stringify(data);
        window.shPictures.show?.(e.img.box);
        e.img.box.dispatchEvent(new Event('input', { bubbles: true }));
        e.img.box.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (e.spot) replace(e.spot, e.now, [e.spot.raw]);
      else if (e.item) window.shForm?.removeItem?.(e.item);
    }
    e.state = 'open';
    show(e, 'Open again.');
  }
  /** Go on with the next one that is open, after this one or else from the top. */
  function goOn(said: string): void {
    const at = current ? edits.indexOf(current) : -1;
    const next = [...edits.slice(at + 1), ...edits.slice(0, at + 1)].find((e) => e.state === 'open') ?? null;
    show(next, said);
  }
  function show(e: Edit | null, said = ''): void {
    current = e;
    draw(said, true);
  }
  function decide(state: 'yes' | 'no'): void {
    if (!current) return;
    if (current.busy) return;
    if (state === 'yes' && !accept(current)) { draw('This edit no longer fits.', false); return; }
    delete current.draft;
    if (state === 'no') current.state = 'no';
    goOn(state === 'yes' ? 'Accepted.' : 'Discarded.');
  }
  function decideRest(state: 'yes' | 'no'): void {
    for (const e of edits.filter((x) => x.state === 'open' && !x.busy)) {
      if (state === 'no') e.state = 'no';
      else if (!flagOf(e)) accept(e);
    }
    show(edits.find((e) => e.state === 'open') ?? null, state === 'yes' ? 'Accepted the rest.' : 'Discarded the rest.');
  }

  // ---- Talking about an edit ------------------------------------------------------------------

  /** Not decided on, nor changed, while Claude was answering. */
  const untouched = (e: Edit, sent: Map<Edit, string[]>): boolean => e.state === 'open' && !e.draft && sent.get(e) === e.now;

  /** Take new wording from Claude, if its box can hold it. */
  function reword(e: Edit, w: Reworded): boolean {
    if (e.spot && tooLong(e.spot, w.text)) return false;
    e.now = e.spot ? [w.text] : [w.question || e.now[0], esc(w.text)];
    e.why = w.why || e.why;
    e.check = w.check;
    e.updated = true;
    return true;
  }

  function send(e: Edit): void {
    const said = e.comment.trim();
    if (!canSend(e) || !window.shRequest) return;
    e.talk.push({ from: 'you', text: said });
    Object.assign(e, { comment: '', busy: true, problem: '' });
    const open = edits.filter((x) => x.state === 'open' && !x.img);
    const sent = new Map(open.map((x) => [x, x.now]));
    draw('', false);
    void window.shRequest('/api/admin/seo/ai-talk', {
      json: {
        ...asked,
        about: e.id,
        open: open.map((x): OpenEdit => (x.spot ? { id: x.id, text: x.now.join('<br>'), question: '' } : { id: x.id, question: x.now[0], text: cleanHtmlText(x.now.slice(1).join(' ')) })),
        talk: e.talk.map(({ from, text }) => ({ from, text })),
      },
      timeout: TALK_WAIT_MS,
    }).then((r) => {
      e.busy = false;
      if (!edits.includes(e)) return; // new suggestions took its place
      const answer = r.ok ? (r.data?.result as TalkAnswer | undefined) : undefined;
      if (answer) {
        const names = (list: Edit[]) => list.filter((x) => x !== e).map((x) => x.where).join('; ');
        const waiting = edits.filter((x) => untouched(x, sent));
        // Nothing would be left of these, but discarding is for the person to do.
        const left = waiting.filter((x) => answer.leave.includes(x.id));
        for (const x of left) x.check = 'Claude would now leave this text as it is on the page. To do that, discard this edit.';
        const news = answer.edits.flatMap((w) => edits.filter((x) => x.id === w.id).map((x) => ({ x, w })));
        const decided = news.filter(({ x }) => !waiting.includes(x)).map(({ x }) => x);
        const updated = news.filter(({ x, w }) => waiting.includes(x) && reword(x, w)).map(({ x }) => x);
        const kept = waiting.filter((x) => answer.refused.includes(x.id) || news.some((n) => n.x === x && !updated.includes(x)));
        const note = [
          kept.includes(e) ? 'The site didn’t take Claude’s new wording, because it changed a link or contact details, or was too long. This edit stays as it was.' : '',
          names(updated) && `Also updated: ${names(updated)}.`,
          names(left) && `Claude would now leave as it is: ${names(left)}.`,
          names(kept) && `Not updated, because the new wording changed a link or contact details, or was too long: ${names(kept)}.`,
          names(decided) && `Not updated, because you decided on it meanwhile: ${names(decided)}.`,
        ].filter(Boolean).join(' ');
        e.talk.push({ from: 'claude', text: answer.reply, ...(note ? { note } : {}) });
        if (answer.remember) e.remember = { text: answer.remember, state: 'ask' };
      } else {
        // What they wrote goes back in the box, before anything they typed since.
        e.talk.pop();
        e.comment = [said, e.comment].filter(Boolean).join('\n');
        e.problem = r.error ?? 'Claude couldn’t answer just now. Please try again.';
      }
      refresh(e, answer ? `Claude: ${answer.reply}` : e.problem ?? '');
    });
  }

  function remember(e: Edit): void {
    const { remember: it } = e;
    if (!it || it.state === 'saving' || !window.shRequest) return;
    Object.assign(it, { state: 'saving', problem: '' });
    draw('', false);
    void window.shRequest('/api/admin/seo/ai-notes', { json: { add: it.text } }).then((r) => {
      it.state = r.ok ? 'kept' : 'ask';
      if (!r.ok) it.problem = r.error ?? 'That couldn’t be saved. Please try again.';
      refresh(e, r.ok ? 'Claude will remember this.' : it.problem ?? '');
    });
  }

  /** Something came back for `e`. Not drawn while someone writes their own wording: it would take their place away. */
  function refresh(e: Edit, said: string): void {
    if (current?.draft) { paint(false); return; }
    draw('', false);
    const say = review?.querySelector('.rv-say');
    if (say) say.textContent = said;
    if (e === current) review?.querySelector('.rv-talk')?.scrollIntoView({ block: 'nearest' });
  }

  function talkHtml(e: Edit): string {
    const log = e.talk.map((t) => `<li><b>${t.from === 'you' ? 'You' : 'Claude'}</b>${esc(t.text).replace(/\n/g, '<br>')}${t.note ? `<span class="rv-log__note">${esc(t.note)}</span>` : ''}</li>`).join('');
    const it = e.remember;
    const other = answering();
    const keep = !it ? '' : it.state === 'kept'
      ? `<div class="rv-keep"><p>Claude will remember this, from the next time you click “Suggest edits”.</p><p>${esc(it.text)}</p><p><a href="/admin/settings#part-ai" target="_blank" rel="noopener">See the whole list</a></p></div>`
      : `<div class="rv-keep"><p>Remember this for every page?</p><p><strong>${esc(it.text)}</strong></p>${it.problem ? `<p class="rv-problem">${esc(it.problem)}</p>` : ''}
        <div><button type="button" class="btn btn--ghost" data-rv-do="keep"${it.state === 'saving' ? ' disabled' : ''}>Remember it</button><button type="button" class="btn btn--quiet" data-rv-do="forget"${it.state === 'saving' ? ' disabled' : ''}>No, only here</button></div></div>`;
    return `<div class="rv-talk">${log ? `<ul class="rv-log" aria-label="What was said about this edit">${log}</ul>` : ''}
      ${e.busy ? '<p class="rv-wait">Claude is answering…</p>' : keep}
      ${!e.busy && other ? `<p class="rv-wait">Claude is still answering your comment on “${esc(other.where)}”.</p>` : ''}
      ${e.problem ? `<p class="rv-problem">${esc(e.problem)}</p>` : ''}
      <div class="rv-ask"><textarea rows="1" maxlength="${MAX_COMMENT}" enterkeyhint="send" aria-label="Ask Claude about this edit, or say what to change" placeholder="Ask Claude, or say what to change">${esc(e.comment)}</textarea>
      <button type="button" data-rv-do="send" aria-label="Send"${canSend(e) ? '' : ' disabled'}>${ICONS.send}</button></div></div>`;
  }
  /** One comment at a time: two answers could each reword the same edit. */
  const answering = (): Edit | undefined => edits.find((e) => e.busy);
  const canSend = (e: Edit): boolean => !answering() && e.comment.trim() !== '';

  // ---- The review pane ---------------------------------------------------------------------

  const asHtml = (e: Edit, texts: string[]): string => (isLine(e) ? esc(texts.join(' ')) : texts.join('<br><br>'));
  /** The old wording as read, which for a search title may be the standard one. */
  const oldHtml = (e: Edit): string => (e.spot ? asHtml(e, [e.spot.text]) : '');

  function wordingHtml(e: Edit): string {
    if (e.img) return `<img class="rv-thumb" src="${escapeAttribute(e.img.src)}" alt=""><p>${markedUp('', esc(e.now[0]), true)}</p>`;
    if (e.spot) return `<p>${markedUp(oldHtml(e), asHtml(e, e.now), true)}</p>`;
    return `<p class="rv-q">${markedUp('', esc(e.now[0]), true)}</p>${e.now.slice(1).map((a) => `<p>${markedUp('', a, true)}</p>`).join('')}`;
  }

  function sheetHtml(e: Edit, n: number): string {
    const { draft, spot, img } = e;
    const head = `<div class="rv-sheet__head"><h2 id="rv-now" tabindex="-1">${esc(e.where)}</h2>${e.updated ? '<span class="rv-flag rv-updated">Updated</span>' : ''}<span class="rv-sheet__n">${n + 1} of ${edits.length}</span></div>`;
    if (draft) {
      const maxLen = img ? MAX_ALT : spot && spot.box.maxLength > 0 ? spot.box.maxLength : 0;
      const max = maxLen > 0 ? ` maxlength="${maxLen}"` : '';
      const words = (label: string, value: string) => `<textarea class="field rv-words" rows="2" aria-label="${label}"${max}>${esc(value)}</textarea>`;
      const box = (label: string, value: string[]) => window.shRichBox?.({ label, value: value.map((t) => `<p>${t}</p>`).join('') }) ?? '';
      return `<li class="rv-sheet">${head}${img ? `<img class="rv-thumb" src="${escapeAttribute(img.src)}" alt="">${words('Picture description', draft[0])}` : isLine(e) ? words('Your wording', draft[0]) : spot ? box('Your wording', draft) : words('Question', draft[0]) + box('Answer', draft.slice(1))}
        ${fits(e) ? '' : `<p class="rv-check">${ICONS.check}<span>${img ? 'This picture has changed since, so your description can’t go there from here.' : 'The text on the page has changed since, so your wording can’t go there from here. Copy it if you still need it.'}</span></p>`}
        ${e.problem ? `<p class="rv-problem">${esc(e.problem)}</p>` : ''}
        <div class="rv-do"><button type="button" class="btn btn--primary" data-rv-do="mine"${fits(e) && isWhole(draft) ? '' : ' disabled'}>${spot?.live ? 'Use my wording and go live' : 'Use my wording'}</button><button type="button" class="btn btn--quiet" data-rv-do="cancel">Cancel</button></div></li>`;
    }
    const usable = fits(e);
    const off = e.busy ? ' disabled' : '';
    return `<li class="rv-sheet">${head}<div class="rv-text">${wordingHtml(e)}</div>
      ${usable && e.check ? `<p class="rv-check">${ICONS.check}<span>${esc(e.check)}</span></p>` : ''}
      ${usable ? '' : `<p class="rv-check">${ICONS.check}<span>${img ? 'This picture has changed since Claude looked at it, so this edit no longer fits.' : 'This text has changed since Claude read it, so this edit no longer fits.'}</span></p>`}
      ${e.why ? `<p class="rv-why">${esc(e.why)}</p>` : ''}
      ${usable && spot?.live ? '<p class="rv-why">This one doesn’t wait for Publish: visitors see it about a minute after you accept it.</p>' : ''}
      <div class="rv-do">${usable ? `<button type="button" class="btn btn--primary" data-rv-do="yes"${off}>${spot?.live ? 'Accept and go live' : 'Accept'}</button><button type="button" class="btn btn--ghost" data-rv-do="change"${off}>Change wording</button>` : ''}
      <button type="button" class="btn btn--quiet" data-rv-do="no"${off}>Discard</button></div>${usable && !img ? talkHtml(e) : ''}</li>`;
  }

  function rowHtml(e: Edit, n: number): string {
    if (e.state !== 'open') {
      return `<li class="rv-row is-done${e.state === 'no' ? ' is-no' : ''}">${ICONS[e.state]}<span><b>${esc(e.where)}</b><span class="vh">, ${e.state === 'yes' ? 'accepted' : 'discarded'}</span></span>
        ${canUndo(e) ? `<button type="button" class="rv-undo" data-rv-undo="${n}" aria-label="Undo: ${escapeAttribute(e.where)}"${current?.draft ? ' disabled' : ''}>Undo</button>` : ''}</li>`;
    }
    const flag = flagOf(e);
    const words = e.spot?.format === 'html' ? cleanHtmlText(e.now[0]) : e.now[0];
    return `<li><button type="button" class="rv-row" data-rv-open="${n}"${current?.draft ? ' disabled' : ''}>${ICONS.open}<span><b>${esc(e.where)}</b><span class="rv-row__words">${esc(words)}</span></span>
      ${flag ? `<span class="rv-flag" data-flag="${flag}">${flag === 'Check this' ? ICONS.check : ''}${flag}</span>` : ''}</button></li>`;
  }

  /** The worse of the editor's two "Saved" labels: the draft's, and the search fields'. */
  function saved(): { state: string; text: string } {
    const all = [byId('save'), byId('seo-save-status')];
    const worst = ['error', 'saving'].map((s) => all.find((el) => el?.dataset.state === s)).find((el) => el);
    return { state: worst?.dataset.state ?? 'saved', text: worst?.textContent ?? 'Saved' };
  }

  function doneHtml(): string {
    const accepted = edits.some((e) => e.state === 'yes');
    const yes = edits.filter((e) => e.state === 'yes' && stands(e));
    const { state } = saved();
    // What the editor itself knows: the draft has something that visitors don't see yet.
    const pending = byId('livenote')?.dataset.pending === 'true';
    const publishBtn = byId('publish') as HTMLButtonElement | null;
    const drafted = yes.some((e) => !e.spot?.live);
    const words = state === 'error' ? 'Not everything is saved. The reason is above.'
      : state === 'saving' ? 'Saving…'
      : pending ? (drafted ? 'Your draft has the new wording. Visitors see it once you publish.' : 'Your draft has changes that visitors don’t see yet.')
      : drafted ? 'The new wording is on the live site.'
      : yes.length > 0 ? 'Visitors see the new wording within about a minute.'
      : accepted ? 'The page is up to date with the live site.'
      : 'Nothing on the page was changed.';
    const pills = ['seo-pill-search', 'seo-pill-ai'].map((id) => { const p = byId(id)?.cloneNode(true) as HTMLElement | undefined; p?.removeAttribute('id'); return p?.outerHTML ?? ''; }).join('');
    return `<div class="rv-end"><p>${words}</p><div class="rv-scores">${pills}</div>
      <div class="rv-do">${pending && state !== 'error' ? `<button type="button" class="btn btn--primary" data-rv-do="publish"${publishBtn?.disabled ? ' disabled' : ''}>${esc(publishBtn?.textContent ?? 'Publish changes')}</button>` : ''}
      <button type="button" class="btn btn--ghost" data-rv-do="leave">Back to editing</button></div>${tips.length > 0 ? `<h4 class="rv-tips__head">${TIPS_HEAD}</h4>${tipList()}` : ''}</div>`;
  }
  /** Keep the end of the review true while the editor saves, scores and publishes. */
  function refreshEnd(): void {
    const end = review?.querySelector<HTMLElement>('.rv-end');
    const now = doneHtml();
    if (current || !end || now === endShown) return;
    endShown = now;
    const at = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.rv-end [data-rv-do]')?.dataset.rvDo;
    end.outerHTML = now;
    if (at) (review?.querySelector<HTMLElement>(`.rv-end [data-rv-do="${at}"]:enabled`) ?? review?.querySelector<HTMLElement>('.rv-end [data-rv-do="leave"]'))?.focus();
  }

  function footHtml(): string {
    const left = edits.filter((e) => e.state === 'open');
    if (left.length < 2 || current?.draft) return ''; // not while someone is writing: it would take Claude's words
    const flags = [...new Set(left.map(flagOf).filter(Boolean))].map((f) => `“${f}”`);
    const last = flags.pop();
    const some = left.some((e) => !flagOf(e));
    return `<div class="rv-foot">${some ? '<button type="button" class="btn btn--ghost" data-rv-do="rest">Accept the rest</button>' : ''}<button type="button" class="btn btn--quiet" data-rv-do="none">Discard the rest</button>
      ${some && last ? `<p>${flags.length > 0 ? `${flags.join(', ')} and ${last}` : last} stay for you to decide.</p>` : ''}</div>`;
  }

  const sideBySide = () => !window.matchMedia('(width <= 920px)').matches;

  /** Draw the review again. `moved`: another edit is open now, so take the cursor and the page there. */
  function draw(said: string, moved: boolean): void {
    if (!review) return;
    const body = review.querySelector('.rv-body');
    const say = review.querySelector('.rv-say');
    if (!body || !say) return;
    const left = edits.filter((e) => e.state === 'open').length;
    const yes = edits.filter((e) => e.state === 'yes').length;
    const name = opts.kind === 'article' ? ((byId('f-title') as HTMLInputElement | null)?.value ?? '') : (editor?.querySelector('h1')?.textContent ?? '');
    const from = body.querySelector('.rv-sheet')?.getBoundingClientRect().top;
    const scrolled = body.querySelector('.rv-list')?.scrollTop ?? 0;
    // Someone may be typing a comment while an answer comes in.
    const typing = document.activeElement?.closest('.rv-ask') ? body.querySelector<HTMLTextAreaElement>('.rv-ask textarea') : null;
    const caret = typing && [typing.selectionStart, typing.selectionEnd];
    // Or be on a button, which is drawn anew: the same one again, or the open edit when it is gone.
    const on = body.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
    const same = on === null ? '' : Object.entries(on.dataset).map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${v ?? ''}"]:enabled`).join('');
    const ticks = edits.map((e) => `<i class="${e.state === 'open' ? (e === current ? 'now' : '') : e.state}"></i>`).join('');
    body.innerHTML = `<div class="rv-head"><h1>${current ? 'Suggested edits' : 'All edits reviewed'}</h1>
      <p class="rv-sub">${current ? `${esc(name)}, ${left} of ${edits.length} left` : `${yes} accepted, ${edits.length - yes} discarded`}</p>
      <div class="rv-ticks" aria-hidden="true">${ticks}</div></div>
      ${current ? '' : (endShown = doneHtml())}
      <ol class="rv-list" role="list">${edits.map((e, i) => (e === current ? sheetHtml(e, i) : rowHtml(e, i))).join('')}</ol>${current ? footHtml() : ''}`;
    document.querySelector('.rv-bar .preview__viewport')?.toggleAttribute('hidden', !current); // nothing left to mark
    say.textContent = said ? `${said} ${current ? `${left} left.` : 'All edits reviewed.'}` : '';

    // Keep the open edit where the eye is: under one finished row beside the page, or where
    // the last one was on a phone.
    const list = body.querySelector<HTMLElement>('.rv-list');
    const sheet = body.querySelector<HTMLElement>('.rv-sheet');
    if (list) list.scrollTop = scrolled;
    if (list && sheet && moved) {
      if (sideBySide()) {
        const row = sheet.previousElementSibling as HTMLElement | null;
        list.scrollTop = row ? row.offsetTop - list.offsetTop : 0;
      } else if (from !== undefined) window.scrollBy(0, sheet.getBoundingClientRect().top - Math.max(from, 16));
    }
    if (caret && !moved) {
      const again = body.querySelector<HTMLTextAreaElement>('.rv-ask textarea');
      again?.focus({ preventScroll: true });
      again?.setSelectionRange(caret[0], caret[1]);
    } else if (on && !moved) ((same ? body.querySelector<HTMLElement>(same) : null) ?? body.querySelector<HTMLElement>('#rv-now'))?.focus({ preventScroll: true });
    if (moved && !current && !sideBySide()) window.scrollTo(0, 0); // what comes next is at the top
    if (moved) (body.querySelector<HTMLElement>('#rv-now') ?? body.querySelector<HTMLElement>('.rv-do .btn'))?.focus({ preventScroll: true });
    syncSaved();
    paint(moved);
  }

  function startChanging(): void {
    if (!current) return;
    current.draft = current.now;
    draw('', false);
    const first = review?.querySelector<HTMLElement>('.rv-words, .rv-sheet .rt-editor');
    // The formatted box is only made ready a moment after it is added.
    setTimeout(() => { first?.focus(); }, 0);
  }
  /** What someone wrote so far: [the text], its paragraphs, or [question, …answer]. */
  function ownWords(): string[] {
    const sheet = review?.querySelector('.rv-sheet');
    const lineBox = sheet?.querySelector<HTMLTextAreaElement>('.rv-words');
    const richBox = sheet?.querySelector<HTMLInputElement>('.rt-value');
    return [...(lineBox ? [oneLine(lineBox.value)] : []), ...(richBox ? ownTexts(richBox.value, current?.spot != null && !current.spot.paragraph) : [])];
  }
  /** Every part of it has words: a question needs its answer too. */
  const isWhole = (words: string[]): boolean => words.length > (current?.spot || current?.img ? 0 : 1) && words.every(Boolean);

  // ---- The page in the preview -------------------------------------------------------------

  const PAGE_CSS = `
    del, ins { text-decoration-skip-ink: none; }
    [data-rv] del { opacity: .6; text-decoration: line-through; text-decoration-thickness: max(1px, .06em); }
    [data-rv] ins, [data-rv] ins * { color: #143f25 !important; }
    [data-rv] ins { background: #dcf0e4; text-decoration: none; border-radius: .18em; padding: .04em .16em; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
    [data-rv] { cursor: pointer; }
    [data-rv-now] { outline: 2px solid #2f6fed !important; outline-offset: 8px; border-radius: 4px; }
    .accordion-content:has([data-rv]) { display: block !important; }
    [data-rv-new] { padding: 1.25rem; text-align: left; }`;
  const frame = byId('preview') as HTMLIFrameElement | null;
  const pageDoc = (): Document | null => { try { return frame?.contentDocument ?? null; } catch { return null; } };
  let frozen: { doc: Document; thaw: () => void } | null = null;

  /** While edits are marked on the page nobody types there: the marks would be saved with the words. */
  function freeze(doc: Document): void {
    const view = doc.defaultView;
    if (frozen?.doc === doc || !view) return;
    const stop = (e: Event) => {
      e.stopImmediatePropagation();
      if (!['mousedown', 'keydown'].includes(e.type)) e.preventDefault(); // selecting words and scrolling still work
      const at = e.type === 'click' && e.target && 'closest' in e.target ? (e.target as Element).closest('[data-rv]') : null;
      const hit = at ? edits[Number(at.getAttribute('data-rv'))] : undefined;
      if (hit && hit !== current && hit.state === 'open' && !current?.draft) show(hit);
    };
    // On the window, so before the page's own and edit-on-page.js.
    const events = ['click', 'mousedown', 'dblclick', 'keydown', 'focusin', 'focusout', 'selectionchange', 'beforeinput', 'input', 'paste', 'dragover', 'drop', 'submit'];
    for (const name of events) view.addEventListener(name, stop, true);
    // What edit-on-page.js set on the page's texts, to be put back afterwards.
    const taken: [Element, string, string][] = [];
    for (const name of ['contenteditable', 'data-sh-types', 'data-sh-opens', 'data-sh-picture']) {
      for (const el of doc.querySelectorAll(`[${name}]`)) { taken.push([el, name, el.getAttribute(name) ?? '']); el.removeAttribute(name); }
    }
    const style = doc.createElement('style');
    style.textContent = PAGE_CSS;
    doc.head.appendChild(style);
    frozen = { doc, thaw: () => { for (const name of events) view.removeEventListener(name, stop, true); style.remove(); for (const [el, name, value] of taken) el.setAttribute(name, value); } };
  }

  /** Show every edit on the page as it stands. `follow`: and bring the open one into view. */
  function paint(follow: boolean): void {
    const doc = pageDoc();
    if (!doc) return;
    if (review) freeze(doc);
    doc.querySelectorAll('[data-rv-new]').forEach((el) => { el.remove(); });
    doc.querySelectorAll('[data-rv-now]').forEach((el) => { el.removeAttribute('data-rv-now'); });
    let here: HTMLElement | undefined;
    for (const [i, e] of edits.entries()) {
      const open = review !== null && e.state === 'open';
      if (e.img) {
        const el = window.shForm?.drawn(e.img.box);
        if (el && open && e === current) { el.dataset.rvNow = ''; here = el; }
        continue;
      }
      const own = e === current ? e.draft : undefined;
      const shown = own ?? e.now;
      const html = marks && !own ? markedUp(oldHtml(e), asHtml(e, shown)) : asHtml(e, shown);
      const el = e.spot ? window.shForm?.drawn(e.spot.box) : drawQuestion(doc, open, marks && !own, shown);
      if (!el) continue;
      let at: HTMLElement | null = el;
      if (e.spot && !isLine(e)) {
        const leaves = leavesOf(el);
        const place = findRun(leaves, e.spot.leaf, e.was, e.spot.count);
        at = el.querySelector<HTMLElement>(`[data-rv="${i}"]`) ?? (place < 0 ? null : leaves[place]);
      }
      if (!at) continue;
      if (open) {
        if (e.spot) at.innerHTML = html;
        at.dataset.rv = String(i);
        const folded = at.closest('details');
        if (folded) folded.open = true;
        if (e === current) { at.dataset.rvNow = ''; here = at; }
      } else if (at.dataset.rv !== undefined) {
        delete at.dataset.rv;
        if (e.spot && isLine(e)) at.textContent = e.spot.box.value;
        else if (e.spot) at.innerHTML = e.state === 'yes' ? e.now[0] : e.spot.raw;
      }
    }
    const view = doc.defaultView;
    if (!follow || !here || !view) return;
    const top = here.getBoundingClientRect().top + view.scrollY - view.innerHeight * 0.35;
    view.scrollTo({ top: Math.max(0, top), behavior: view.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  /** A new question isn't on the page yet: show it under the last one. */
  function drawQuestion(doc: Document, open: boolean, marked: boolean, texts: string[]): HTMLElement | null {
    const list = questionList();
    const last = open && list ? [...(window.shForm?.drawn(list)?.querySelectorAll<HTMLElement>('[data-cms-item], [data-rv-new]') ?? [])].at(-1) : undefined;
    if (!last) return null;
    const el = doc.createElement(last.localName === 'li' ? 'li' : 'div');
    el.setAttribute('data-rv-new', '');
    const [question, ...answer] = [esc(texts[0]), ...texts.slice(1)].map((t) => (marked ? markedUp('', t) : t));
    el.innerHTML = `<p><strong>${question}</strong></p>${answer.map((a) => `<p>${a}</p>`).join('')}`;
    last.parentNode?.insertBefore(el, last.nextSibling);
    return el;
  }

  // ---- Opening and closing -------------------------------------------------------------------

  /** "Saved" in the review, and why not when it is the search fields (the draft's reason is at the top of the screen). */
  function syncSaved(): void {
    const out = review?.querySelector<HTMLElement>('.save');
    const { state, text } = saved();
    if (out) { out.dataset.state = state; out.textContent = text; }
    const problem = byId('seo-save-error');
    const alert = review?.querySelector<HTMLElement>('.rv-alert');
    if (alert) { alert.hidden = !problem || problem.hidden; alert.textContent = alert.hidden ? '' : `${problem?.firstChild?.textContent ?? ''} Go back to editing to try again.`; }
  }

  function open(): void {
    if (review || !editor || !pane) return;
    closing = new AbortController();
    const { signal } = closing;
    setStatus('');
    review = document.createElement('section');
    review.className = 'rv';
    review.setAttribute('aria-label', 'Suggested edits');
    review.innerHTML = `<div class="rv-top"><button type="button" class="rv-back" data-rv-do="leave">← Back to editing</button><span class="save" data-state="saved">Saved</span></div>
      <p class="rv-alert" role="alert" hidden></p><p class="rv-say vh" role="status"></p><div class="rv-body"></div>`;
    pane.appendChild(review);
    const bar = document.createElement('div');
    bar.className = 'rv-bar';
    bar.innerHTML = `<span class="muted">Your page</span><div class="preview__viewport" role="group" aria-label="What the page shows"><button type="button" aria-pressed="true" data-marks>With marks</button><button type="button" aria-pressed="false">New wording</button></div>`;
    document.querySelector('.preview__bar')?.appendChild(bar);
    marks = true;
    bar.addEventListener('click', (e) => {
      const btn = (e.target as Element).closest('button');
      if (!btn) return;
      marks = btn.dataset.marks !== undefined;
      bar.querySelectorAll('button').forEach((b) => { b.setAttribute('aria-pressed', String(b === btn)); });
      paint(false);
    });
    editor.classList.add('is-reviewing');

    review.addEventListener('click', (e) => {
      if ((e.target as Element).closest('.rv-text a')) e.preventDefault(); // it would leave the review
      const btn = (e.target as Element).closest<HTMLElement>('[data-rv-do], [data-rv-open], [data-rv-undo]');
      if (!btn) return;
      if (btn.dataset.rvOpen !== undefined) { show(edits[Number(btn.dataset.rvOpen)]); return; }
      if (btn.dataset.rvUndo !== undefined) { undo(edits[Number(btn.dataset.rvUndo)]); return; }
      // The second click of a double click would decide on an edit nobody has read yet.
      if (e.detail > 1 && btn.matches('[data-rv-do="send"], [data-rv-do="yes"], [data-rv-do="no"], [data-rv-do="mine"], [data-rv-do="rest"], [data-rv-do="none"]')) return;
      switch (btn.dataset.rvDo) {
        case 'yes': case 'no': decide(btn.dataset.rvDo); break;
        case 'change': startChanging(); break;
        case 'cancel': delete current?.draft; delete current?.problem; show(current); break;
        case 'send': if (current) send(current); break;
        case 'keep': if (current) remember(current); break;
        case 'forget': if (current) { delete current.remember; draw('', false); } break;
        case 'mine': if (current) { current.now = ownWords(); current.check = ''; decide('yes'); } break;
        case 'rest': decideRest('yes'); break;
        case 'none': decideRest('no'); break;
        case 'publish': byId('publish')?.click(); break;
        default: leave();
      }
    });
    // Someone's own words show on the page while they type.
    review.addEventListener('input', (e) => {
      if (current && e.target instanceof HTMLTextAreaElement && e.target.closest('.rv-ask')) {
        current.comment = e.target.value;
        review?.querySelector('[data-rv-do="send"]')?.toggleAttribute('disabled', !canSend(current));
        return;
      }
      if (!current?.draft) return;
      current.draft = ownWords();
      review?.querySelector('[data-rv-do="mine"]')?.toggleAttribute('disabled', !isWhole(current.draft) || !fits(current));
      paint(false);
    });
    review.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !(e.target instanceof HTMLTextAreaElement)) return;
      // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari says only this way that Enter picks a word in, say, Chinese
      if (e.isComposing || e.keyCode === 229) return;
      const comment = e.target.closest('.rv-ask') !== null;
      if (comment && e.shiftKey) return; // a new line
      e.preventDefault(); // someone's own wording is one line, as in the form
      if (comment && current) send(current);
    });
    document.addEventListener('sh-page-drawn', () => { paint(false); }, { signal });
    // The editor's own "Saved", scores and Publish button changed: show it here too.
    const watch = new MutationObserver(() => {
      syncSaved();
      refreshEnd();
    });
    for (const id of ['save', 'seo-save-status', 'seo-save-error', 'seo-pill-search', 'seo-pill-ai', 'publish', 'livenote']) {
      const el = byId(id);
      if (el) watch.observe(el, { attributes: true, childList: true, characterData: true, subtree: true });
    }
    signal.addEventListener('abort', () => { watch.disconnect(); bar.remove(); });
    if (!sideBySide()) window.scrollTo(0, 0); // someone may have gone on working further down
    window.shLook?.(null); // an old version in the preview: show the draft
    show(edits.find((e) => e.draft ?? (e.state === 'open' && e.comment)) ?? edits.find((e) => e.state === 'open') ?? null);
  }

  function leave(): void {
    review?.remove();
    review = null;
    current = null;
    paint(false); // without the marks
    frozen?.thaw();
    frozen = null;
    closing?.abort();
    closing = null;
    editor?.classList.remove('is-reviewing');
    showOutput();
    (byId('seo-ai-resume') ?? askBtn)?.focus();
  }
}

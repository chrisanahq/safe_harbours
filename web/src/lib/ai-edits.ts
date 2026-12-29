// "Suggest edits": Claude rewords a page's texts and an editor decides on each one.
// Called ONLY when a signed-in editor clicks the button. Sends the texts of the page in
// front of them, its search fields, a list of the site's other pages, and what the agency
// told Claude to know (lib/ai-notes.ts): never form submissions, visitor details or
// secrets. Nothing is stored: the answer goes back to the open editor
// (lib/suggest-edits-client.ts). Talking about one edit is in lib/ai-talk.ts. See
// docs/plans/suggest-edits.md.
//
// Pure fetch module (no cloudflare:workers imports) so it can be unit-tested cleanly.
import { anthropicHeaders, KEY_REJECTED, NO_KEY, resolveAiModel } from './ai-models';
import { ONTARIO_PLACES } from '../data/ontario-places';
import { cleanHtmlText } from './article-contents';
import { str } from './json-response';
import { isItemKind, type ItemKind } from './pages';
import { isRecord } from './plain-object';
import { sanitizeRich } from './sanitize';
import { cleanPlainText } from './seo-meta';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
// The longest page of the site has about 19,000 characters. A longer one is refused, never cut:
// Claude would take what is missing for a gap in the page.
const MAX_CHARS = 60_000;
const MAX_TEXTS = 500;
const MAX_EDITS = 12;
const MAX_QUESTIONS = 3;
// Current models think before they answer, and that counts towards max_tokens. They refuse
// temperature, top_p and top_k.
const MAX_TOKENS = 16_000;
// The two that take no `output_config.effort`. The menu in Settings offers neither
// (lib/ai-models.ts), but AI_REVIEW_MODEL can still name one.
const NO_EFFORT = /claude-(?:haiku|sonnet)-4-5/i;
const TIMEOUT_MS = 150_000; // the larger models take longer; the editor waits a little more than this

// Soft per-isolate guard against accidental rapid double-clicks or runaway loops.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_CALLS = 10;
const recentCalls: number[] = [];

export function resetAiRateLimit(): void {
  recentCalls.length = 0;
}

export function allowAiCall(now = Date.now()): boolean {
  while (recentCalls.length > 0 && now - recentCalls[0] >= RATE_WINDOW_MS) recentCalls.shift();
  if (recentCalls.length >= RATE_MAX_CALLS) return false;
  recentCalls.push(now);
  return true;
}

/** One text of the page: a heading, a line, a paragraph or a list item. */
export interface PageText {
  id: string;
  /** Where it is, in words an editor knows: 'Intro text'. */
  where: string;
  /** `line`: plain words. `html`: words that may hold bold, italic, links and line breaks. */
  format: 'line' | 'html';
  text: string;
  /** For context only: Claude may not change it. */
  fixed: boolean;
}

export interface AiEditsInput {
  kind: ItemKind;
  path: string;
  focusPhrase: string;
  /** What the Search & AI check found to improve. */
  problems: string[];
  /** The page has a list of questions that one can be added to. */
  takesQuestions: boolean;
  texts: PageText[];
}

/** What else Claude gets, from the server itself. */
export interface AiContext {
  /** What the agency told it to know, one on each line. */
  notes: string;
  /** The site's other pages. */
  outline: string;
}

export interface SuggestedEdit {
  id: string;
  text: string;
  why: string;
  /** Why someone should check it before accepting it; '' when nothing stands out. */
  check: string;
}

export interface SuggestedQuestion {
  question: string;
  answer: string;
  why: string;
  check: string;
}

export interface AiEdits {
  summary: string;
  edits: SuggestedEdit[];
  questions: SuggestedQuestion[];
  /** What rewording can't fix. */
  tips: string[];
  model: string;
}

const ID_RE = /^[\w.~-]{1,60}$/;

function readText(raw: unknown): PageText | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || !ID_RE.test(raw.id) || typeof raw.text !== 'string') return null;
  return {
    id: raw.id,
    where: cleanPlainText(raw.where, 120),
    format: raw.format === 'html' ? 'html' : 'line',
    text: raw.text.trim(),
    fixed: raw.fixed === true,
  };
}

/** Validate the request body of /api/admin/seo/ai-edits. */
export function parseAiEditsInput(raw: unknown): { ok: true; input: AiEditsInput } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: 'Invalid request body.' };
  if (!isItemKind(raw.kind)) return { ok: false, error: 'Page type must be page, campaign, or article.' };
  const texts = Array.isArray(raw.texts) ? raw.texts.map(readText) : [];
  if (texts.some((t) => t === null)) return { ok: false, error: 'One of the page’s texts could not be read, so nothing was sent.' };
  const readable = texts.filter((t): t is PageText => t !== null && t.text !== '');
  if (!readable.some((t) => !t.fixed)) return { ok: false, error: 'Write some text on the page first.' };
  if (readable.length > MAX_TEXTS || readable.reduce((n, t) => n + t.text.length, 0) > MAX_CHARS) {
    return { ok: false, error: 'This page is too long for suggested edits, so nothing was sent.' };
  }
  return {
    ok: true,
    input: {
      kind: raw.kind,
      path: str(raw.path).trim().slice(0, 200) || '/',
      focusPhrase: cleanPlainText(raw.focusPhrase, 120),
      problems: (Array.isArray(raw.problems) ? raw.problems : []).map((p) => cleanPlainText(p, 400)).filter(Boolean).slice(0, 30),
      takesQuestions: raw.takesQuestions === true,
      texts: readable,
    },
  };
}

export const GOAL = `help one page do well in two places: search engines such as Google, and AI assistants such as ChatGPT, Perplexity, Claude and Google's AI answers, which quote and link to pages that answer a question clearly`;

/** What holds for any wording Claude gives, in a list of edits or in a talk about one. `sources`: where its facts may come from. */
export const wordingRules = (sources: string): string => `Facts
- State only what ${sources} say. The notes come from the agency: follow them, also where the page says otherwise. The readers are families making a serious decision, and a wrong number or promise on this site does real harm.
- Do not add numbers, places, names, services, qualifications, time frames or promises that aren't there. "Ontario" and "Safe Harbours" are always fine.
- Never narrow a text to one town or region, unless that text already names it. Where the office is, and where the agency works, belong only in a text that is about that.
- In "newFact", quote anything your wording states that isn't in ${sources}. Leave it empty when there is nothing.

Wording
- Plain, warm Canadian English, in the voice the page already has. Keep the meaning.
- Lead with the answer. A sentence that says who, what and where in words people would search for can be quoted on its own.
- Use the focus phrase, when there is one, where it reads naturally, and never repeat words for their own sake.
- Keep a paragraph about as long as it was, or shorter. Keep headings short.
- A search title has 35 to 60 characters and ends with "| Safe Harbours" where that fits. A search description has 120 to 155 characters, in complete sentences.

Format
- "text" is the whole new text for that id, never a part of it.
- For a "line" text, write plain words. For an "html" text you may use <strong>, <em>, <br> and <a>. Keep every link of the old text, with its exact href, and add none. Keep e-mail addresses and phone numbers as they are.
- Texts marked "keep" are there so that you know the page. Never return new wording for one.
- "why" is one short sentence for the person deciding: what this does for a reader or a search.`;

const SYSTEM_PROMPT = `You edit the website of Safe Harbours, an Ontario treatment foster care agency (www.safeharbours.ca). You suggest rewordings that ${GOAL}.

Someone at the agency looks at each of your edits next to the old wording and accepts it, changes it or discards it. They know fostering, not search engines.

You get the page as a list of texts, each with an id. Suggest new wording for the ones where it clearly helps, and leave the rest alone. A few edits that matter are better than many small ones: ${MAX_EDITS} at most, and none for a page that is already good.

You also get a list of the site's other pages. It tells you what is covered elsewhere: don't give this page the title, description or subject of another one. Take no facts from it.

${wordingRules("the page or the agency's notes")}

When a text would be much better with a fact that is missing, leave the fact out and name what is missing in "tips". "tips" holds up to 4 things that rewording can't fix, each in one or two plain sentences. "summary" says in one or two sentences how well the page does now.`;

export const text = { type: 'string' };
export const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const list = (items: unknown) => ({ type: 'array', items });
/** What Claude's answer must look like (structured outputs). */
const ANSWER_SCHEMA = object({
  summary: text,
  edits: list(object({ id: text, text, why: text, newFact: text })),
  questions: list(object({ question: text, answer: text, why: text, newFact: text })),
  tips: list(text),
});

/** The page and what goes with it, as Claude reads them. */
export function aboutPage(input: AiEditsInput, { notes, outline }: AiContext): string {
  const lines = [
    `Page: https://www.safeharbours.ca${input.path.startsWith('/') ? input.path : `/${input.path}`}`,
    `Focus phrase: ${input.focusPhrase || '(none)'}`,
    `The agency's notes:\n${notes ? notes.split('\n').map((n) => `- ${n}`).join('\n') : '(none)'}`,
    `The site's other pages:\n${outline || '(none)'}`,
    '',
    'The texts, in the order of the page:',
  ];
  for (const t of input.texts) lines.push('', `[${t.id}] ${t.where} (${t.fixed ? 'keep' : t.format})`, t.text);
  return lines.join('\n');
}

const editsPrompt = (input: AiEditsInput, context: AiContext): string => [
  aboutPage(input, context),
  '',
  input.problems.length > 0 ? `What an automatic check found on it:\n${input.problems.map((p) => `- ${p}`).join('\n')}` : 'An automatic check found nothing to fix on it.',
  input.takesQuestions
    ? `Questions: the page has a list of questions and answers. In "questions", suggest up to ${MAX_QUESTIONS} that people really ask and that the list doesn't have, each answered in two or three sentences from what the page says. Suggest none if the page can't answer one.`
    : 'Questions: this page has no list of questions, so leave "questions" empty.',
].join('\n');

const linksIn = (html: string) =>
  [...html.matchAll(/<a\b[^>]*?\shref=(["'])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi)].map((m) => ({ to: m[2].replace(/&amp;/g, '&'), words: cleanHtmlText(m[3]).toLowerCase() }));
/** The same links in the same order, each closed and with words, and none with the words of another one. */
function sameLinks(before: string, after: string): boolean {
  const [old, now] = [linksIn(before), linksIn(after)];
  return old.length === now.length && now.length === (after.match(/<a\b/gi) ?? []).length
    && now.every((link, i) => link.words !== '' && link.to === old[i].to && !old.some((o) => o.to !== link.to && o.words === link.words));
}
const BLOCK_TAG = /<(?:p|h[1-6]|ul|ol|li|table|blockquote|hr)\b/i;

// An e-mail address or a phone number, wherever it is written.
const CONTACT = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|\+?\d[\d\s().-]{7,}\d/g;
const contactsIn = (words: string): string =>
  (words.match(CONTACT) ?? []).map((c) => (c.includes('@') ? c.toLowerCase() : c.replace(/\D/g, ''))).sort().join(' ');

/** Claude's new wording for a text with formatting, or '' when it isn't one text with words, or its links differ. */
function cleanInline(raw: string, before: string): string {
  const inner = sanitizeRich(raw.trim()).replace(/^<p(?:\s[^>]*)?>([\s\S]*)<\/p>$/i, '$1').trim();
  return BLOCK_TAG.test(inner) || !cleanHtmlText(inner) || !sameLinks(before, inner) ? '' : inner;
}

// Numbers, as digits or in words ("twenty-five"). "One" is left out: it is hardly ever a number.
const ONES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const NUMBER = new RegExp(String.raw`\$?\d+(?:[.,:/]\d+)*%?|\b(?:(?:${TENS.join('|')})(?:[\s-](?:${ONES.join('|')}))?|${[...TEENS, ...ONES.slice(1)].join('|')}|half|dozens?|hundreds?|thousands?|millions?)\b`, 'gi');
function plainNumber(found: string): string {
  const [first, second = ''] = found.toLowerCase().split(/[\s-]/);
  if (TENS.includes(first)) return String((TENS.indexOf(first) + 2) * 10 + ONES.indexOf(second) + 1);
  if (TEENS.includes(first)) return String(TEENS.indexOf(first) + 10);
  return ONES.includes(first) ? String(ONES.indexOf(first) + 1) : first.replace(/[$,]/g, '');
}
const numbersIn = (words: string): Set<string> => new Set((words.match(NUMBER) ?? []).map(plainNumber));

/** The first number in `after` that the page doesn't have, with the word that follows it: '30 hours'. */
export function newNumber(after: string, page: string): string {
  const known = numbersIn(page);
  for (const m of after.matchAll(NUMBER)) {
    if (known.has(plainNumber(m[0]))) continue;
    return m[0] + (/^[\s-][a-z]+/i.exec(after.slice(m.index + m[0].length))?.[0] ?? '');
  }
  return '';
}

// Whole words only: "Hamilton" isn't Milton.
const PLACE = String.raw`(?<![\p{L}])(?:${ONTARIO_PLACES.map((p) => p.replace(/\./g, '\\.')).join('|')})(?![\p{L}])`;
/** The first town or region in `after` that `page` doesn't name. */
export function newPlace(after: string, page: string): string {
  const have = new Set((page.match(new RegExp(PLACE, 'giu')) ?? []).map((p) => p.toLowerCase()));
  return (after.match(new RegExp(PLACE, 'giu')) ?? []).find((p) => /^\p{Lu}/u.test(p) && !have.has(p.toLowerCase())) ?? ''; // "peel" is no place
}

// Names that any page may use.
const OWN_NAMES = new Set(['ontario', 'canada', 'canadian', 'safe', 'harbours', 'i']);
/** The first other name in a sentence of `after` that isn't in `known`: 'Children’s Aid Society'. A title in capitals tells nothing. */
export function newName(wording: string, known: string): string {
  const after = wording.replace(/\s*\|\s*Safe Harbours\s*$/, ''); // a search title's end says nothing about its words
  const words = [...after.matchAll(/\p{L}[\p{L}\p{N}'’-]*/gu)];
  const capital = (w: string) => /^\p{Lu}/u.test(w);
  const long = words.slice(1).filter((w) => w[0].length > 3); // the first has a capital anyway
  if (long.filter((w) => capital(w[0])).length > long.length / 2) return '';
  const plain = (w: string) => w.toLowerCase().replace(/’/g, "'").replace(/'s?$/, '');
  const have = new Set((known.match(/\p{L}[\p{L}\p{N}'’-]*/gu) ?? []).map(plain));
  const isNew = (w: RegExpExecArray) => capital(w[0]) && !have.has(plain(w[0])) && !OWN_NAMES.has(plain(w[0])) && !/^I['’]/.test(w[0]);
  // In brackets or quotation marks too: "(CAS)", but not the first word of a quoted sentence.
  const startsSentence = (w: RegExpExecArray) => !(/^\p{Lu}{2,}$/u.test(w[0]) ? /[\p{L}\p{N},;][’'"”)]*\s+[(“"]?$/u : /[\p{L}\p{N},;][’'"”)]*\s+$/u).test(after.slice(0, w.index));
  const at = words.findIndex((w) => isNew(w) && !startsSentence(w));
  if (at < 0) return '';
  let end = at + 1;
  while (end < words.length && capital(words[end][0]) && /^\s+$/.test(after.slice(words[end - 1].index + words[end - 1][0].length, words[end].index))) end += 1;
  return words.slice(at, end).map((w) => w[0]).join(' ');
}

/** What an edit is checked against. */
export interface Known {
  /** The page's own words. */
  page: string;
  /** What the agency told Claude to know, and in a talk what the person said. */
  notes: string;
}

export const wordsOn = (input: AiEditsInput): string => input.texts.map((t) => (t.format === 'html' ? cleanHtmlText(t.text) : t.text)).join('\n');

/** Why someone should look twice: by what the words say, whatever Claude says about them. */
function checkNote(wording: string, { page, notes }: Known, newFact: unknown): string {
  const after = cleanHtmlText(wording);
  // Also one from the notes or a comment: a page isn't about it by itself, and "we aren't
  // only in Hamilton" names it too.
  const place = newPlace(after, page);
  if (place) return `“${place}” isn’t on this page. Accept it only if this page should name it.`;
  const known = `${page}\n${notes}`;
  const contacts = contactsIn(known).split(' ');
  const found = (after.match(CONTACT) ?? []).find((c) => !contacts.includes(contactsIn(c))) ?? (newNumber(after, known) || newName(after, known));
  if (found) return `“${found}” isn’t anywhere on this page. Accept it only if you know it’s true.`;
  const fact = cleanPlainText(newFact, 200).replace(/^["“]|["”]$/g, '');
  return fact && !/^(?:none|nothing|n\/a|no)\.?$/i.test(fact) ? `This isn’t on the page yet: “${fact}”. Accept it only if you know it’s true.` : '';
}

/** Claude's wording for a text, cleaned to what its box takes. */
export function wordingFor(raw: Record<string, unknown>, of: PageText, { kind }: AiEditsInput): string {
  const words = of.format === 'html' ? cleanInline(str(raw.text), of.text) : cleanPlainText(raw.text, 1000);
  // The site adds its name to an article's title itself.
  return kind === 'article' && of.id === 'title' ? words.replace(/\s*\|\s*Safe Harbours$/i, '') : words;
}

/** New wording for one of the page's texts, or null when it breaks a rule or changes nothing. */
export function readEdit(raw: Record<string, unknown>, of: PageText | undefined, input: AiEditsInput, known: Known): SuggestedEdit | null {
  if (!of || of.fixed) return null;
  const after = wordingFor(raw, of, input);
  if (!after || after === of.text || contactsIn(cleanHtmlText(after)) !== contactsIn(cleanHtmlText(of.text))) return null;
  return { id: of.id, text: after, why: cleanPlainText(raw.why, 300), check: checkNote(after, known, raw.newFact) };
}

export function readQuestion(raw: Record<string, unknown>, known: Known): SuggestedQuestion | null {
  const question = cleanPlainText(raw.question, 5000);
  const answer = cleanPlainText(raw.answer, 5000);
  // Never cut: what is left could say something else.
  return question && answer && question.length <= 200 && answer.length <= 1200 ? { question, answer, why: cleanPlainText(raw.why, 300), check: checkNote(`${question} ${answer}`, known, raw.newFact) } : null;
}

/** Read Claude's answer: only edits that keep the rules, in the order of the page. */
export function readAiEdits(answer: unknown, input: AiEditsInput, model: string, notes = ''): AiEdits | null {
  if (!isRecord(answer) || !Array.isArray(answer.edits)) return null;
  const known = { page: wordsOn(input), notes };
  const edits = new Map<string, SuggestedEdit>();
  for (const e of answer.edits.filter(isRecord)) {
    const edit = readEdit(e, input.texts.find((t) => t.id === e.id), input, known);
    if (edit && !edits.has(edit.id)) edits.set(edit.id, edit);
  }
  const questions = (input.takesQuestions && Array.isArray(answer.questions) ? answer.questions : []).filter(isRecord).flatMap((q) => readQuestion(q, known) ?? []);
  return {
    summary: cleanPlainText(answer.summary, 600),
    edits: input.texts.flatMap((t) => edits.get(t.id) ?? []).slice(0, MAX_EDITS),
    questions: questions.slice(0, MAX_QUESTIONS),
    tips: (Array.isArray(answer.tips) ? answer.tips : []).map((t) => cleanPlainText(t, 400)).filter(Boolean).slice(0, 4),
    model,
  };
}

const HTTP_ERRORS: Record<number, string> = {
  400: 'Claude didn’t accept this page. Check that the Claude account has credit, or pick another model under Settings.',
  401: KEY_REJECTED,
  402: 'The Claude account has a billing problem, such as no credit left. Check Billing in the Claude Console, then try again.',
  403: KEY_REJECTED,
  404: 'Claude no longer offers the chosen model. Pick another one under Settings, then try again.',
  429: 'Claude is busy right now. Please wait a moment and try again.',
};
const STOP_ERRORS: Record<string, string> = {
  refusal: 'Claude declined to answer about this page’s text.',
  max_tokens: 'Claude’s answer was cut off before it was finished. Please try again.',
};
const UNREADABLE = 'Claude’s answer couldn’t be read. Please try again.';

/** The JSON in Claude's reply: the last text of it (thinking comes before). */
function answerIn(body: unknown): unknown {
  const content = isRecord(body) && Array.isArray(body.content) ? body.content : [];
  const last = content.filter((b): b is { text: string } => isRecord(b) && b.type === 'text' && typeof b.text === 'string').at(-1);
  try {
    return JSON.parse(last?.text ?? '');
  } catch {
    return null;
  }
}

export type AskOutcome<T> = { ok: true; result: T } | { ok: false; status: number; configured: boolean; error: string };

/** Ask Claude for an answer in a set form (Messages API). `read` makes sense of it, or gives null. */
export async function askClaude<T>(opts: {
  apiKey: string | undefined;
  model?: string;
  system: string;
  user: string;
  schema: unknown;
  effort?: 'low' | 'medium';
  timeoutMs?: number;
  read: (answer: unknown, model: string) => T | null;
  fetchImpl?: typeof fetch;
}): Promise<AskOutcome<T>> {
  const fail = (error: string, status = 502, configured = true): AskOutcome<T> => ({ ok: false, status, configured, error });
  const apiKey = (opts.apiKey ?? '').trim();
  if (!apiKey) return fail(NO_KEY, 503, false);
  if (!allowAiCall()) return fail('Too many requests to Claude in the last minute. Wait a moment and try again.', 429);

  const model = resolveAiModel(opts.model);
  let res: Response;
  let body: unknown;
  try {
    res = await (opts.fetchImpl ?? fetch)(ANTHROPIC_URL, {
      method: 'POST',
      headers: { ...anthropicHeaders(apiKey), 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        output_config: { ...(NO_EFFORT.test(model) ? {} : { effort: opts.effort ?? 'medium' }), format: { type: 'json_schema', schema: opts.schema } },
        system: opts.system,
        messages: [{ role: 'user', content: opts.user }],
      }),
      signal: AbortSignal.timeout(opts.timeoutMs ?? TIMEOUT_MS),
    });
    body = res.ok ? await res.json() : null;
  } catch (err) {
    console.error('[ai-edits] request failed', err);
    if (err instanceof SyntaxError) return fail(UNREADABLE);
    return fail(err instanceof Error && err.name === 'TimeoutError'
      ? 'Claude took too long. Try again, or pick a quicker model under Settings.'
      : 'Couldn’t reach Claude right now. Please try again in a moment.');
  }
  if (!res.ok) {
    console.error(`[ai-edits] upstream HTTP ${res.status}`);
    return fail(HTTP_ERRORS[res.status] ?? 'Claude returned an error. Please try again in a moment.', res.status === 429 ? 429 : 502);
  }

  const stopped = isRecord(body) ? str(body.stop_reason) : '';
  if (Object.hasOwn(STOP_ERRORS, stopped)) return fail(STOP_ERRORS[stopped]);
  const result = stopped === 'end_turn' ? opts.read(answerIn(body), model) : null;
  if (result === null) {
    console.error(`[ai-edits] unreadable answer (stop_reason ${stopped || 'missing'})`);
    return fail(UNREADABLE);
  }
  return { ok: true, result };
}

/** Ask Claude for edits. */
export const requestAiEdits = ({ input, context = { notes: '', outline: '' }, ...rest }: {
  apiKey: string | undefined;
  model?: string;
  input: AiEditsInput;
  context?: AiContext;
  fetchImpl?: typeof fetch;
}): Promise<AskOutcome<AiEdits>> => askClaude({
  ...rest,
  system: SYSTEM_PROMPT,
  user: editsPrompt(input, context),
  schema: ANSWER_SCHEMA,
  read: (answer, model) => readAiEdits(answer, input, model, context.notes),
});

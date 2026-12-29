// "Suggest edits": Claude rewords a page's texts and an editor decides on each one.
// Called ONLY when a signed-in editor clicks the button. Sends only the texts of the page
// in front of them and its search fields, never form submissions, visitor details or
// secrets. Nothing is stored: the answer goes back to the open editor
// (lib/suggest-edits-client.ts). See docs/plans/suggest-edits.md.
//
// Pure fetch module (no cloudflare:workers imports) so it can be unit-tested cleanly.
import { anthropicHeaders, KEY_REJECTED, NO_KEY, resolveAiModel } from './ai-models';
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
const EFFORT = 'medium';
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

export type AiEditsOutcome =
  | { ok: true; result: AiEdits }
  | { ok: false; status: number; configured: boolean; error: string };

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

const SYSTEM_PROMPT = `You edit the website of Safe Harbours, an Ontario treatment foster care agency (www.safeharbours.ca). You suggest rewordings that help one page do well in two places: search engines such as Google, and AI assistants such as ChatGPT, Perplexity, Claude and Google's AI answers, which quote and link to pages that answer a question clearly.

Someone at the agency looks at each of your edits next to the old wording and accepts it, changes it or discards it. They know fostering, not search engines.

You get the page as a list of texts, each with an id. Suggest new wording for the ones where it clearly helps, and leave the rest alone. A few edits that matter are better than many small ones: ${MAX_EDITS} at most, and none for a page that is already good.

Facts
- State only what the page already says. The readers are families making a serious decision, and a wrong number or promise on this site does real harm.
- Do not add numbers, places, services, qualifications, time frames or promises that the page doesn't give. "Ontario" and "Safe Harbours" are always fine.
- The office is in Hamilton, but the agency isn't limited to Hamilton. Never add a town to a text that doesn't name it.
- When a text would be much better with a fact that is missing, leave the fact out and name what is missing in "tips".
- In "newFact", quote anything your wording states that the page doesn't. Leave it empty when there is nothing.

Wording
- Plain, warm Canadian English, in the voice the page already has. Keep the meaning.
- Lead with the answer. A sentence that says who, what and where in words people would search for can be quoted on its own.
- Use the focus phrase, when there is one, where it reads naturally, and never repeat words for their own sake.
- Keep a paragraph about as long as it was, or shorter. Keep headings short.
- A search title has 35 to 60 characters and ends with "| Safe Harbours" where that fits. A search description has 120 to 155 characters, in complete sentences.

Format
- "text" is the whole new text for that id, never a part of it.
- For a "line" text, write plain words. For an "html" text you may use <strong>, <em>, <br> and <a>. Keep every link of the old text, with its exact href, and add none.
- Texts marked "keep" are there so that you know the page. Never return an edit for one.
- "why" is one short sentence for the person deciding: what this does for a reader or a search.

"tips" holds up to 4 things that rewording can't fix, each in one or two plain sentences. "summary" says in one or two sentences how well the page does now.`;

const text = { type: 'string' };
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const list = (items: unknown) => ({ type: 'array', items });
/** What Claude's answer must look like (structured outputs). */
const ANSWER_SCHEMA = object({
  summary: text,
  edits: list(object({ id: text, text, why: text, newFact: text })),
  questions: list(object({ question: text, answer: text, why: text, newFact: text })),
  tips: list(text),
});

function buildUserPrompt(input: AiEditsInput): string {
  const lines = [
    `Page: https://www.safeharbours.ca${input.path.startsWith('/') ? input.path : `/${input.path}`}`,
    `Focus phrase: ${input.focusPhrase || '(none)'}`,
    input.problems.length > 0 ? `What an automatic check found on it:\n${input.problems.map((p) => `- ${p}`).join('\n')}` : 'An automatic check found nothing to fix on it.',
    input.takesQuestions
      ? `Questions: the page has a list of questions and answers. In "questions", suggest up to ${MAX_QUESTIONS} that people really ask and that the list doesn't have, each answered in two or three sentences from what the page says. Suggest none if the page can't answer one.`
      : 'Questions: this page has no list of questions, so leave "questions" empty.',
    '',
    'The texts, in the order of the page:',
  ];
  for (const t of input.texts) lines.push('', `[${t.id}] ${t.where} (${t.fixed ? 'keep' : t.format})`, t.text);
  return lines.join('\n');
}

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

function checkNote(after: string, page: string, newFact: unknown): string {
  const number = newNumber(cleanHtmlText(after), page);
  if (number) return `“${number}” isn’t anywhere on this page. Accept it only if you know it’s true.`;
  const fact = cleanPlainText(newFact, 200).replace(/^["“]|["”]$/g, '');
  return fact && !/^(?:none|nothing|n\/a|no)\.?$/i.test(fact) ? `This isn’t on the page yet: “${fact}”. Accept it only if you know it’s true.` : '';
}

/** Read Claude's answer: only edits that keep the rules, in the order of the page. */
export function readAiEdits(answer: unknown, input: AiEditsInput, model: string): AiEdits | null {
  if (!isRecord(answer) || !Array.isArray(answer.edits)) return null;
  const page = input.texts.map((t) => (t.format === 'html' ? cleanHtmlText(t.text) : t.text)).join('\n');
  const edits = new Map<string, SuggestedEdit>();
  for (const e of answer.edits.filter(isRecord)) {
    const of = input.texts.find((t) => t.id === e.id && !t.fixed);
    if (!of || edits.has(of.id)) continue;
    let after = of.format === 'html' ? cleanInline(str(e.text), of.text) : cleanPlainText(e.text, 1000);
    // The site adds its name to an article's title itself.
    if (input.kind === 'article' && of.id === 'title') after = after.replace(/\s*\|\s*Safe Harbours$/i, '');
    if (!after || after === of.text || contactsIn(cleanHtmlText(after)) !== contactsIn(cleanHtmlText(of.text))) continue;
    edits.set(of.id, { id: of.id, text: after, why: cleanPlainText(e.why, 300), check: checkNote(after, page, e.newFact) });
  }
  const questions = (input.takesQuestions && Array.isArray(answer.questions) ? answer.questions : []).filter(isRecord).flatMap((q) => {
    const question = cleanPlainText(q.question, 200);
    const reply = cleanPlainText(q.answer, 1200);
    return question && reply ? [{ question, answer: reply, why: cleanPlainText(q.why, 300), check: checkNote(`${question} ${reply}`, page, q.newFact) }] : [];
  });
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
  refusal: 'Claude declined to suggest edits for this page’s text.',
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

/** Ask Claude for edits (Messages API). */
export async function requestAiEdits(opts: {
  apiKey: string | undefined;
  model?: string;
  input: AiEditsInput;
  fetchImpl?: typeof fetch;
}): Promise<AiEditsOutcome> {
  const fail = (error: string, status = 502, configured = true): AiEditsOutcome => ({ ok: false, status, configured, error });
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
        output_config: { ...(NO_EFFORT.test(model) ? {} : { effort: EFFORT }), format: { type: 'json_schema', schema: ANSWER_SCHEMA } },
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: buildUserPrompt(opts.input) }],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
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
  const result = stopped === 'end_turn' ? readAiEdits(answerIn(body), opts.input, model) : null;
  if (!result) {
    console.error(`[ai-edits] unreadable answer (stop_reason ${stopped || 'missing'})`);
    return fail(UNREADABLE);
  }
  return { ok: true, result };
}

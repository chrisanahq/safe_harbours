// A short talk with Claude about one suggested edit: someone says what is wrong with it or
// asks about it, and Claude answers, rewords it if that is asked, and rewords its other
// open suggestions that the same comment makes wrong. Its wording goes through the same
// checks as the first suggestions (lib/ai-edits.ts). Nothing is stored.
import { aboutPage, askClaude, GOAL, list, object, parseAiEditsInput, readEdit, readQuestion, text, wordingFor, wordingRules, wordsOn, type AiContext, type AiEditsInput, type AskOutcome } from './ai-edits';
import { holdsNote, MAX_NOTE } from './ai-notes';
import { str } from './json-response';
import { isRecord } from './plain-object';
import { cleanPlainText } from './seo-meta';

const MAX_TURNS = 24;
export const MAX_COMMENT = 1000;
const TIMEOUT_MS = 80_000; // the editor waits a little more than this

/** A suggestion as it stands in the open editor. A new question has `question`, and its answer as `text`. */
export interface OpenEdit { id: string; text: string; question: string }
export interface Turn { from: 'you' | 'claude'; text: string }

export interface TalkInput {
  page: AiEditsInput;
  /** The id of the one they talk about. */
  about: string;
  open: OpenEdit[];
  talk: Turn[];
}

/** New wording for an open suggestion. */
export interface Reworded extends OpenEdit { why: string; check: string }

export interface TalkAnswer {
  reply: string;
  /** The suggestions with new wording: the one they talk about, and others the comment is true of. */
  edits: Reworded[];
  /** The ids of those where Claude would now leave the page's own wording. */
  leave: string[];
  /** The ids of those where its new wording breaks a rule, so that they stay as they were. */
  refused: string[];
  /** Something to remember for every page, in the agency's own words; '' when there is nothing. */
  remember: string;
}

const isQuestion = (id: string): boolean => /^question-\d{1,3}$/.test(id);

/** Validate the request body of /api/admin/seo/ai-talk. */
export function parseTalkInput(raw: unknown): { ok: true; input: TalkInput } | { ok: false; error: string } {
  const page = parseAiEditsInput(raw);
  if (!page.ok) return page;
  const unreadable = { ok: false as const, error: 'Your comment could not be read, so nothing was sent.' };
  if (!isRecord(raw) || !Array.isArray(raw.open) || !Array.isArray(raw.talk)) return unreadable;
  const known = (id: string) => (isQuestion(id) && page.input.takesQuestions && !page.input.isLegal) || page.input.texts.some((t) => t.id === id && !t.fixed);
  const open = raw.open.filter(isRecord).map((e): OpenEdit => ({ id: str(e.id), text: str(e.text).slice(0, 5000), question: cleanPlainText(e.question, 200) }));
  const talk = raw.talk.filter(isRecord).map((t): Turn => ({ from: t.from === 'claude' ? 'claude' : 'you', text: str(t.text).trim() }));
  const about = str(raw.about);
  if (open.length > 30 || !open.every((e) => known(e.id)) || !open.some((e) => e.id === about) || talk.at(-1)?.from !== 'you' || talk.some((t) => !t.text)) return unreadable;
  if (talk.some((t) => t.from === 'you' && t.text.length > MAX_COMMENT)) return { ok: false, error: `A comment can have ${MAX_COMMENT} characters at most.` };
  if (talk.length > MAX_TURNS) return { ok: false, error: 'This talk has become too long. Use “Change wording” to write it yourself, or ask for new suggestions.' };
  return { ok: true, input: { page: page.input, about, open, talk } };
}

const SYSTEM_PROMPT = `You suggested new wording for one page of the website of Safe Harbours, an Ontario treatment foster care agency (www.safeharbours.ca), to ${GOAL}. Someone at the agency now comments on one of your suggestions, or asks about it. They know the agency and fostering, not search engines. Answer their last comment.

- They know the facts: when they correct one, they are right, and you may use what they tell you.
- "reply" is one to three short, plain sentences. Answer what they asked, and say what you changed. When what they want would make the page do worse, say so in one sentence, and still do it. No thanks, praise or apology.
- When they want the suggestion changed, return its whole new wording in "text", and for a suggested question its "question" too. When they only ask something, leave "text" and "question" empty. When they want a text left as it is on the page, return the page's own wording. When they don't want a suggested question, say that they can discard it.
- "others" holds your other open suggestions that their comment also makes wrong, reworded. Leave it empty when there are none, and don't change one for any other reason.
- You can't remove or change existing links (you may add up to 2 verified internal links in an html text, never on legal pages), e-mail addresses, phone numbers, texts marked "keep" or anything else on the page. When they ask for that, say that they can do it in the editor.
- "remember": when they tell you a fact or a rule that holds for the whole website and not only for this text, write it as one sentence in the agency's own words, such as "Our office is …". Keep to what they said. Leave it empty otherwise, and when the notes already say it.

${wordingRules("the page, the agency's notes or their comments")}`;

const reworded = { text, question: text, why: text, newFact: text };
const ANSWER_SCHEMA = object({ reply: text, ...reworded, others: list(object({ id: text, ...reworded })), remember: text });

function talkPrompt({ page, about, open, talk }: TalkInput, context: AiContext): string {
  const suggestion = (e: OpenEdit) => `[${e.id}] ${e.question ? `(a new question for the page) ${e.question}\n` : ''}${e.text}`;
  const others = open.filter((e) => e.id !== about);
  return [
    aboutPage(page, context),
    '',
    `The suggestion they talk about, as it is now:\n${open.filter((e) => e.id === about).map(suggestion).join('')}`,
    `Your other open suggestions:\n${others.length > 0 ? others.map(suggestion).join('\n') : '(none)'}`,
    '',
    'The talk so far:',
    ...talk.map((t) => `${t.from === 'you' ? 'They' : 'You'}: ${t.text}`),
  ].join('\n');
}

/** Read Claude's answer: wording that breaks a rule is left out, and said so. */
export function readTalk(answer: unknown, { page, about, open, talk }: TalkInput, notes: string, allowedPaths?: ReadonlySet<string>): TalkAnswer | null {
  if (!isRecord(answer)) return null;
  const reply = cleanPlainText(answer.reply, 1200);
  if (!reply) return null;
  // What they say counts as known: they can be asked, the page can't.
  const known = { page: wordsOn(page), notes: [notes, ...talk.filter((t) => t.from === 'you').map((t) => t.text)].join('\n') };
  const edits: Reworded[] = [];
  const leave: string[] = [];
  const refused: string[] = [];
  const seen = new Set<string>();
  for (const raw of [{ ...answer, id: about }, ...(Array.isArray(answer.others) ? answer.others : []).filter(isRecord)] as Record<string, unknown>[]) {
    const id = str(raw.id);
    const now = open.find((e) => e.id === id);
    const given = str(raw.text).trim() !== '' || (isQuestion(id) && str(raw.question).trim() !== '');
    if (!now || !given || seen.has(id)) continue;
    seen.add(id);
    const own = page.texts.find((t) => t.id === id);
    if (!own && !(isQuestion(id) && page.takesQuestions && !page.isLegal)) continue;
    const asOnPage = own ? wordingFor(raw, own, page, allowedPaths) === own.text : false;
    if (asOnPage) {
      leave.push(id);
      continue;
    }
    const next = own ? readEdit(raw, own, page, known, allowedPaths) : readQuestion({ ...raw, question: str(raw.question).trim() || now.question, answer: str(raw.text).trim() || now.text }, known);
    if (!next) {
      refused.push(id);
      continue;
    }
    const edit = 'answer' in next ? { id, text: next.answer, question: next.question, why: next.why, check: next.check } : { ...next, question: '' };
    if (edit.text !== now.text || edit.question !== now.question) edits.push(edit);
  }
  const remember = cleanPlainText(answer.remember, 2000);
  return { reply, edits, leave, refused, remember: remember.length > MAX_NOTE || holdsNote(notes, remember) ? '' : remember };
}

export const requestTalk = ({ input, context, ...rest }: {
  apiKey: string | undefined;
  model?: string;
  input: TalkInput;
  context: AiContext;
  fetchImpl?: typeof fetch;
}): Promise<AskOutcome<TalkAnswer>> => askClaude({
  ...rest,
  system: SYSTEM_PROMPT,
  user: talkPrompt(input, context),
  schema: ANSWER_SCHEMA,
  effort: 'low', // someone is waiting for a short answer
  timeoutMs: TIMEOUT_MS,
  read: (answer) => readTalk(answer, input, context.notes, context.allowedPaths),
});

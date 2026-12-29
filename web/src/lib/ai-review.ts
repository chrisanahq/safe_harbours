// Optional deep SEO & AI-citation critique powered by Anthropic Claude.
// Called ONLY when a signed-in editor clicks "Ask AI to review" in /admin.
// Sends only the current page's visible text and SEO metadata — never form
// submissions, visitor details, or secrets. Nothing is stored in D1.
//
// Pure fetch module (no cloudflare:workers imports) so it can be unit-tested cleanly.
import { anthropicHeaders, KEY_REJECTED, NO_KEY, resolveAiModel } from './ai-models';
import { isItemKind, type ItemKind } from './pages';
import { isRecord } from './plain-object';
import { cleanPlainText } from './seo-meta';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';
const MAX_TEXT_CHARS = 12_000;
const MAX_HEADINGS = 40;
// Claude Sonnet 5.6 runs adaptive thinking counted inside max_tokens and forbids
// non-default temperature/top_p/top_k (400 Bad Request if sent).
const MAX_TOKENS = 8192;
const EFFORT = 'low';
// The two that take no `output_config.effort`. The menu in Settings offers neither
// (lib/ai-models.ts), but AI_REVIEW_MODEL can still name one.
const NO_EFFORT = /claude-(?:haiku|sonnet)-4-5/i;
const TIMEOUT_MS = 90_000; // the larger models take longer; the panel waits a little more than this

// Soft per-isolate guard against accidental rapid double-clicks or runaway loops.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_CALLS = 10;
const recentCalls: number[] = [];

export function resetAiRateLimit(): void {
  recentCalls.length = 0;
}

export function allowAiReviewCall(now = Date.now()): boolean {
  while (recentCalls.length > 0 && now - recentCalls[0] >= RATE_WINDOW_MS) {
    recentCalls.shift();
  }
  if (recentCalls.length >= RATE_MAX_CALLS) return false;
  recentCalls.push(now);
  return true;
}

export interface AiReviewInput {
  kind: ItemKind;
  path: string;
  title: string;
  description: string;
  focusPhrase: string;
  plainText: string;
  headings: string[];
  faqCount: number;
  noindex: boolean;
}

export interface AiReviewResult {
  summary: string;
  searchTips: string[];
  aiCitationTips: string[];
  suggestedTitle: string;
  suggestedDescription: string;
  suggestedLeadAnswer: string;
  suggestedQuestions: string[];
  model: string;
}

export type AiReviewOutcome =
  | { ok: true; review: AiReviewResult }
  | { ok: false; status: number; configured: boolean; error: string };

/** Validate and normalize the incoming request body from /api/admin/seo/ai-review. */
export function parseAiReviewInput(raw: unknown): { ok: true; input: AiReviewInput } | { ok: false; error: string } {
  if (!isRecord(raw)) return { ok: false, error: 'Invalid request body.' };
  if (!isItemKind(raw.kind)) {
    return { ok: false, error: 'Page type must be page, campaign, or article.' };
  }
  const path = typeof raw.path === 'string' ? raw.path.trim().slice(0, 200) : '/';
  const title = cleanPlainText(raw.title, 200);
  const description = cleanPlainText(raw.description, 400);
  const focusPhrase = cleanPlainText(raw.focusPhrase, 120);
  // Keep line breaks in plainText so Claude sees paragraph boundaries.
  const plainText = typeof raw.plainText === 'string'
    ? raw.plainText.replace(/\r\n?/g, '\n').trim().slice(0, MAX_TEXT_CHARS)
    : '';
  const headings = Array.isArray(raw.headings)
    ? raw.headings
        .map((h) => cleanPlainText(h, 180))
        .filter(Boolean)
        .slice(0, MAX_HEADINGS)
    : [];
  const faqCount = typeof raw.faqCount === 'number' && Number.isFinite(raw.faqCount) && raw.faqCount >= 0
    ? Math.min(100, Math.floor(raw.faqCount))
    : 0;
  const noindex = raw.noindex === true;

  if (!title && !plainText) {
    return { ok: false, error: 'Add a title or some page text before asking AI to review.' };
  }
  return { ok: true, input: { kind: raw.kind, path, title, description, focusPhrase, plainText, headings, faqCount, noindex } };
}

const SYSTEM_PROMPT = `You are a plain-language SEO and AI-search (GEO/AEO) editor advising staff at Safe Harbours, an Ontario treatment foster care agency based in Hamilton, Ontario (www.safeharbours.ca).

Evaluate the supplied page for TWO goals:
1. Traditional search engines (Google) — clarity, intent match, snippet quality, structure, and helpfulness for prospective Ontario foster parents, referral partners, or applicants.
2. AI answer engines (ChatGPT Search, Perplexity, Claude, Google AI Overviews) — whether an AI assistant would extract a clear, factual answer from this page AND cite/link back to Safe Harbours.

Rules:
- Be specific to the actual text provided; never invent statistics, policies, or facts that aren't in the page.
- Write in plain, warm, practical Canadian English (no SEO jargon where plain words work).
- Return ONLY a valid JSON object matching this exact shape (no prose before or after):
{
  "summary": "1-2 sentence overall verdict on how ready this page is for Google and AI citations.",
  "searchTips": ["2 to 4 concrete, page-specific Google SEO improvements"],
  "aiCitationTips": ["2 to 4 concrete improvements so AI bots quote this page and link back"],
  "suggestedTitle": "A strong search title (35-60 chars) ending with '| Safe Harbours' when it fits",
  "suggestedDescription": "1-2 complete sentences (120-155 chars) with no trailing ellipsis",
  "suggestedLeadAnswer": "A crisp 2-sentence opening paragraph (~35-65 words) directly answering the core question so AI assistants can quote it verbatim",
  "suggestedQuestions": ["2 to 4 real question headings or FAQ questions Ontario families/partners ask AI tools that this page could answer"]
}`;

function buildUserPrompt(input: AiReviewInput): string {
  const lines = [
    `Page type: ${input.kind}`,
    `Web address: https://www.safeharbours.ca${input.path.startsWith('/') ? input.path : `/${input.path}`}`,
    `Current search title: ${input.title || '(blank)'}`,
    `Current search description: ${input.description || '(none — falling back to generic site description)'}`,
    `Focus phrase: ${input.focusPhrase || '(none set)'}`,
    `Hidden from search (noindex): ${input.noindex ? 'yes' : 'no'}`,
    `FAQ items on page: ${input.faqCount}`,
  ];
  if (input.headings.length > 0) {
    lines.push(`Headings:\n${input.headings.map((h) => `- ${h}`).join('\n')}`);
  }
  lines.push('', 'Visible page text:', input.plainText || '(empty)');
  return lines.join('\n');
}

function cleanList(v: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((item) => cleanPlainText(item, maxLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

/** Extract and validate the structured JSON object from Claude's text response. */
export function parseAiReviewResponse(text: string, model: string): AiReviewResult | null {
  const trimmed = text.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed)?.[1]?.trim() ?? trimmed;
  const start = fenced.indexOf('{');
  const end = fenced.lastIndexOf('}');
  if (start === -1 || end <= start) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(fenced.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;

  const summary = cleanPlainText(parsed.summary, 600);
  const searchTips = cleanList(parsed.searchTips, 6, 350);
  const aiCitationTips = cleanList(parsed.aiCitationTips, 6, 350);
  const suggestedTitle = cleanPlainText(parsed.suggestedTitle, 120);
  const suggestedDescription = cleanPlainText(parsed.suggestedDescription, 240);
  const suggestedLeadAnswer = cleanPlainText(parsed.suggestedLeadAnswer, 700);
  const suggestedQuestions = cleanList(parsed.suggestedQuestions, 6, 200);

  if (!summary && searchTips.length === 0 && aiCitationTips.length === 0) return null;
  return {
    summary,
    searchTips,
    aiCitationTips,
    suggestedTitle,
    suggestedDescription,
    suggestedLeadAnswer,
    suggestedQuestions,
    model,
  };
}

/** Call Anthropic Messages API for a deep SEO & AI-citation critique. */
export async function requestAiReview(opts: {
  apiKey: string | undefined;
  model?: string;
  input: AiReviewInput;
  fetchImpl?: typeof fetch;
}): Promise<AiReviewOutcome> {
  const apiKey = (opts.apiKey ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      status: 503,
      configured: false,
      error: NO_KEY,
    };
  }
  if (!allowAiReviewCall()) {
    return {
      ok: false,
      status: 429,
      configured: true,
      error: 'Too many AI reviews in the last minute. Wait a moment and try again.',
    };
  }

  const model = resolveAiModel(opts.model);
  const fetchFn = opts.fetchImpl ?? fetch;

  let res: Response;
  try {
    res = await fetchFn(ANTHROPIC_URL, {
      method: 'POST',
      headers: { ...anthropicHeaders(apiKey), 'content-type': 'application/json' },
      // Omit `temperature` (modern Claude 5.6 rejects non-default sampling params with 400).
      body: JSON.stringify({
        model,
        max_tokens: MAX_TOKENS,
        ...(NO_EFFORT.test(model) ? {} : { output_config: { effort: EFFORT } }),
        system: SYSTEM_PROMPT,
        messages: [{ role: 'user', content: buildUserPrompt(opts.input) }],
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    console.error('[ai-review] request failed', err);
    const slow = err instanceof Error && err.name === 'TimeoutError';
    return {
      ok: false,
      status: 502,
      configured: true,
      error: slow
        ? 'The AI review took too long. Try again, or pick a quicker model under Settings.'
        : 'Couldn’t reach the AI review service right now. Please try again in a moment.',
    };
  }

  if (!res.ok) {
    console.error(`[ai-review] upstream HTTP ${res.status}`);
    if (res.status === 401 || res.status === 403) {
      return {
        ok: false,
        status: 502,
        configured: true,
        error: KEY_REJECTED,
      };
    }
    if (res.status === 402) {
      return {
        ok: false,
        status: 502,
        configured: true,
        error: 'The Claude account has a billing problem, such as no credit left. Check Billing in the Claude Console, then try again.',
      };
    }
    if (res.status === 400) {
      return {
        ok: false,
        status: 502,
        configured: true,
        error: 'Claude didn’t accept this review. Check that the Claude account has credit, or pick another model under Settings.',
      };
    }
    if (res.status === 404) {
      return {
        ok: false,
        status: 502,
        configured: true,
        error: 'Claude no longer offers the chosen model. Pick another one under Settings, then try again.',
      };
    }
    if (res.status === 429) {
      return {
        ok: false,
        status: 429,
        configured: true,
        error: 'The AI service is busy right now. Please wait a moment and try again.',
      };
    }
    return {
      ok: false,
      status: 502,
      configured: true,
      error: 'The AI review service returned an error. Please try again in a moment.',
    };
  }

  let body: unknown;
  try {
    body = await res.json();
  } catch {
    return {
      ok: false,
      status: 502,
      configured: true,
      error: 'The AI review service returned an unreadable response. Please try again.',
    };
  }

  const stopReason = isRecord(body) && typeof body.stop_reason === 'string' ? body.stop_reason : '';
  if (stopReason === 'refusal') {
    return {
      ok: false,
      status: 502,
      configured: true,
      error: 'The AI service declined to review this page’s text.',
    };
  }
  if (stopReason === 'max_tokens') {
    return {
      ok: false,
      status: 502,
      configured: true,
      error: 'The AI review was cut off before finishing. Please try again.',
    };
  }

  const content = isRecord(body) && Array.isArray(body.content) ? body.content : [];
  const text = content
    .filter((block): block is { type: string; text: string } => isRecord(block) && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n');

  const review = parseAiReviewResponse(text, model);
  if (!review) {
    console.error('[ai-review] could not parse structured JSON from model reply');
    return {
      ok: false,
      status: 502,
      configured: true,
      error: 'The AI review reply wasn’t in the expected format. Please try again.',
    };
  }

  return { ok: true, review };
}

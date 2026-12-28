// Optional "Ask AI to review" endpoint for /admin editors.
// Sends only the page's visible text & SEO fields to Anthropic Claude on click.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../../lib/admin';
import { parseAiReviewInput, requestAiReview } from '../../../../lib/ai-review';
import { json } from '../../../../lib/json-response';
import { workerSetting } from '../../../../lib/worker-env';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  let raw: unknown;
  try {
    raw = await request.json();
  } catch {
    return json({ ok: false, error: 'Invalid JSON' }, 400);
  }

  const parsed = parseAiReviewInput(raw);
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);

  const outcome = await requestAiReview({
    apiKey: workerSetting('ANTHROPIC_API_KEY'),
    model: workerSetting('AI_REVIEW_MODEL'),
    input: parsed.input,
  });

  if (!outcome.ok) {
    return json({ ok: false, configured: outcome.configured, error: outcome.error }, outcome.status);
  }
  return json({ ok: true, review: outcome.review });
};

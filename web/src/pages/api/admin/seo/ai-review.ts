// Optional "Ask AI to review" endpoint for /admin editors.
// Sends only the page's visible text & SEO fields to Anthropic Claude on click.
import type { APIRoute } from 'astro';
import { isAuthed } from '../../../../lib/admin';
import { AI_MODEL_KEY, resolveAiModel } from '../../../../lib/ai-models';
import { parseAiReviewInput, requestAiReview } from '../../../../lib/ai-review';
import { getSettingsStrict } from '../../../../lib/content';
import { json, readJsonObject } from '../../../../lib/json-response';
import { workerSetting } from '../../../../lib/worker-env';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  if (!(await isAuthed(request))) return json({ ok: false, error: 'Unauthorized' }, 401);

  const raw = await readJsonObject(request);
  if (!raw) return json({ ok: false, error: 'Invalid JSON' }, 400);

  const parsed = parseAiReviewInput(raw);
  if (!parsed.ok) return json({ ok: false, error: parsed.error }, 400);

  // The one picked in Settings; AI_REVIEW_MODEL (a Worker setting) counts until one is.
  let model: string;
  try {
    model = resolveAiModel((await getSettingsStrict())[AI_MODEL_KEY], workerSetting('AI_REVIEW_MODEL'));
  } catch (err) {
    console.error('admin/seo/ai-review: settings read failed', err);
    return json({ ok: false, error: 'The settings couldn’t be read just now, so nothing was sent. Please try again.' }, 503);
  }

  const outcome = await requestAiReview({
    apiKey: workerSetting('ANTHROPIC_API_KEY'),
    model,
    input: parsed.input,
  });

  if (!outcome.ok) {
    return json({ ok: false, configured: outcome.configured, error: outcome.error }, outcome.status);
  }
  return json({ ok: true, review: outcome.review });
};

// What the server adds to a request to Claude: the model, what the agency told it to know,
// and the site's other pages as visitors see them. Strict reads: a failed one stops the request, or Claude would
// go against notes it never saw.
import type { AiContext } from './ai-edits';
import { AI_MODEL_KEY, resolveAiModel } from './ai-models';
import { notesIn } from './ai-notes';
import { getSettingsStrict } from './content';
import { runSiteSeoAuditStrict, siteOutline } from './seo-audit';
import { workerSetting } from './worker-env';

export async function loadAiContext(path: string): Promise<{ apiKey: string; model: string; context: AiContext }> {
  const [settings, audit] = await Promise.all([getSettingsStrict(), runSiteSeoAuditStrict(true)]);
  return {
    apiKey: workerSetting('ANTHROPIC_API_KEY'),
    // The one picked in Settings; AI_REVIEW_MODEL (a Worker setting) counts until one is.
    model: resolveAiModel(settings[AI_MODEL_KEY], workerSetting('AI_REVIEW_MODEL')),
    context: { notes: notesIn(settings), outline: siteOutline(audit.rows, path) },
  };
}

export const CONTEXT_FAILED = 'The site’s settings and pages couldn’t be read just now, so nothing was sent. Please try again.';

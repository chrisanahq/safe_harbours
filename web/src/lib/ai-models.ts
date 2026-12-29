// Which Claude model "Suggest edits" uses, and the ones an editor can pick from in
// /admin/settings. The menu comes from Anthropic's own list, so a new model shows up by
// itself: https://platform.claude.com/docs/en/api/models/list
//
// Pure fetch module (no cloudflare:workers imports) so it can be unit-tested cleanly.
import { isRecord } from './plain-object';
import { cleanPlainText } from './seo-meta';

const MODELS_URL = 'https://api.anthropic.com/v1/models?limit=100';
const TIMEOUT_MS = 10_000;

/** Used until a model is picked (owner choice, 2026-12-28). */
export const DEFAULT_AI_REVIEW_MODEL = 'claude-sonnet-5-6';

/** Where the pick is kept in the `settings` table. Named after the tips that "Suggest edits" replaced. */
export const AI_MODEL_KEY = 'ai_review_model';

export const anthropicHeaders = (apiKey: string) => ({ 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' });

export const NO_KEY = '“Suggest edits” isn’t set up yet. Add ANTHROPIC_API_KEY in Cloudflare Worker secrets to turn it on.';
export const KEY_REJECTED = 'Claude rejected the site’s API key. Check ANTHROPIC_API_KEY in Cloudflare Worker secrets.';

const MODEL_RE = /^[a-z0-9][a-z0-9._:-]{2,79}$/i;
export const isModelName = (v: unknown): v is string => typeof v === 'string' && MODEL_RE.test(v);

/** The model to use: the first of these that is a model's name, else the default. */
export function resolveAiModel(...configured: (string | undefined)[]): string {
  return configured.map((m) => (m ?? '').trim()).find(isModelName) ?? DEFAULT_AI_REVIEW_MODEL;
}

export interface AiModel {
  id: string;
  name: string;
  /** The latest of its kind (Haiku, Sonnet, Opus …). */
  newest: boolean;
}

const supports = (v: unknown): boolean => isRecord(v) && v.supported === true;

/** Anthropic's answer as menu choices: models that stay, that take an effort, and that can answer in a set form. */
export function menuModels(body: unknown): AiModel[] {
  const listed = isRecord(body) && Array.isArray(body.data) ? body.data.filter(isRecord) : [];
  const lines = new Set<string>();
  const models: AiModel[] = [];
  for (const m of listed) { // the most recent first
    const can = isRecord(m.capabilities) ? m.capabilities : {};
    const setForm = !isRecord(can.structured_outputs) || supports(can.structured_outputs);
    if (!isModelName(m.id) || (m.lifecycle ?? 'active') !== 'active' || !isRecord(can.effort) || !supports(can.effort.medium) || !setForm) continue;
    const line = typeof m.line === 'string' ? m.line : '';
    models.push({ id: m.id, name: cleanPlainText(m.display_name, 80) || m.id, newest: line !== '' && !lines.has(line) });
    lines.add(line);
  }
  return models;
}

export type AiModelsOutcome = { ok: true; models: AiModel[] } | { ok: false; status: number; error: string };

/** Ask Anthropic which models this key can use. Free, and sends nothing but the key. */
export async function listAiModels(apiKey: string, fetchFn: typeof fetch = fetch): Promise<AiModelsOutcome> {
  if (!apiKey) return { ok: false, status: 503, error: NO_KEY };
  try {
    const res = await fetchFn(MODELS_URL, { headers: anthropicHeaders(apiKey), signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (res.status === 401 || res.status === 403) return { ok: false, status: 502, error: KEY_REJECTED };
    const models = res.ok ? menuModels(await res.json()) : [];
    if (models.length > 0) return { ok: true, models };
    console.error(`[ai-models] no usable list (HTTP ${res.status})`);
  } catch (err) {
    console.error('[ai-models] request failed', err);
  }
  return { ok: false, status: 502, error: 'Anthropic’s list of models couldn’t be loaded just now.' };
}

// Browser controller for components/SeoPanel.astro inside the three /admin editors.
// Runs the exact same evaluateSeo() engine as /admin/seo live as editors type,
// serializes atomic SEO saves to /api/admin/seo (sending only changed fields +
// expected state for 409 conflict checks, with keepalive on pagehide and a link
// navigation guard), and wires the optional "Ask AI to review" button.
import type { AiReviewResult } from './ai-review';
import type { KindAndBody } from './blocks';
import type { OtherPhraseEntry } from './seo-audit';
import { evaluateSeo, type CheckStatus, type EvaluateInput, type SeoCheckItem, type SeoReport } from './seo-check';
import { normalizePhrase, type PageSeoMeta, type SeoKind } from './seo-meta';

interface SeoPanelConfig {
  kind: SeoKind;
  item: string;
  path: string;
  editableMeta: boolean;
  defaultTitle: string;
  defaultDescription: string;
  savedEntry: PageSeoMeta;
  noindex: boolean;
  published: boolean;
  jobsFromFeed: boolean;
  today: string;
  publishedArticleSlugs?: string[];
  otherPhrases: OtherPhraseEntry[];
  aiConfigured: boolean;
  aiModel: string;
  initialBlocks?: KindAndBody[];
}

interface AdminRequestResult {
  ok: boolean;
  status?: number;
  error?: string;
  signedOut?: boolean;
  offline?: boolean;
  data?: Record<string, unknown>;
}

type ShEl = <K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props?: Partial<HTMLElementTagNameMap[K]>,
  ...children: (Node | string)[]
) => HTMLElementTagNameMap[K];

declare global {
  interface Window {
    shEl?: ShEl;
    shCollectBlocks?: () => KindAndBody[];
    shRequest?: (url: string, opts?: { json?: unknown; method?: string; timeout?: number }) => Promise<AdminRequestResult>;
    shRegisterSaver?: (saver: {
      waiting: () => boolean;
      flush: () => Promise<boolean>;
      stop: () => Promise<() => void>;
    }) => void;
  }
}

const STATUS_LABEL: Record<CheckStatus, string> = {
  good: 'Good',
  ok: 'OK',
  bad: 'Needs work',
};

/** Shared element builder (reuses window.shEl loaded by AdminLayout via admin-request.js). */
const makeEl: ShEl = (tag, props, ...children) => {
  if (window.shEl) return window.shEl(tag, props, ...children);
  const n = Object.assign(document.createElement(tag), props);
  n.append(...children);
  return n;
};

function setPill(pill: HTMLElement | null, prefix: string, status: CheckStatus, passed: number, total: number): void {
  if (!pill) return;
  pill.dataset.status = status;
  pill.textContent = `${prefix}: ${STATUS_LABEL[status]} (${passed}/${total})`;
}

function renderCheckList(container: HTMLElement | null, items: SeoCheckItem[]): void {
  if (!container) return;
  container.replaceChildren();
  for (const item of items) {
    const dot = makeEl('span', { className: 'seo-check__dot' });
    dot.setAttribute('aria-hidden', 'true');
    const body = makeEl(
      'div',
      { className: 'seo-check__body' },
      makeEl('strong', { className: 'seo-check__label', textContent: item.label }),
      makeEl('span', { className: 'seo-check__detail', textContent: item.detail }),
    );
    const li = makeEl('li', { className: 'seo-check' }, dot, body);
    li.dataset.status = item.status;
    container.append(li);
  }
}

function readVal(id: string): string {
  const node = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  return node?.value ?? '';
}

function readMetaVal(name: string): string {
  const node = document.querySelector<HTMLInputElement>(`[data-page-meta="${name}"]`);
  return node?.value ?? '';
}

function readMetaChecked(name: string): boolean {
  const node = document.querySelector<HTMLInputElement>(`[data-page-meta="${name}"]`);
  return node?.checked ?? false;
}

function buildEvaluateInput(cfg: SeoPanelConfig): EvaluateInput {
  const focusPhrase = readVal('seo-focus').trim();
  const normFocus = normalizePhrase(focusPhrase);
  const duplicateFocusPeers = normFocus
    ? cfg.otherPhrases.filter((o) => normalizePhrase(o.phrase) === normFocus).map((o) => o.label)
    : [];

  if (cfg.kind === 'article') {
    const title = readVal('f-title').trim();
    const excerpt = readVal('f-excerpt').trim();
    const ioRaw = readVal('f-indexOrder').trim();
    const featured = (document.getElementById('f-featured') as HTMLInputElement | null)?.checked ?? false;
    const related = [...document.querySelectorAll<HTMLInputElement>('[data-related]:checked')].map((n) => n.value);
    return {
      kind: 'article',
      item: cfg.item,
      path: cfg.path,
      title: title ? `${title} | Safe Harbours` : '',
      description: excerpt,
      usingFallbackDesc: excerpt === '',
      focusPhrase,
      duplicateFocusPeers,
      noindex: false,
      published: cfg.published,
      today: cfg.today,
      publishedArticleSlugs: cfg.publishedArticleSlugs,
      article: {
        title,
        excerpt,
        body: readVal('f-body'),
        heroImage: readVal('f-heroImage'),
        author: readVal('f-author'),
        date: readVal('f-date'),
        category: readVal('f-category'),
        related,
        indexOrder: ioRaw === '' ? null : Number(ioRaw),
        featured,
      },
    };
  }

  const blocks = window.shCollectBlocks ? window.shCollectBlocks() : (cfg.initialBlocks ?? []);

  if (cfg.kind === 'campaign') {
    const title = readMetaVal('title').trim();
    const description = readMetaVal('description').trim();
    return {
      kind: 'campaign',
      item: cfg.item,
      path: cfg.path,
      title,
      description,
      usingFallbackDesc: description === '',
      focusPhrase,
      duplicateFocusPeers,
      noindex: readMetaChecked('noindex'),
      published: cfg.published,
      jobsFromFeed: cfg.jobsFromFeed,
      today: cfg.today,
      blocks,
    };
  }

  const customTitle = readVal('seo-title').trim();
  const customDesc = readVal('seo-description').trim();
  const rawDesc = customDesc || cfg.defaultDescription;
  return {
    kind: 'page',
    item: cfg.item,
    path: cfg.path,
    title: customTitle || cfg.defaultTitle,
    description: rawDesc,
    usingFallbackDesc: rawDesc === '',
    focusPhrase,
    duplicateFocusPeers,
    noindex: cfg.noindex,
    published: true,
    today: cfg.today,
    blocks,
  };
}

function setFieldValue(target: HTMLInputElement | HTMLTextAreaElement | null, value: string): void {
  if (!target) return;
  target.value = value;
  target.dispatchEvent(new Event('input', { bubbles: true }));
  target.dispatchEvent(new Event('change', { bubbles: true }));
}

async function copyText(text: string, btn: HTMLButtonElement): Promise<void> {
  const prev = btn.textContent;
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy manually';
  }
  setTimeout(() => { btn.textContent = prev; }, 1600);
}

function makeSuggestionCard(
  heading: string,
  text: string,
  onUse?: () => void,
  useLabel = 'Use this',
): HTMLElement {
  const actions = makeEl('div', { className: 'seo-ai-card__actions' });
  if (onUse) {
    const useBtn = makeEl('button', { type: 'button', className: 'btn btn--ghost seo-ai-card__btn', textContent: useLabel });
    useBtn.addEventListener('click', () => {
      onUse();
      useBtn.textContent = 'Applied';
      setTimeout(() => { useBtn.textContent = useLabel; }, 1600);
    });
    actions.append(useBtn);
  }
  const copyBtn = makeEl('button', { type: 'button', className: 'btn btn--quiet seo-ai-card__btn', textContent: 'Copy' });
  copyBtn.addEventListener('click', () => { void copyText(text, copyBtn); });
  actions.append(copyBtn);

  const top = makeEl(
    'div',
    { className: 'seo-ai-card__head' },
    makeEl('span', { className: 'seo-ai-card__title', textContent: heading }),
    actions,
  );
  return makeEl('div', { className: 'seo-ai-card' }, top, makeEl('p', { className: 'seo-ai-card__text', textContent: text }));
}

function renderAiReview(container: HTMLElement, review: AiReviewResult, cfg: SeoPanelConfig): void {
  container.replaceChildren();
  container.hidden = false;

  if (review.summary) {
    container.append(makeEl('p', { className: 'seo-ai-summary', textContent: review.summary }));
  }

  const addTips = (title: string, tips: string[]) => {
    if (tips.length === 0) return;
    container.append(
      makeEl('h4', { className: 'seo-subhead', textContent: title }),
      makeEl('ul', { className: 'seo-ai-tips' }, ...tips.map((tip) => makeEl('li', { textContent: tip }))),
    );
  };
  addTips('Search suggestions', review.searchTips);
  addTips('AI citation suggestions', review.aiCitationTips);

  const suggestionsWrap = makeEl('div', { className: 'seo-ai-cards' });
  if (review.suggestedTitle) {
    const applyTitle = () => {
      if (cfg.kind === 'page') setFieldValue(document.getElementById('seo-title') as HTMLInputElement | null, review.suggestedTitle);
      else if (cfg.kind === 'campaign') setFieldValue(document.querySelector<HTMLInputElement>('[data-page-meta="title"]'), review.suggestedTitle);
      else setFieldValue(document.getElementById('f-title') as HTMLInputElement | null, review.suggestedTitle.replace(/\s*\|\s*Safe Harbours\s*$/i, '').trim());
    };
    suggestionsWrap.append(makeSuggestionCard('Suggested search title', review.suggestedTitle, applyTitle));
  }
  if (review.suggestedDescription) {
    const applyDesc = () => {
      if (cfg.kind === 'page') setFieldValue(document.getElementById('seo-description') as HTMLTextAreaElement | null, review.suggestedDescription);
      else if (cfg.kind === 'campaign') setFieldValue(document.querySelector<HTMLInputElement>('[data-page-meta="description"]'), review.suggestedDescription);
      else setFieldValue(document.getElementById('f-excerpt') as HTMLTextAreaElement | null, review.suggestedDescription);
    };
    suggestionsWrap.append(makeSuggestionCard('Suggested search description', review.suggestedDescription, applyDesc));
  }
  if (review.suggestedLeadAnswer) {
    suggestionsWrap.append(makeSuggestionCard('Clearer AI-quotable opening paragraph', review.suggestedLeadAnswer));
  }
  if (suggestionsWrap.childElementCount > 0) {
    container.append(
      makeEl('h4', { className: 'seo-subhead', textContent: 'Ready-to-use drafts (nothing changes unless you click)' }),
      suggestionsWrap,
    );
  }

  if (review.suggestedQuestions.length > 0) {
    const qList = makeEl('ul', { className: 'seo-ai-questions' });
    for (const q of review.suggestedQuestions) {
      const copyBtn = makeEl('button', { type: 'button', className: 'btn btn--quiet seo-ai-card__btn', textContent: 'Copy' });
      copyBtn.addEventListener('click', () => { void copyText(q, copyBtn); });
      qList.append(makeEl('li', { className: 'seo-ai-question' }, makeEl('span', { textContent: q }), copyBtn));
    }
    container.append(makeEl('h4', { className: 'seo-subhead', textContent: 'Question headings / FAQ ideas people ask AI' }), qList);
  }

  container.append(makeEl('p', { className: 'seo-ai-foot muted', textContent: `Reviewed by ${review.model}. Suggestions stay only for this editing session.` }));
}

export function initSeoPanel(): void {
  const panel = document.getElementById('sh-seo-panel');
  const cfgNode = document.getElementById('sh-seo-config');
  if (!panel || !cfgNode) return;

  let cfg: SeoPanelConfig;
  try {
    cfg = JSON.parse(cfgNode.textContent || '{}') as SeoPanelConfig;
  } catch {
    return;
  }

  const searchPill = document.getElementById('seo-pill-search');
  const aiPill = document.getElementById('seo-pill-ai');
  const snippetUrl = document.getElementById('seo-snippet-url');
  const snippetTitle = document.getElementById('seo-snippet-title');
  const snippetDesc = document.getElementById('seo-snippet-desc');
  const snippetNote = document.getElementById('seo-snippet-note');
  const searchList = document.getElementById('seo-list-search');
  const aiList = document.getElementById('seo-list-ai');
  const statsLine = document.getElementById('seo-stats');
  const titleCount = document.getElementById('seo-title-count');
  const descCount = document.getElementById('seo-desc-count');
  const saveStatus = document.getElementById('seo-save-status');
  const saveErr = document.getElementById('seo-save-error');
  const dupNote = document.getElementById('seo-dup-note');

  let lastReport: SeoReport | null = null;
  let evalTimer: ReturnType<typeof setTimeout> | undefined;

  function render(): void {
    const input = buildEvaluateInput(cfg);
    const report = evaluateSeo(input);
    lastReport = report;

    setPill(searchPill, 'Search', report.search.status, report.search.passed, report.search.total);
    setPill(aiPill, 'AI', report.ai.status, report.ai.passed, report.ai.total);

    if (snippetUrl) snippetUrl.textContent = report.snippet.url;
    if (snippetTitle) snippetTitle.textContent = report.snippet.title;
    if (snippetDesc) snippetDesc.textContent = report.snippet.description;
    if (snippetNote) {
      if (report.snippet.usingFallbackDesc) {
        snippetNote.textContent = 'Using the general site-wide description — write one specific to this page.';
        snippetNote.hidden = false;
      } else if (report.snippet.truncated) {
        snippetNote.textContent = 'May appear cut off in search results — aim for 120–155 characters.';
        snippetNote.hidden = false;
      } else {
        snippetNote.hidden = true;
      }
    }

    if (titleCount) titleCount.textContent = `${input.title.length} / 60`;
    if (descCount) descCount.textContent = `${input.description.length} / 155`;

    if (dupNote) {
      const peers = input.duplicateFocusPeers ?? [];
      if (peers.length > 0) {
        dupNote.textContent = `Same focus phrase as: ${peers.slice(0, 3).join(', ')}.`;
        dupNote.hidden = false;
      } else {
        dupNote.hidden = true;
      }
    }

    if (statsLine) {
      const s = report.stats;
      const parts = [
        `${s.wordCount} words`,
        `${s.headingCount} ${s.headingCount === 1 ? 'heading' : 'headings'}`,
        ...(s.faqCount > 0 ? [`${s.faqCount} FAQs`] : []),
        `${s.internalLinks} site ${s.internalLinks === 1 ? 'link' : 'links'}`,
      ];
      statsLine.textContent = parts.join(' · ');
    }

    renderCheckList(searchList, report.search.items);
    renderCheckList(aiList, report.ai.items);
  }

  function scheduleRender(): void {
    clearTimeout(evalTimer);
    evalTimer = setTimeout(render, 220);
  }

  // Re-evaluate live whenever anything in the editor pane changes, or when the page is published.
  const editPane = document.querySelector('.pane--edit') ?? document.body;
  editPane.addEventListener('input', scheduleRender, true);
  editPane.addEventListener('change', scheduleRender, true);
  editPane.addEventListener('click', (e) => {
    const t = e.target;
    if (t instanceof Element && t.closest('[data-remove], [data-duplicate], [data-move], [data-rep-add], [data-rep-remove], [data-rep-move], #palette button')) {
      scheduleRender();
    }
  });
  document.addEventListener('sh-published', () => {
    cfg.published = true;
    render();
  });
  const composer = document.getElementById('composer');
  if (composer) {
    new MutationObserver(scheduleRender).observe(composer, { childList: true, subtree: true });
  }

  // ---- Serialized, conflict-checked autosave for SEO fields -----------------
  // Sends ONLY fields that changed relative to `confirmed` (never overwriting
  // another tab's untouched field) + `expected: confirmed` so the server can
  // reject stale-tab conflicts with 409. Runs one request at a time so an older
  // write can never land on top of a newer one (same invariant as editor-save.js).
  let confirmed: PageSeoMeta = { ...(cfg.savedEntry ?? {}) };
  let rev = 0;
  let savedRev = 0;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<boolean> | null = null;
  let refused = false;
  let failed = false;
  let stopped = false;

  const setSaveState = (state: 'saved' | 'saving' | 'error', text: string) => {
    if (!saveStatus) return;
    saveStatus.dataset.state = state;
    saveStatus.textContent = text;
  };

  function showSaveError(message: string, reloadable = false): void {
    if (!saveErr) return;
    saveErr.replaceChildren(document.createTextNode(message));
    if (reloadable) {
      const btn = makeEl('button', { type: 'button', className: 'btn btn--ghost seo-ai-card__btn', textContent: 'Reload' });
      btn.style.marginLeft = '0.5rem';
      btn.addEventListener('click', () => { window.location.reload(); });
      saveErr.append(btn);
    }
    saveErr.hidden = false;
  }

  function dirtyPatch(): Record<string, string> {
    const patch: Record<string, string> = {};
    const focus = readVal('seo-focus').trim();
    if (focus !== (confirmed.focusPhrase ?? '')) patch.focusPhrase = focus;
    if (cfg.editableMeta) {
      const title = readVal('seo-title').trim();
      const desc = readVal('seo-description').trim();
      if (title !== (confirmed.title ?? '')) patch.title = title;
      if (desc !== (confirmed.description ?? '')) patch.description = desc;
    }
    return patch;
  }

  const seoWaiting = (): boolean => !stopped && !refused && (savedRev !== rev || running !== null);

  function flushSeo(): Promise<boolean> {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (refused) return Promise.resolve(false);
    if (running) return running;
    if (savedRev === rev) return Promise.resolve(true);

    const run = async (): Promise<boolean> => {
      while (savedRev !== rev && !refused) {
        const at = rev;
        const patch = dirtyPatch();
        if (Object.keys(patch).length === 0) {
          savedRev = at;
          failed = false;
          setSaveState('saved', 'Saved');
          if (saveErr) saveErr.hidden = true;
          continue;
        }
        if (!window.shRequest) return false;
        setSaveState('saving', 'Saving…');
        if (saveErr) saveErr.hidden = true;

        const r = await window.shRequest('/api/admin/seo', {
          json: { kind: cfg.kind, item: cfg.item, expected: confirmed, ...patch },
        });
        if (!r.ok) {
          failed = true;
          if (r.status === 409) {
            refused = true;
            stopped = true;
            setSaveState('error', 'Changed elsewhere');
            showSaveError(r.error ?? 'Someone else changed these search settings.', true);
          } else {
            setSaveState('error', 'Not saved');
            showSaveError(r.error ?? 'Could not save SEO settings.');
          }
          return false;
        }
        failed = false;
        const entry = r.data && typeof r.data.entry === 'object' && r.data.entry !== null
          ? (r.data.entry as PageSeoMeta)
          : {};
        confirmed = { ...entry };
        savedRev = at;
      }
      if (!refused) {
        setSaveState('saved', cfg.editableMeta ? 'Saved (live within ~1 min)' : 'Saved');
      }
      return !refused;
    };

    running = run().finally(() => { running = null; });
    return running;
  }

  async function stopSeo(): Promise<() => void> {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    stopped = true;
    if (running) await running;
    return () => {
      stopped = refused;
      if (seoWaiting()) void flushSeo();
    };
  }

  function scheduleSave(): void {
    if (refused) {
      setSaveState('error', 'Changed elsewhere');
      return;
    }
    rev += 1;
    failed = false;
    setSaveState('saving', 'Saving…');
    clearTimeout(saveTimer);
    if (!stopped) saveTimer = setTimeout(() => { void flushSeo(); }, 650);
  }

  for (const id of ['seo-title', 'seo-description', 'seo-focus']) {
    document.getElementById(id)?.addEventListener('input', () => {
      scheduleRender();
      scheduleSave();
    });
  }

  // Coordinate link clicks, beforeunload, and whole-page actions (move/delete)
  // through editor-save.js when present; fall back to standalone guards otherwise.
  if (window.shRegisterSaver) {
    window.shRegisterSaver({ waiting: seoWaiting, flush: flushSeo, stop: stopSeo });
  } else {
    document.addEventListener('click', (e) => {
      const t = e.target;
      const a = t instanceof Element ? t.closest<HTMLAnchorElement>('a[href]') : null;
      if (!a || a.target || a.closest('.rt-editor') || !seoWaiting() || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
        return;
      }
      e.preventDefault();
      void flushSeo().then((ok) => { if (ok) window.location.assign(a.href); });
    });

    window.addEventListener('beforeunload', (e) => {
      if (seoWaiting()) e.preventDefault();
    });
  }

  window.addEventListener('pagehide', () => {
    if (!seoWaiting() || failed) return;
    const patch = dirtyPatch();
    if (Object.keys(patch).length === 0) return;
    try {
      void fetch('/api/admin/seo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: cfg.kind, item: cfg.item, expected: confirmed, ...patch }),
        keepalive: true,
      }).catch(() => undefined);
    } catch {
      // Browser already prompted via beforeunload if keepalive cannot send.
    }
  });

  // Optional "Ask AI to review" button (calls Anthropic Claude via /api/admin/seo/ai-review).
  const aiBtn = document.getElementById('seo-ai-btn') as HTMLButtonElement | null;
  const aiOut = document.getElementById('seo-ai-output');
  const aiErr = document.getElementById('seo-ai-error');

  aiBtn?.addEventListener('click', () => {
    if (!window.shRequest || !aiOut) return;
    render();
    const input = buildEvaluateInput(cfg);
    const report = lastReport ?? evaluateSeo(input);

    aiBtn.disabled = true;
    const origLabel = aiBtn.textContent;
    aiBtn.textContent = 'Reviewing with AI…';
    if (aiErr) aiErr.hidden = true;

    void window.shRequest('/api/admin/seo/ai-review', {
      json: {
        kind: cfg.kind,
        path: cfg.path,
        title: input.title,
        description: report.snippet.usingFallbackDesc ? '' : input.description,
        focusPhrase: input.focusPhrase ?? '',
        plainText: report.plainText,
        headings: report.headings,
        faqCount: report.stats.faqCount,
        noindex: Boolean(input.noindex),
      },
      timeout: 55_000,
    }).then((r) => {
      aiBtn.disabled = false;
      aiBtn.textContent = origLabel;
      if (r.ok && r.data && typeof r.data.review === 'object' && r.data.review !== null) {
        renderAiReview(aiOut, r.data.review as AiReviewResult, cfg);
      } else if (aiErr) {
        aiErr.textContent = r.error ?? 'Could not run AI review right now.';
        aiErr.hidden = false;
      }
    });
  });

  render();
  setTimeout(render, 50);
}

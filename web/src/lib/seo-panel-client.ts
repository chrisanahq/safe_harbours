// Browser controller for components/SeoPanel.astro inside the three /admin editors.
// Runs the exact same evaluateSeo() engine as /admin/seo live as editors type,
// reuses window.shEl / window.shCollectBlocks / window.shCollectMeta /
// window.shCollectArticle, serializes atomic SEO saves with `expected` + `mine`
// (for lost-reply and mid-save keepalive recovery), coordinates with
// editor-save.js via window.shRegisterSaver, and wires "Ask AI to review".
import type { AiReviewResult } from './ai-review';
import type { KindAndBody } from './blocks';
import type { OtherPhraseEntry } from './seo-audit';
import { evaluateSeo, scoreWords, STATUS_WORDS, type CategorySummary, type EvaluateInput, type SeoCheckId, type SeoCheckItem, type SeoReport } from './seo-check';
import { normalizePhrase, sameSeoEntry, type PageSeoMeta, type SeoKind } from './seo-meta';

interface SeoPanelConfig {
  kind: SeoKind;
  item: string;
  path: string;
  editableMeta: boolean;
  defaultTitle: string;
  defaultDescription: string;
  savedEntry: PageSeoMeta;
  noindex: boolean;
  liveNoindex?: boolean;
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

interface CollectedArticle {
  title: string;
  heroImage: string;
  excerpt: string;
  date: string;
  author: string;
  category: string;
  indexOrder: number | null;
  featured: boolean;
  related: string[];
  body: string;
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
    shCollectMeta?: () => Record<string, unknown>;
    shCollectArticle?: () => CollectedArticle;
    shRequest?: (url: string, opts?: { json?: unknown; method?: string; timeout?: number }) => Promise<AdminRequestResult>;
    shRegisterSaver?: (saver: {
      waiting: () => boolean;
      flush: () => Promise<boolean>;
      stop: () => Promise<() => void>;
    }) => void;
  }
}

function setPill(pill: HTMLElement | null, name: string, score: CategorySummary): void {
  if (!pill) return;
  pill.dataset.status = score.status;
  const words = pill.querySelector('[data-words]');
  if (words) words.textContent = `${name}: ${scoreWords(score)}`;
}

function checkLine(shEl: ShEl, item: SeoCheckItem): HTMLLIElement {
  const mark = shEl('span', { className: 'seo-mark' });
  mark.setAttribute('aria-hidden', 'true');
  const li = shEl(
    'li',
    { className: 'seo-check' },
    mark,
    shEl('strong', { className: 'seo-check__label' }, shEl('span', { className: 'vh', textContent: `${STATUS_WORDS[item.status]}: ` }), item.label),
    shEl('span', { className: 'seo-check__detail', textContent: item.detail }),
  );
  li.dataset.status = item.status;
  return li;
}

/** One part of the panel: what still needs attention, and what passes folded away under it. */
function renderChecks(shEl: ShEl, part: HTMLElement | null, { items }: CategorySummary): void {
  if (!part) return;
  const todo = items.filter((i) => i.status !== 'good');
  const passed = items.filter((i) => i.status === 'good');
  part.querySelector('[data-todo]')?.replaceChildren(...todo.map((i) => checkLine(shEl, i)));
  part.querySelector('[data-passed] ul')?.replaceChildren(...passed.map((i) => checkLine(shEl, i)));
  const count = part.querySelector('[data-passed-count]');
  if (count) count.textContent = passed.length === 1 ? '1 check passed' : `${passed.length} checks passed`;
  part.querySelector<HTMLElement>('[data-passed]')?.toggleAttribute('hidden', passed.length === 0);
  part.querySelector<HTMLElement>('[data-clear]')?.toggleAttribute('hidden', todo.length > 0);
}

function readVal(id: string): string {
  const node = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
  return node?.value ?? '';
}

function buildEvaluateInput(cfg: SeoPanelConfig): EvaluateInput {
  const focusPhrase = readVal('seo-focus').trim();
  const normFocus = normalizePhrase(focusPhrase);
  const duplicateFocusPeers = normFocus
    ? cfg.otherPhrases.filter((o) => normalizePhrase(o.phrase) === normFocus).map((o) => o.label)
    : [];

  if (cfg.kind === 'article') {
    const a = window.shCollectArticle?.();
    const title = (a?.title ?? '').trim();
    const excerpt = (a?.excerpt ?? '').trim();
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
        body: a?.body ?? '',
        heroImage: a?.heroImage ?? '',
        author: a?.author ?? '',
        date: a?.date ?? '',
        category: a?.category ?? '',
        related: a?.related ?? [],
        indexOrder: a?.indexOrder ?? null,
        featured: a?.featured ?? false,
      },
    };
  }

  const blocks = window.shCollectBlocks ? window.shCollectBlocks() : (cfg.initialBlocks ?? []);

  if (cfg.kind === 'campaign') {
    const meta = window.shCollectMeta ? window.shCollectMeta() : {};
    const title = typeof meta.title === 'string' ? meta.title.trim() : '';
    const description = typeof meta.description === 'string' ? meta.description.trim() : '';
    const noindex = typeof meta.noindex === 'boolean' ? meta.noindex : cfg.noindex;
    return {
      kind: 'campaign',
      item: cfg.item,
      path: cfg.path,
      title,
      description,
      usingFallbackDesc: description === '',
      focusPhrase,
      duplicateFocusPeers,
      noindex,
      liveNoindex: cfg.liveNoindex,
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
    publishedArticleSlugs: cfg.publishedArticleSlugs,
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
  shEl: ShEl,
  heading: string,
  text: string,
  onUse?: () => void,
  useLabel = 'Use this',
): HTMLElement {
  const actions = shEl('div', { className: 'seo-ai-card__actions' });
  if (onUse) {
    const useBtn = shEl('button', { type: 'button', className: 'btn btn--ghost seo-ai-card__btn', textContent: useLabel });
    useBtn.addEventListener('click', () => {
      onUse();
      useBtn.textContent = 'Applied';
      setTimeout(() => { useBtn.textContent = useLabel; }, 1600);
    });
    actions.appendChild(useBtn);
  }
  const copyBtn = shEl('button', { type: 'button', className: 'btn btn--quiet seo-ai-card__btn', textContent: 'Copy' });
  copyBtn.addEventListener('click', () => { void copyText(text, copyBtn); });
  actions.appendChild(copyBtn);

  const top = shEl(
    'div',
    { className: 'seo-ai-card__head' },
    shEl('span', { className: 'seo-ai-card__title', textContent: heading }),
    actions,
  );
  return shEl('div', { className: 'seo-ai-card' }, top, shEl('p', { className: 'seo-ai-card__text', textContent: text }));
}

function renderAiReview(shEl: ShEl, container: HTMLElement, review: AiReviewResult, cfg: SeoPanelConfig): void {
  container.replaceChildren();
  container.hidden = false;

  if (review.summary) {
    container.appendChild(shEl('p', { className: 'seo-ai-summary', textContent: review.summary }));
  }

  const addTips = (title: string, tips: string[]) => {
    if (tips.length === 0) return;
    container.appendChild(shEl('h4', { className: 'seo-subhead', textContent: title }));
    container.appendChild(shEl('ul', { className: 'seo-ai-tips' }, ...tips.map((tip) => shEl('li', { textContent: tip }))));
  };
  addTips('Search suggestions', review.searchTips);
  addTips('AI citation suggestions', review.aiCitationTips);

  const suggestionsWrap = shEl('div', { className: 'seo-ai-cards' });
  if (review.suggestedTitle) {
    const applyTitle = () => {
      if (cfg.kind === 'page') setFieldValue(document.getElementById('seo-title') as HTMLInputElement | null, review.suggestedTitle);
      else if (cfg.kind === 'campaign') setFieldValue(document.querySelector<HTMLInputElement>('[data-page-meta="title"]'), review.suggestedTitle);
      else setFieldValue(document.getElementById('f-title') as HTMLInputElement | null, review.suggestedTitle.replace(/\s*\|\s*Safe Harbours\s*$/i, '').trim());
    };
    suggestionsWrap.appendChild(makeSuggestionCard(shEl, 'Suggested search title', review.suggestedTitle, applyTitle));
  }
  if (review.suggestedDescription) {
    const applyDesc = () => {
      if (cfg.kind === 'page') setFieldValue(document.getElementById('seo-description') as HTMLTextAreaElement | null, review.suggestedDescription);
      else if (cfg.kind === 'campaign') setFieldValue(document.querySelector<HTMLInputElement>('[data-page-meta="description"]'), review.suggestedDescription);
      else setFieldValue(document.getElementById('f-excerpt') as HTMLTextAreaElement | null, review.suggestedDescription);
    };
    suggestionsWrap.appendChild(makeSuggestionCard(shEl, 'Suggested search description', review.suggestedDescription, applyDesc));
  }
  if (review.suggestedLeadAnswer) {
    suggestionsWrap.appendChild(makeSuggestionCard(shEl, 'Clearer AI-quotable opening paragraph', review.suggestedLeadAnswer));
  }
  if (suggestionsWrap.childElementCount > 0) {
    container.appendChild(shEl('h4', { className: 'seo-subhead', textContent: 'Ready-to-use drafts (nothing changes unless you click)' }));
    container.appendChild(suggestionsWrap);
  }

  if (review.suggestedQuestions.length > 0) {
    const qList = shEl('ul', { className: 'seo-ai-questions' });
    for (const q of review.suggestedQuestions) {
      const copyBtn = shEl('button', { type: 'button', className: 'btn btn--quiet seo-ai-card__btn', textContent: 'Copy' });
      copyBtn.addEventListener('click', () => { void copyText(q, copyBtn); });
      qList.appendChild(shEl('li', { className: 'seo-ai-question' }, shEl('span', { textContent: q }), copyBtn));
    }
    container.appendChild(shEl('h4', { className: 'seo-subhead', textContent: 'Question headings / FAQ ideas people ask AI' }));
    container.appendChild(qList);
  }

  container.appendChild(shEl('p', { className: 'seo-ai-foot muted', textContent: `Reviewed by ${review.model}. Suggestions stay only for this editing session.` }));
}

function applyLocalPatch(base: PageSeoMeta, patch: Record<string, string>): PageSeoMeta {
  const next: PageSeoMeta = { ...base };
  for (const key of ['title', 'description', 'focusPhrase'] as const) {
    if (!Object.hasOwn(patch, key)) continue;
    if (patch[key]) next[key] = patch[key];
    else Reflect.deleteProperty(next, key);
  }
  return next;
}

export function initSeoPanel(): void {
  const panel = document.getElementById('sh-seo-panel');
  const cfgNode = document.getElementById('sh-seo-config');
  const rawEl = window.shEl;
  if (!panel || !cfgNode || !rawEl) return;
  const shEl: ShEl = rawEl;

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
  const searchPart = document.getElementById('seo-part-search');
  const aiPart = document.getElementById('seo-part-ai');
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

    setPill(searchPill, 'Search', report.search);
    setPill(aiPill, 'AI', report.ai);

    if (snippetUrl) snippetUrl.textContent = report.snippet.url;
    if (snippetTitle) snippetTitle.textContent = report.snippet.title;
    if (snippetDesc) snippetDesc.textContent = report.snippet.description;

    // The count takes the colour of the check it belongs to.
    const setCount = (el: HTMLElement | null, id: SeoCheckId, length: number, best: number) => {
      if (!el) return;
      el.textContent = `${length} of ${best} characters`;
      el.dataset.status = report.search.items.find((i) => i.id === id)?.status ?? 'good';
    };
    setCount(titleCount, 'title', input.title.length, 60);
    setCount(descCount, 'description', input.description.length, 155);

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

    renderChecks(shEl, searchPart, report.search);
    renderChecks(shEl, aiPart, report.ai);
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
    if (cfg.kind === 'campaign') {
      const meta = window.shCollectMeta ? window.shCollectMeta() : {};
      if (typeof meta.noindex === 'boolean') cfg.liveNoindex = meta.noindex;
    }
    render();
  });
  const composer = document.getElementById('composer');
  if (composer) {
    new MutationObserver(scheduleRender).observe(composer, { childList: true, subtree: true });
  }

  // ---- Serialized, conflict-checked autosave for SEO fields -----------------
  // Sends ONLY fields touched by this tab (never overwriting another tab's
  // untouched field) + `expected: confirmed` + `mine: unanswered` (this tab's
  // own prior unanswered writes, matching editor-save.js so lost responses and
  // mid-save pagehide keepalives never trigger false 409 conflicts).
  let confirmed: PageSeoMeta = { ...cfg.savedEntry };
  let unanswered: PageSeoMeta[] = [];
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

  function showSaveError(message: string, action?: 'reload' | 'retry'): void {
    if (!saveErr) return;
    saveErr.replaceChildren(document.createTextNode(message));
    if (action === 'reload' || action === 'retry') {
      const btn = shEl('button', {
        type: 'button',
        className: 'btn btn--ghost seo-ai-card__btn',
        textContent: action === 'reload' ? 'Reload' : 'Try again',
      });
      btn.style.marginLeft = '0.5rem';
      btn.addEventListener('click', () => {
        if (action === 'reload') window.location.reload();
        else void flushSeo();
      });
      saveErr.appendChild(btn);
    }
    saveErr.hidden = false;
  }

  function dirtyPatch(): Record<string, string> {
    const patch: Record<string, string> = {};
    const fieldVals: { key: 'focusPhrase' | 'title' | 'description'; val: string }[] = [
      { key: 'focusPhrase', val: readVal('seo-focus').trim() },
      ...(cfg.editableMeta
        ? [
            { key: 'title' as const, val: readVal('seo-title').trim() },
            { key: 'description' as const, val: readVal('seo-description').trim() },
          ]
        : []),
    ];
    for (const { key, val } of fieldVals) {
      const baseVal = confirmed[key] ?? '';
      // Also include fields that an unanswered save from this tab may have written,
      // so reverting a field back to its original value after a lost response clears D1.
      const inUnanswered = unanswered.some((u) => (u[key] ?? '') !== baseVal);
      if (val !== baseVal || inUnanswered) patch[key] = val;
    }
    return patch;
  }

  function rememberPending(entry: PageSeoMeta): void {
    if (!unanswered.some((u) => sameSeoEntry(u, entry))) {
      unanswered = [...unanswered, entry];
    }
  }

  const seoWaiting = (): boolean => !stopped && !refused && (savedRev !== rev || failed || running !== null);

  function flushSeo(): Promise<boolean> {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (refused) return Promise.resolve(true);
    if (running) return running;
    if (savedRev === rev && !failed) return Promise.resolve(true);

    const run = async (): Promise<boolean> => {
      while ((savedRev !== rev || failed) && !refused) {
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

        const mineSnapshot = [...unanswered];
        const predicted = applyLocalPatch(confirmed, patch);
        rememberPending(predicted);

        const r = await window.shRequest('/api/admin/seo', {
          json: { kind: cfg.kind, item: cfg.item, expected: confirmed, mine: mineSnapshot, ...patch },
        });
        if (!r.ok) {
          failed = true;
          if (r.status === 409) {
            refused = true;
            stopped = true;
            unanswered = [];
            setSaveState('error', 'Changed elsewhere');
            showSaveError(r.error ?? 'Someone else changed these search settings.', 'reload');
          } else {
            setSaveState('error', 'Not saved');
            showSaveError(r.error ?? 'Could not save SEO settings.', 'retry');
          }
          return false;
        }
        failed = false;
        unanswered = [];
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
    const mineSnapshot = [...unanswered];
    try {
      void fetch('/api/admin/seo', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: cfg.kind, item: cfg.item, expected: confirmed, mine: mineSnapshot, ...patch }),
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
        renderAiReview(shEl, aiOut, r.data.review as AiReviewResult, cfg);
      } else if (aiErr) {
        aiErr.textContent = r.error ?? 'Could not run AI review right now.';
        aiErr.hidden = false;
      }
    });
  });

  render();
  setTimeout(render, 50);
}

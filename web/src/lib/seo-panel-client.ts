// Browser controller for components/SeoPanel.astro inside the three /admin editors.
// Runs the exact same evaluateSeo() engine as /admin/seo live as editors type,
// autosaves focus phrases (and main-page title/description) to /api/admin/seo,
// and wires the optional "Ask AI to review" button (/api/admin/seo/ai-review).
import type { AiReviewResult } from './ai-review';
import type { KindAndBody } from './blocks';
import { evaluateSeo, type CheckStatus, type EvaluateInput, type SeoCheckItem, type SeoReport } from './seo-check';
import { normalizePhrase, type SeoKind } from './seo-meta';
import type { OtherPhraseEntry } from './seo-audit';

interface SeoPanelConfig {
  kind: SeoKind;
  item: string;
  path: string;
  editableMeta: boolean;
  defaultTitle: string;
  defaultDescription: string;
  noindex: boolean;
  otherPhrases: OtherPhraseEntry[];
  aiConfigured: boolean;
  aiModel: string;
  initialBlocks?: KindAndBody[];
}

interface AdminRequestResult {
  ok: boolean;
  error?: string;
  signedOut?: boolean;
  data?: Record<string, unknown>;
}

declare global {
  interface Window {
    shCollectBlocks?: () => KindAndBody[];
    shRequest?: (url: string, opts?: { json?: unknown; method?: string; timeout?: number }) => Promise<AdminRequestResult>;
  }
}

const STATUS_LABEL: Record<CheckStatus, string> = {
  good: 'Good',
  ok: 'OK',
  bad: 'Needs work',
};

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setPill(pill: HTMLElement | null, prefix: string, status: CheckStatus, passed: number, total: number): void {
  if (!pill) return;
  pill.dataset.status = status;
  pill.textContent = `${prefix}: ${STATUS_LABEL[status]} (${passed}/${total})`;
}

function renderCheckList(container: HTMLElement | null, items: SeoCheckItem[]): void {
  if (!container) return;
  container.replaceChildren();
  for (const item of items) {
    const li = el('li', 'seo-check');
    li.dataset.status = item.status;
    const dot = el('span', 'seo-check__dot');
    dot.setAttribute('aria-hidden', 'true');
    const body = el('div', 'seo-check__body');
    body.append(el('strong', 'seo-check__label', item.label), el('span', 'seo-check__detail', item.detail));
    li.append(dot, body);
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
      blocks,
    };
  }

  // Fixed main page: custom override from #seo-title / #seo-description, else default.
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
  const card = el('div', 'seo-ai-card');
  const top = el('div', 'seo-ai-card__head');
  top.append(el('span', 'seo-ai-card__title', heading));
  const actions = el('div', 'seo-ai-card__actions');
  if (onUse) {
    const useBtn = el('button', 'btn btn--ghost seo-ai-card__btn', useLabel);
    useBtn.type = 'button';
    useBtn.addEventListener('click', () => {
      onUse();
      useBtn.textContent = 'Applied';
      setTimeout(() => { useBtn.textContent = useLabel; }, 1600);
    });
    actions.append(useBtn);
  }
  const copyBtn = el('button', 'btn btn--quiet seo-ai-card__btn', 'Copy');
  copyBtn.type = 'button';
  copyBtn.addEventListener('click', () => { void copyText(text, copyBtn); });
  actions.append(copyBtn);
  top.append(actions);
  card.append(top, el('p', 'seo-ai-card__text', text));
  return card;
}

function renderAiReview(container: HTMLElement, review: AiReviewResult, cfg: SeoPanelConfig): void {
  container.replaceChildren();
  container.hidden = false;

  if (review.summary) {
    container.append(el('p', 'seo-ai-summary', review.summary));
  }

  const addTips = (title: string, tips: string[]) => {
    if (tips.length === 0) return;
    container.append(el('h4', 'seo-subhead', title));
    const ul = el('ul', 'seo-ai-tips');
    for (const tip of tips) ul.append(el('li', undefined, tip));
    container.append(ul);
  };
  addTips('Search suggestions', review.searchTips);
  addTips('AI citation suggestions', review.aiCitationTips);

  const suggestionsWrap = el('div', 'seo-ai-cards');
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
    container.append(el('h4', 'seo-subhead', 'Ready-to-use drafts (nothing changes unless you click)'), suggestionsWrap);
  }

  if (review.suggestedQuestions.length > 0) {
    container.append(el('h4', 'seo-subhead', 'Question headings / FAQ ideas people ask AI'));
    const qList = el('ul', 'seo-ai-questions');
    for (const q of review.suggestedQuestions) {
      const li = el('li', 'seo-ai-question');
      const copyBtn = el('button', 'btn btn--quiet seo-ai-card__btn', 'Copy');
      copyBtn.type = 'button';
      copyBtn.addEventListener('click', () => { void copyText(q, copyBtn); });
      li.append(el('span', undefined, q), copyBtn);
      qList.append(li);
    }
    container.append(qList);
  }

  container.append(el('p', 'seo-ai-foot muted', `Reviewed by ${review.model}. Suggestions stay only for this editing session.`));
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

  // Re-evaluate live whenever anything in the editor pane changes.
  const editPane = document.querySelector('.pane--edit') ?? document.body;
  editPane.addEventListener('input', scheduleRender, true);
  editPane.addEventListener('change', scheduleRender, true);
  editPane.addEventListener('click', (e) => {
    const t = e.target;
    if (t instanceof Element && t.closest('[data-remove], [data-duplicate], [data-move], [data-rep-add], [data-rep-remove], [data-rep-move], #palette button')) {
      scheduleRender();
    }
  });
  const composer = document.getElementById('composer');
  if (composer) {
    new MutationObserver(scheduleRender).observe(composer, { childList: true, subtree: true });
  }

  // Autosave SEO-specific fields (focus phrase, plus main-page search title/description)
  // to /api/admin/seo — independent of draft block/article saves.
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  let saveSeq = 0;

  async function saveSeoFields(): Promise<void> {
    if (!window.shRequest) return;
    const seq = ++saveSeq;
    if (saveStatus) {
      saveStatus.dataset.state = 'saving';
      saveStatus.textContent = 'Saving…';
    }
    if (saveErr) saveErr.hidden = true;

    const payload: Record<string, string> = {
      kind: cfg.kind,
      item: cfg.item,
      focusPhrase: readVal('seo-focus'),
    };
    if (cfg.editableMeta) {
      payload.title = readVal('seo-title');
      payload.description = readVal('seo-description');
    }

    const r = await window.shRequest('/api/admin/seo', { json: payload });
    if (seq !== saveSeq) return;
    if (r.ok) {
      if (saveStatus) {
        saveStatus.dataset.state = 'saved';
        saveStatus.textContent = cfg.editableMeta ? 'Saved (live within ~1 min)' : 'Saved';
      }
    } else {
      if (saveStatus) {
        saveStatus.dataset.state = 'error';
        saveStatus.textContent = 'Not saved';
      }
      if (saveErr) {
        saveErr.textContent = r.error ?? 'Could not save SEO settings.';
        saveErr.hidden = false;
      }
    }
  }

  const scheduleSave = () => {
    clearTimeout(saveTimer);
    if (saveStatus) {
      saveStatus.dataset.state = 'saving';
      saveStatus.textContent = 'Saving…';
    }
    saveTimer = setTimeout(() => {
      saveTimer = undefined;
      void saveSeoFields();
    }, 650);
  };

  window.addEventListener('pagehide', () => {
    if (saveTimer !== undefined) {
      clearTimeout(saveTimer);
      saveTimer = undefined;
      void saveSeoFields();
    }
  });

  for (const id of ['seo-title', 'seo-description', 'seo-focus']) {
    document.getElementById(id)?.addEventListener('input', () => {
      scheduleRender();
      scheduleSave();
    });
  }

  // Optional "Ask AI to review" button (calls Anthropic Claude via /api/admin/seo/ai-review).
  const aiBtn = document.getElementById('seo-ai-btn') as HTMLButtonElement | null;
  const aiOut = document.getElementById('seo-ai-output');
  const aiErr = document.getElementById('seo-ai-error');

  aiBtn?.addEventListener('click', () => {
    if (!window.shRequest || !aiOut) return;
    render(); // ensure latest edits are captured before sending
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
      timeout: 35_000,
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

  // Initial evaluation once composer.js has populated the cards (or immediately on articles).
  render();
  setTimeout(render, 50);
}

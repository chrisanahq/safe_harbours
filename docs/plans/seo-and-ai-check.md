# Search & AI Optimization ("Search & AI check")

A Yoast-style evaluator inside `/admin` that scores pages and articles for both
traditional search engines (Google) and AI answer engines (ChatGPT Search,
Perplexity, Claude, Google AI Overviews), paired with automatic public-site
structured data and crawler signals so AI bots understand, trust, and link back
to Safe Harbours.

## Owner decisions (2026-12-28)

Recorded verbatim from the design walkthrough:

- **Extras alongside the live editor panel:**
  - "Public-site AI & search signals (Article/FAQ/Breadcrumb structured data, article share images, robots.txt & llms.txt updates — no DB changes)"
  - "Site-wide Search & AI overview screen in /admin (spot weak pages and duplicates at a glance)"
  - "Save each page's focus phrase to remember it & warn on duplicates (stored in existing settings — no DB migration)"
- **Main-page search titles & descriptions:**
  - "Make them editable in /admin (stored in existing settings, live within ~1 min — no DB migration)"
- **Optional external AI critique:**
  - "Also add an optional 'Ask AI to review' button using an external AI API"
  - Provider: "Anthropic (Claude Sonnet 5.6) — strongest writing & AI-citation critique; needs ANTHROPIC_API_KEY Worker secret (~pennies/click)"
  - Response shape: "Critique + ready-to-use suggestions (suggested search description, clearer AI-quotable intro, and FAQ/heading ideas — never auto-applied without clicking)"

- **Choosing the model (2026-12-28):** "add the model menu to the Settings screen and make it fetch the options from anthropic"

**Database schema changes:** None. All saved SEO overrides (main-page search
title & description, and per-page focus phrases) live in the existing `settings`
key/value table under `seo_meta` (JSON), matching `marketing_pixels` and
`form_conversions`.

## Walkthrough diagram

```mermaid
flowchart LR
  A["1. What goes in<br/>Editor types in /admin<br/>Title, description, address,<br/>sections, FAQs, links, images,<br/>optional focus phrase"] --> B["2. What happens<br/>Instant local check in browser<br/>Search check + AI citation check<br/>+ Live snippet preview"]
  B --> C["3. Who acts<br/>Editor improves amber/red items<br/>and publishes when ready.<br/>Advice only — never blocks."]
  B -. "Only on deliberate click" .-> D["Optional: Ask AI to review<br/>POST /api/admin/seo/ai-review<br/>Anthropic Claude Sonnet 5.6<br/>Critique + copy/apply suggestions"]
  C --> E["Public-site signals<br/>Article, FAQPage &amp; BreadcrumbList JSON-LD,<br/>per-article OG images, updated robots.txt,<br/>campaign pages in /llms.txt, sitemap lastmod"]
```

## Architecture & parts

| Piece | File(s) | Notes |
|---|---|---|
| Saved SEO metadata (`seo_meta` in `settings`) | `web/src/lib/seo-meta.ts`, `web/src/lib/main-page-meta.ts` | Validates & cleans custom main-page title/description and per-page focus phrases; finds duplicate focus phrases; carries entries across address changes (`lib/page-actions.ts`). |
| Shared Search + AI checker | `web/src/lib/seo-check.ts` | Pure TypeScript, zero Worker/Node deps. Extracts text, headings, paragraphs, lists, FAQs, images, links, and schema cues from blocks or articles. Runs identically in the browser editor, `/admin/seo`, and Vitest. |
| Structured data builders | `web/src/lib/structured-data.ts` | Pure Schema.org JSON-LD builders for `Organization` (with `@id`), `Article`, `FAQPage`, and `BreadcrumbList`. |
| Anthropic AI review | `web/src/lib/ai-review.ts`, `web/src/pages/api/admin/seo/ai-review.ts` | Calls Anthropic Messages API (the model picked in `/admin/settings`, else the Worker setting `AI_REVIEW_MODEL`, else `claude-sonnet-5-6`) using `ANTHROPIC_API_KEY` Worker secret. Only sends visible page text when clicked; caps input size; rate-limited per isolate; returns structured JSON tips + copy/apply suggestions. |
| Model menu | `web/src/lib/ai-models.ts`, `web/src/pages/api/admin/seo/ai-models.ts`, `web/src/pages/admin/settings.astro` | The options are Anthropic's own list (`GET /v1/models`, free, sends only the key), read when Settings opens. Leaves out models being retired and those without the low effort a review asks for. The pick is `ai_review_model` in the `settings` table. |
| Admin SEO save endpoint | `web/src/pages/api/admin/seo.ts` | Authed, strict settings read before write, flushes edge cache for edited main pages. |
| Live editor panel | `web/src/components/SeoPanel.astro`, `web/src/lib/seo-panel-client.ts` | Mounted in main-page (except `menu`), campaign-page, and article editors. Scores on its top line; inside, what needs attention first (passed checks are folded away), then the search-result preview with the main-page title/description and focus phrase (+ duplicate warning), then "Ask AI to review". |
| Site-wide Search & AI overview | `web/src/pages/admin/seo/index.astro` | Strict reads (`notLoaded` on failure), a list of every page grouped by type with its Search & AI scores. Beside it, the state of the whole site and "What to fix first" (`siteFixes` in `lib/seo-audit.ts`): each problem once, with its number of pages; picking one narrows the list. What the site does by itself (crawlers, indexes, structured data) is at the bottom. The marks are shared with the panel in `web/src/styles/seo-status.css`. |
| Public signals | `web/src/layouts/ThemeLayout.astro`, `web/public/robots.txt`, `web/src/lib/llms-txt.ts`, `web/src/lib/sitemap.ts`, public `.astro` pages | Applies main-page SEO overrides, per-article `og:image`/`og:type`, JSON-LD schemas, `Claude-SearchBot`/`Claude-User`/`Perplexity-User` in `robots.txt`, public campaign pages in `/llms.txt`, and `lastmod` in `/sitemap.xml`. |

## Sources & standards

- Yoast SEO analysis & readability criteria: `yoast.com/features/seo-analysis/`
- Google Search Central structured data & AI search guidance: `developers.google.com/search/docs/appearance/structured-data/intro-structured-data`
- Generative Engine Optimization (GEO): Aggarwal et al. (Princeton / IIT Delhi, KDD) — factual density, direct answers, and quotations improve AI citation rates; keyword stuffing hurts them.
- Official AI crawler docs: OpenAI (`OAI-SearchBot`, `ChatGPT-User`, `GPTBot`), Anthropic (`Claude-SearchBot`, `Claude-User`, `ClaudeBot`), Perplexity (`PerplexityBot`, `Perplexity-User`), `llmstxt.org`.

# Suggest edits: Claude rewords a page, a person decides

One button in the Search & AI check of every editor. Claude suggests new wording for the
page; the editor shows each edit as a tracked change to accept, change or discard. It
replaces the "Ask AI to review" tips of [seo-and-ai-check.md](seo-and-ai-check.md).

## Owner decisions (2026-12-28)

- The request: "Let’s make it so that the model can edit the copy to improve the SEO
  automatically. Like show a draft in review markup and the user can accept the edits or
  make modifications or discard."
- First drawing: "No, the visual appeal is not good. Can you use impeccable to help with this".
  The second, drawn inside the real editor: "Yes, build it".
- What Claude may suggest: "Also new questions" (on a page that has an FAQ section), beside rewording.
- "Review this page": "Replace it".

**Database:** no change. Edits nobody decided on are kept in the open editor only.

## How it goes

```mermaid
flowchart LR
  A["Editor clicks<br/>“Suggest edits”"] --> B["The browser lists the page's texts,<br/>each with an id"]
  B --> C["POST /api/admin/seo/ai-edits"]
  C --> D["Claude: new wording<br/>for some of the ids"]
  D --> E["The server drops what breaks a rule<br/>and marks new numbers “Check this”"]
  E --> F["Review: accept, change, discard.<br/>Marked on the page too"]
  F --> G["Accepted words go into the form's box,<br/>as if typed: draft, autosave, undo"]
  G --> H["Publish, as always"]
```

## Rules

- **Claude never writes to the site.** It answers with text for an id. Accepting puts that
  text in the box an editor would type in, so cleaning, saving and publishing are the box's own.
- **What it may not touch** has `fixed` in `lib/blocks.ts`: names, quotes, contact details,
  button words, the facts of a job. Links, pictures and tables are never editable. An edit
  that loses, adds or swaps a link is dropped, and so is one that changes an e-mail address or
  a phone number. Privacy, Terms and Complaints don't offer the button.
- **New facts:** the server compares numbers (digits and words) with the page's own text, and
  Claude names anything else it added. Either one marks the edit "Check this".
- **"Accept the rest"** leaves what needs a look of its own: "Check this", new questions, and
  the search title and description of a main page, which have no draft and go live in a minute.
- **A text that changed after Claude read it** is not overwritten: the edit says that it no
  longer fits. Of two texts that read the same neither can be edited, so that the wrong one
  never is (`findRun`). Undo is gone once someone has changed the accepted words.
- **Someone's own work comes first.** The review opens by itself only when nobody is typing and
  no window is open; otherwise it waits behind **Continue**. While someone writes their own
  wording nothing else can be decided, and it is kept when they go back to the form.
- **What the end of the review says** comes from the editor's own labels (saving, not saved,
  unpublished), not from what was clicked.
- One edit is one paragraph, heading or list item, however long the text box is.

## Parts

| Part | File |
|---|---|
| What is sent, the prompt, checking the answer | `web/src/lib/ai-edits.ts`, `web/src/pages/api/admin/seo/ai-edits.ts` |
| The page's texts, the marks, putting new words in a box | `web/src/lib/suggest-texts.ts` |
| The review itself | `web/src/lib/suggest-edits-client.ts`, `web/src/styles/suggest-edits.css` |
| What the editors offer it (`window.shForm`, the `sh-page-drawn` event, `rt-set`) | `web/public/assets/composer.js`, the article editor, `web/src/lib/rich-text-client.ts` |

## Looked at first

- Yoast AI Optimize (Apply / Dismiss, reword only afterwards), Evernote (accept and reject in
  the text), Grammarly (a reason with each suggestion).
- Google: AI-written text is allowed, and a person should check it before it goes live
  (`developers.google.com/search/docs/fundamentals/using-gen-ai-content`).
- Word comparison: `diff` (jsdiff, BSD-3), already installed with Astro. Lexical has no
  tracked changes of its own.
- Structured outputs of the Claude API, instead of reading JSON out of prose.

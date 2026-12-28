# Editing more like WordPress: what was found, and the plan

Status: decided 2026-12-27 (below). Step 1, the bug fixes, went live on 2026-12-27 (#83), and so did step 2, old versions (#87). Step 3, editing on the page, went live the same day (#88). Step 4, pictures, went live on 2026-12-28 (#90), with the wording fixes and six topics for the articles. Step 5, pages and menu, went live the same day (#92). Publishing at a set time, the last step, went live on 2026-12-28 too (#93), with a tidier Our Impact page. Everything planned here is live. Reviewed at `eb53538` on 2026-12-27, on a local copy with sample content plus read-only visits to the public site.

Four testers and one researcher worked through the editor and the site; a second agent then tried to disprove every reported bug. Severity below is the second agent's.

The owner misses all four (2026-12-27): editing on the page, undo and old versions, a picture library, pages and menu.

## Decisions (owner, 2026-12-27, from question prompts)

| Question | His answer |
|---|---|
| Fix the most important problems first? | "Yes, fix them (Recommended)": one set of changes, which he approves before it goes live |
| How far should editing on the page go? | "Short text on the page (Recommended)": headings, names and button words are typed on the page; clicking a paragraph opens its box beside it |
| Where should old versions be kept? | "In one new table": also records who published each version |
| The picture library as drawn: one window, remove or swap, title photos, pictures in articles, descriptions | "Yes, and add deleting": deleting is refused while a page uses the picture |
| Wrong wording on live pages | "Draft fixes for me (Recommended)": nothing is published until he approves it |
| Pages and menu as drawn (2026-12-28): a menu with Publish and old versions; Copy, Take offline and Change the address for campaign pages and articles; editable words on Careers and Resources | "Yes, build it all (Recommended)" |
| Where the link to Our Impact goes (2026-12-28) | "Under Our Story (Recommended)" |
| Should the 12 main pages go offline or change address too? (2026-12-28) | "No, keep them fixed (Recommended)": they can be copied, and left out of the menu |
| Publishing at a set time as drawn (2026-12-28): pick a day and hour; it goes live by itself within a minute or two; no timer, no change to the tables | "Yes, build it (Recommended)" |
| Changes made after the time was picked (2026-12-28) | "They wait (Recommended)": what was seen when the time was picked is what goes live |
| Our Impact, now in the menu, looks unfinished (2026-12-28) | "fix it" |
| The Thank You page that nobody saw (2026-12-28) | "Start using it (Recommended)": the foster-parent form opens it since that day (Settings, Form conversions) |
| What that page promises (2026-12-28) | "Soon, no conditions": no day, and nothing about criteria. The message form on Contact Us and Book an Appointment says the same: "Change it to 'soon' (Recommended)" |

Schema sign-off: 2026-12-27, owner, "In one new table" (one new table for old versions, recording who published each; the last 50 published versions of each page are kept; undone by removing the table).

## The order

1. Fix the bugs. 2. Old versions: restore, throw away a draft, a 30-day trash, a warning when someone else changed the page. 3. Editing on the page; add a section where you want it, and copy one. 4. Pictures: library, remove, describe, hero photos, pictures inside articles. 5. Pages and menu: copy, take offline, change an address, edit the menu, edit the Careers and Resources wording; publishing at a set time last.

## Step 1: fixed in the first change

- A phone number that starts with 1 or +1 is silently changed to a wrong number and sent
- The map on the Contact Us page never appears; visitors see an empty space
- Search on the Resources page says "No resources match" for the featured article
- After a publish, returning visitors can keep seeing the old page for up to 4 hours
- The footer year is typed in as 2026 and will be out of date on January 1
- Newsletter sign-ups are counted as leads, although Settings says they count as 'sign_up'
- Phone and email clicks are probably not reaching Google Analytics
- A newly published article does not appear on the Resources page or in the feed
- Ctrl+Z does nothing in every formatted text box
- Leaving the editor just after typing, or while it says "Not saved", loses the work with no warning
- When the sign-in runs out mid-edit, the editor blames the connection and nothing saves
- The campaign pages list says "Unpublished edits" on every page that has been published
- A job posted from the editor never reaches visitors, although the editor says it is live
- A button link or map address the site refuses is stored blank while the screen says "Saved"
- Clicking a link in the preview takes it to another page, and typing then changes the wrong page on screen
- "Heading 1" pasted from Google Docs or Word is published as plain loose text, though the editor and preview show a heading
- Editing any word of an article removes its divider lines
- Bullet lists pasted from Word arrive as paragraphs starting with "·" and a run of spaces
- Clicking Link on an existing link shows an empty box, and pressing OK deletes the link
- Clicking Link with nothing selected turns the whole run of text into a link
- One plain click in "Related articles" clears the other choices and saves
- Changing an existing article's main picture leaves the old picture on its Resources card
- "Open" beside the live preview gives "page not found" for a new article, and the old version for an edited one
- Words between a "<" and a later ">" vanish from headings and other one-line boxes
- On a slow connection an older save can land last and replace newer text, while the screen says "Saved"
- For the first second after typing on an up-to-date page, Publish does nothing
- Resources search missed words with an apostrophe; an address typed with capitals was not found; phone digits corrected mid-number came out wrong; empty "Related Posts" headings; a step’s title painted over in the preview; the contact address shown twice in the preview; the formatting buttons scrolling out of view and not working from the keyboard; menu links going through a redirect; the phone number and email on Contact Us not being links.

## Smaller bugs, to fix with the matching editor work

- Sample wording such as "Write something…" goes live when a section is published unfilled (low). `web/src/lib/blocks.ts:92, 97, 102, 112, 150, 179, 196, 284 (starting values stored as real content)`
- Typing a heading for a steps section overwrites the first step's title in the preview (low). `web/public/assets/composer.js:306 (takes the first field of that name, including one inside a step); web/src/components/Steps.astro:13 (no heading element when blank)`
- Filling in "Intro (optional)" on the contact section removes the phone, email and address from the page (low). `web/src/components/ContactHero.astro:23-31; label at web/src/lib/blocks.ts:290`
- After editing the contact address once, the preview shows the address twice (low). `web/src/components/ContactHero.astro:29`
- The editor's preview is counted as real visits in Google Analytics (low). `web/src/components/ConsentBanner.astro (enable() and the stored check); web/src/layouts/ThemeLayout.astro (pixel loader and ConsentBanner)`
- The B, I and Link buttons do not work from the keyboard (low). `web/src/lib/rich-text-client.ts:106-137`
- Deleting an article leaves an empty gap in Related Posts on every article that listed it (low). `web/src/components/RelatedPosts.astro:12-16; web/src/components/PostCard.astro:16-18; web/src/lib/articles.ts:203-206 (delete does not touch other articles' lists)`
- Formatting buttons scroll out of sight in a long article, and headings, lists and links have no shortcuts (low). `web/src/pages/admin/articles/[slug].astro:184-190; web/src/lib/rich-text-client.ts:49-61 and 106-137`
- An apostrophe in the title makes an odd web address that can never be changed (low). `web/src/lib/articles.ts:217-225; web/src/pages/admin/articles/[slug].astro:93-94`
- A smaller photo that relies on a "turn me" tag is stored sideways (low). `web/public/assets/upload-image.js:19-20 (small pictures are sent untouched); web/src/lib/image-process.ts:84`
- A redirect can hide a real page with no warning, while the admin still calls the page Live (medium). `web/src/middleware.ts:66-76; web/src/lib/redirect-target.ts:104-128; web/src/pages/admin/pages/index.astro:29-35; web/src/pages/api/admin/redirects.ts:26-30`
- Settings and Redirects accept a page that does not exist, so visitors land on 'Page not found' (low). `web/src/lib/form-conversions.ts:70-73; web/src/lib/redirect-target.ts:129-148; web/public/assets/forms.js:238`
- A taken web address is quietly changed to '-2' when creating a campaign page (low). `web/src/pages/admin/pages/index.astro:32; web/src/lib/landing-pages.ts:237-247`
- A campaign page can show its old version, or 'not found', for a minute or two after publishing (low). `web/src/lib/landing-pages.ts:108-128; web/src/pages/[...slug].astro:31`
- Search descriptions are cut off mid-sentence, some are wrong, and editors cannot change the main pages' ones (low). `web/_mirror/*.meta.json line 4; web/src/layouts/ThemeLayout.astro:73-76; web/src/pages/our-impact.astro:15. Article ones come from the Excerpt box in /admin.`
- Every shared link shows the same half-blank photo, and that photo is given to Google as the logo (low). `web/src/layouts/ThemeLayout.astro:84-85 (logo) and 156 (share picture); web/src/pages/resources/[slug].astro:23`
- Picture descriptions are missing (low; since step 4 editors have a box to write them). `web/src/components/SiteHeader.astro:18, OffCanvasNav.astro:15, SiteFooter.astro:19, ValueCards.astro:26, Logos.astro:18, ZigZag.astro:31, ImageBlock.astro:13; web/public/`
- Every menu link goes through an unneeded redirect (low). `web/src/data/nav.ts:28-51; HomeHero.astro:22-23; PostCard.astro:19; ResourcesIndex.astro:21; ArticleHero.astro:22; RelatedPosts.astro:20; ResourceArticle.astro:24. The si`
- The phone number and email on Contact Us cannot be tapped (low). `web/src/components/ContactHero.astro:27-28`
- Some pages have blank headings, two main headings, or skipped heading levels (low). `web/src/components/Hero.astro:24, ImageBlock.astro:18, ContactHero.astro:22, TextBlock.astro:22 (always a main heading), ZigZag.astro:37 (always level 4)`
- Two card icons point to picture files that do not exist (low). `web/db/seed-about.sql:5, web/db/seed-book.sql:6, and the matching live content; web/public/assets/composer.js:190`

## Seen and left alone

- Typing while a publish is running ends with "up to date with the live site" when it is not: needs an unusually slow publish.
- Removing every section of a fixed page cannot be published, and the sections come back: only bites someone who stops at an empty page.
- The preview can miss a picture, or a section added while offline: needs a keystroke within a third of a second.
- On a job section, ordinary ways of writing pay or a town come out missing or doubled: jobs come from FileDrop now.
- A job section's background photo and its place on the page have no effect: jobs come from FileDrop now.
- One failed database read shows visitors an empty page and the site then keeps it: needs a database failure.
- Redirects made in the admin drop ad tracking tags: needs an ad link to a moved page.

## What a WordPress editor could do and this one cannot

- Older versions, and throwing away a draft
- Editing on the page itself
- Adding a section where you want it, and copying one
- Headings and lists inside text
- Taking a page down, renaming it, copying it, and a trash
- New ordinary pages, and the menu
- Search title and description for the fixed pages
- Pictures: describe, remove, reuse, and change the big ones
- Choosing a link instead of typing it
- Showing a draft to someone else
- Knowing someone else is editing the page
- Old versions of an article
- Take an article off the site without deleting it
- Pictures inside the article text
- Picture library
- Tables, quotes, dividers and alignment
- Schedule an article, and date it when it is published
- Order articles without numbers
- Change an article's web address
- Search and sharing details
- Finding and managing articles in the list
- Categories
- Quick links while writing
- See the Resources card before publishing
- See at a glance what is live, what is waiting and when it changed
- Take a page off the site without deleting it
- Publish at a set time
- Change the menu and footer
- Edit the Careers and Resources page wording
- Change a redirect, or send an old address to another site
- Count conversions per campaign page
- Menu, mobile menu and footer links
- Phone, email, address, social links and logo
- The whole Careers page
- Job pages: content, form questions and messages
- Resources page heading, intro, photo and sign-up section
- Text and picture around every article
- Page titles and search descriptions of the fixed pages
- Share picture, browser icon and organisation details
- Hero and background photos
- Home hero video, photos and buttons
- Pictures built into other sections
- Picture descriptions (alt text)
- Foster-parent and contact form wording
- Newsletter sign-up wording
- Emails the site sends, and who gets them
- Cookie notice
- Page not found, closed job and error pages
- Section headings' size, colours and column counts
- Hiding a main page, changing its address, or adding one below another
- Offering a file such as the promised guide
- What AI tools and feed readers are told

Wording and content problems found on the live pages are with the owner, not listed here.

## Research: making the editor more like WordPress

Read at commit eb53538. No tracked file changed; my scratch files are deleted.

Labels:
- **Measured**: I ran it.
- **Code**: read in this repo or in the named project's source.
- **Inferred**: my reasoning, not tested.
- Everything else is from the linked page.

### 1. Adopt or extend

**Recommendation: extend the home-made editor.** EmDash is the only real alternative. It already has most of what the owner misses, but not on-page editing of sections, which is how this site's pages are built. Look again when that changes.

| Option | Runs on Workers + D1 + R2 | On-page editing | Old versions | Pictures / menus | Monthly cost | Rebuild here (inferred) |
|---|---|---|---|---|---|---|
| **EmDash** 1.8.0 | [Yes, as an Astro integration](https://github.com/emdash-cms/emdash) | Yes for plain fields, article text and pictures. Sections open the admin form (code) | [Yes, plus trash, scheduling and locks](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/reference/content-lifecycle.mdx) | [Both](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/guides/menus.mdx) | Free software; Cloudflare usage | Large: 26 section types redefined, all content converted |
| **WordPress, headless** | No, separate host | In WordPress's own canvas, not this site's pages | Yes | Both | [From $28 on WP Engine, billed yearly](https://wpengine.com/plans/) | Large: every content read |
| **Payload** 3.97 | [Yes, but as a Next.js app](https://github.com/payloadcms/payload/blob/main/templates/with-cloudflare-d1/README.md) | [Live preview beside a form](https://payloadcms.com/docs/live-preview/overview); "Visual Editor" is listed under Enterprise | Not checked | Pictures yes; menus not checked | Free software; Cloudflare usage | Large: a second app |
| **Sanity** | No, hosted | [Click jumps to the field](https://www.sanity.io/docs/visual-editing/visual-editing-overlays) | [3 days free, 90 days on Growth](https://www.sanity.io/pricing) | Not checked | $0, or $15 per person | Large |
| **Storyblok** | No, hosted | [Click opens the section's form](https://www.storyblok.com/docs/concepts/visual-editor) | [1 day free, 30 days at $99](https://www.storyblok.com/pricing) | Not checked | $15 for two people on Starter, or $99 | Large |
| **Tina** | Content in Git; [self-hosting is documented for Node](https://tina.io/docs/self-hosted/overview), Workers unconfirmed | [Click focuses the field](https://tina.io/docs/contextual-editing/astro) | Git history | Not checked | [Free for 2 users](https://tina.io/pricing) | Large: D1 content moves to files |
| **Keystatic** | Content in Git | None found | Git history | [Cloud pictures on Pro](https://keystatic.com/docs/cloud) | $0, or from $10 | Large |
| **Decap** | Content in Git | [Preview pane only](https://decapcms.org/docs/intro/) | Git history | Uploads; menus not checked | Free | Large |
| **Directus** | No, [needs Docker and its own database](https://directus.com/docs/self-hosting/requirements) | [Click opens a drawer or popover](https://directus.com/docs/guides/content/visual-editor/frontend-library) | Not checked | Not checked | [Cloud from $99, or $89 billed yearly](https://directus.com/pricing) | Large |

**EmDash in more detail**
- **For it:**
  - It supports [Astro 6 or later](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/existing-project.mdx) and [Cloudflare Access sign-in](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/guides/authentication.mdx).
  - It makes a [redirect automatically when an address changes](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/guides/seo.mdx).
- **Against it:**
  - Its [click handler](https://github.com/emdash-cms/emdash/blob/main/packages/core/src/visual-editing/toolbar.ts) edits only text, rich-text and picture fields in place. Any other kind, including the sections field, opens the admin.
  - Its docs say it is ["not a visual page builder"](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/why-emdash.mdx).
  - Addresses with a slash inside, like `/program-description/complaints`, are [still on its roadmap](https://github.com/emdash-cms/emdash/issues/5550).
  - It is young: [1.0.1 on 28 September 2026, 1.8.0 on 14 December](https://github.com/emdash-cms/emdash/releases).

### 2. Editing on the page

**Recommendation: do it in two steps and stop there.**
1. Clicking anything in the preview opens and focuses its form field.
2. Plain-text fields (headings, names, button labels) can be typed into directly in the preview.

Keep formatted text in the form, where a click takes you to it.

**How others do it**
- **WordPress** edits a [block tree held in memory](https://developer.wordpress.org/block-editor/explanations/architecture/data-flow/), drawn in an [iframe](https://developer.wordpress.org/block-editor/how-to-guides/enqueueing-assets-in-the-editor/). It is not the real page.
- **Sanity, Storyblok, Tina and Directus** mark the real page with data attributes and send clicks to a form. That is step 1.
- **EmDash** sets `contenteditable="plaintext-only"` on the real element for plain text (code). That is step 2.

| Option | Work | Gain | Risk |
|---|---|---|---|
| Click jumps to field | Small. `composer.js` already does the reverse: focusing a field scrolls the preview | High | Low |
| Plain text in place | Medium. Write into the existing form input and fire `input`, so autosave and cleaning stay the same | High | Medium |
| Formatted text in place | Large | Moderate | High |

[Lexical supports running inside an iframe](https://lexical.dev/docs/concepts/shadow-dom), and its [iframe typing bug](https://github.com/facebook/lexical/issues/9336) is closed. The cost is the toolbar, the page's own styles, and links losing their button style (issue #55).

**Pitfalls here (from the code, not run)**
- `liveText` writes the form value back into the preview, which would move the cursor. Skip it for the element being typed in.
- `saveAndReload` reloads the preview, losing cursor and scroll position.
- Sections are matched by position. Between a reorder and the reload, a click could hit the wrong one.
- Several empty optional fields are not drawn, so they cannot be clicked. The form must stay.
- FAQ headings and buttons are links. Cancel the click, or the preview navigates away.
- Enter must not add a line break in a heading.
- Read `textContent`, not [`innerText`](https://developer.mozilla.org/en-US/docs/Web/API/HTMLElement/innerText), which follows on-screen styling.
- `plaintext-only` works in [all major browsers since March 2025](https://web-platform-dx.github.io/web-features-explorer/features/contenteditable-plaintextonly/).

### 3. Old versions and undo

**Recommendation:**
- Turn on text-box undo first. It is the smallest fix.
- Keep a version at every publish, using the existing tables.
- Turn Delete into a 30-day trash.
- Refuse a save when someone else has saved since you opened the page.

**Undo is currently dead in every formatted text box (measured).** With the installed Lexical 0.54, Ctrl+Z is intercepted, nothing handles it, and the text stays as it was. `@lexical/history` is not installed. The fix is [`registerHistory`](https://github.com/facebook/lexical/tree/main/packages/lexical-history), pinned to 0.54.0 like the other Lexical packages. Start it after the stored text loads, or undo could empty the box (inferred). A removed section needs its own "Undo" button, because text undo will not bring it back.

**What WordPress does by default**
- [Keeps every revision, plus one autosave per user](https://wordpress.org/documentation/article/revisions/).
- [Autosaves every 60 seconds; empties trash after 30 days](https://developer.wordpress.org/advanced-administration/wordpress/wp-config/).
- Treats a page as locked if another user was active in the [last 150 seconds](https://developer.wordpress.org/reference/functions/wp_check_post_lock/).

**Can old versions be stored with no table change? Yes.** Copy the published rows with `state = 'v:<time published>'`. WordPress does much the same, keeping revisions in its posts table under a different status.

- **Safe for visitors:** every public read asks for one exact state (code).
- **What must change:**
  - The two admin lists read all states (`landing-pages.ts:144`, `articles.ts:136`) and need a filter.
  - Delete removes every state (`landing-pages.ts:224`, `articles.ts:205`), so it would erase the history too.
  - Publishing a featured article clears that flag on all other rows, old versions included.
- **What it costs:**
  - There is nowhere proper to record who made a version.
  - `state` stops being a simple two-value column.
  - `content_blocks` has no uniqueness rule to stop a double copy.

**The alternative is one new `versions` table** holding a JSON snapshot, time and person. It is cleaner and gives one code path for all three content types, but needs the owner's sign-off. Choose it if "who changed this" matters.

**Rules for either choice**
- Copy, publish and prune in one [`batch()`](https://developers.cloudflare.com/d1/worker-api/d1-database/), which is all-or-nothing.
- Restore into the draft, never straight to live, and save the current draft as a version first.
- Restore by copying rows on the server. The normal save endpoint could strip old layout settings.

**How many:** the last 50 publishes per page, plus about 10 draft snapshots. All seeded content is about 240 KB (measured), so 50 copies of everything is about 12 MB. D1 allows [500 MB on the free plan](https://developers.cloudflare.com/d1/platform/limits/).

**Two people editing (issue #54):** send back the `updated_at` that was loaded, and refuse the save if it has changed. No table change.

**Today's only safety net** is [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/): 7 days on the free plan, 30 on paid. It overwrites the whole database, so it is for disasters only.

### 4. Picture library

**Recommendation:** add a "Choose from library" button beside every Upload button, backed by one small index object per picture in R2. Store the description with each use of a picture, and prefill it from the library.

**Listing R2**
- [Up to 1,000 items per call](https://developers.cloudflare.com/r2/api/workers/workers-api-reference/). Asking for metadata can return fewer, so loop on `truncated`.
- Listing is a [Class A operation: 1 million a month free, then $4.50 per million](https://developers.cloudflare.com/r2/pricing/). For two editors this is effectively free.
- Each upload makes up to eight files (four widths, two formats), so list an index rather than the raw files.

**Where to keep the description**

| Place | Verdict |
|---|---|
| Metadata on the picture files | Poor. The docs show no metadata-only update, so an edit means rewriting the file |
| **Small object per picture** (`library/<id>`), details in its metadata | Best without a table. One list call returns everything, within the [8,192-byte limit](https://developers.cloudflare.com/r2/platform/limits/). Accented characters in metadata: unconfirmed, so encode them |
| `settings` table | Avoid. Every public page loads all settings (`ThemeLayout.astro:25`) |
| New `media` table | Best for search and "where used", but needs sign-off |

**Other points**
- **Existing pictures:** 90 originals sit in `public/assets/uploads`, outside R2. They need a fixed list in the code to appear in the library.
- **Reuse:** store the same manifest the upload returns, and the existing resized files work with no new resizing.
- **Descriptions today:** the image field has no description, and at least one section hard-codes an empty one (`ZigZag.astro:31`).
- **Deleting:** first search pages, articles, drafts and old versions for the picture. WordPress's library [deletes permanently](https://wordpress.org/documentation/article/media-library-screen/).

**Pictures inside article text need two changes together:**
- **A Lexical picture node.** Lexical's own example is [React-based](https://github.com/facebook/lexical/blob/main/packages/lexical-playground/src/nodes/ImageNode.tsx), but a [plain version is documented](https://lexical.dev/docs/concepts/decorators).
- **`img` on the allowed list in `sanitize.ts`,** limited to `/media/` and `/assets/`. It is not allowed today, so a picture would be dropped when that text is edited (code).

### 5. Menu, copying, addresses, scheduling

**Recommendation:** build copy page, then address change with automatic redirect, then the menu, then scheduling. None needs a table change.

**Menu**
- Store it as JSON in one `settings` row. That row is already loaded on every page, so it adds no database read. Fall back to `data/nav.ts` if it is missing or unreadable.
- Let editors pick a page from a list and store the page, not its address, so links survive an address change. EmDash [does this](https://github.com/emdash-cms/emdash/blob/main/docs/src/content/docs/guides/menus.mdx).
- Allow one level of sub-items, which is what `SiteNav.astro` draws. Keep the class names, because the theme styles them.
- Changes would appear within about a minute, like other settings.

**Copying a page**
- Copy the row to a new draft titled "Copy of …", hidden from search.
- This would beat WordPress: in 7.1 the Duplicate action is [switched off for pages unless the Gutenberg plugin is installed](https://github.com/WordPress/gutenberg/blob/wp/7.1/packages/editor/src/dataviews/store/private-actions.ts). I could not confirm 7.2.

**Changing an address**
- Do it in one batch:
  1. Rename every row for that page.
  2. Delete any redirect starting at the new address.
  3. Point existing redirects at the new address.
  4. Add old → new.
- Google advises [redirecting straight to the final address and keeping redirects at least a year](https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes).
- For articles, also update the "related articles" lists, which store addresses.
- WordPress [does not do this for pages](https://developer.wordpress.org/reference/functions/wp_old_slug_redirect/), only for posts and similar types.
- The 12 fixed pages have their addresses in code, so this covers campaign pages and articles only.

**Scheduling** (built another way on 2026-12-28: a visit to the site makes it look, so no cron and no entry file are needed; the copy waits in `versions`. See "Publish later" in `docs/cms.md`)

| Option | For | Against |
|---|---|---|
| **Cron trigger** (recommended) | Runs the normal publish step, so public reads do not change | Needs a custom Worker entry file |
| Date checked at read time | No cron | Every page, list, feed and sitemap read must apply the rule; one miss leaks a draft |

- The time can live in `state` as `scheduled:<UTC time>`. Show editors Ontario time.
- Run it every 5 minutes. The free plan allows [5 cron triggers per account](https://developers.cloudflare.com/workers/platform/limits/), and changes to a trigger take [up to 15 minutes to spread](https://developers.cloudflare.com/workers/configuration/cron-triggers/).
- The installed adapter (14.4.10) exports the [handler a custom entry needs](https://docs.astro.build/en/guides/integrations-guide/cloudflare/). That page now describes version 15, which replaces the Wrangler config file.
- **Cache delay:** [`cache.delete` clears only one data centre](https://developers.cloudflare.com/workers/runtime-apis/cache/). Others can show the old page for up to 60 seconds, or about two minutes for campaign pages, which have a second 60-second memory (inferred). That is fine for scheduling.
- WordPress is looser: its scheduled posts [wait for the next page visit](https://developer.wordpress.org/plugins/cron/).

### Not confirmed
- Whether the Cloudflare account is on the free or the [$5 paid plan](https://developers.cloudflare.com/workers/platform/pricing/).
- Table cells marked "not checked", and Tina on Workers.
- EmDash's behaviour comes from its docs and source. I did not install it.

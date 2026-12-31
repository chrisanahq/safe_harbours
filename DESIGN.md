---
name: Safe Harbours
description: Public website and editing console for an Ontario treatment foster care agency
colors:
  navy: "#303c51"
  slate: "#484e5e"
  ink: "#252f40"
  gold: "#ffc700"
  coral: "#f7908c"
  deep-coral: "#c0392b"
  white: "#fff"
  cream: "#fffaf1"
  paper: "#fcf8ef"
  cloud: "#e3e7ee"
  line: "#c8ced6"
  field-border: "#c9ced8"
  field-focus: "#f78f8c"
  field-invalid: "#d93025"
  consent-action: "#c8453f"
typography:
  section:
    fontFamily: "Young Serif, Georgia, serif"
    fontSize: "clamp(1.85rem, 3.25vw, 3.875rem)"
    fontWeight: 400
  title:
    fontFamily: "Young Serif, Georgia, serif"
    fontSize: "clamp(2.25rem, 4.55vw, 5.25rem)"
    fontWeight: 400
  subtitle:
    fontFamily: "Young Serif, Georgia, serif"
    fontSize: "clamp(1.17rem, 1.65vw, 1.45rem)"
    fontWeight: 400
  body:
    fontFamily: "Source Sans 3, sans-serif"
    fontSize: "clamp(1.125rem, 1.4vw, 1.375rem)"
    fontWeight: 400
    lineHeight: 1.55
  label:
    fontFamily: "Source Sans 3, sans-serif"
    fontSize: "0.95rem"
    fontWeight: 600
  action:
    fontFamily: "Montserrat, sans-serif"
    fontSize: "0.9rem"
    fontWeight: 600
    lineHeight: 1
rounded:
  control: "8px"
  field: "4px"
  action: "4px"
  card: "0"
  panel: "0"
  pill: "999px"
spacing:
  xs: "0.25rem"
  sm: "0.5rem"
  md: "1rem"
  lg: "1.5rem"
  xl: "2rem"
  section: "3.4rem"
  gutter: "clamp(20px, 6.4vw, 7rem)"
components:
  button-primary:
    backgroundColor: "{colors.gold}"
    textColor: "{colors.slate}"
    typography: "{typography.action}"
    rounded: "{rounded.action}"
    padding: "0.75rem 1.875rem"
  button-secondary:
    backgroundColor: "{colors.coral}"
    textColor: "{colors.ink}"
    typography: "{typography.action}"
    rounded: "{rounded.action}"
    padding: "0.75rem 1.875rem"
  text-field:
    backgroundColor: "{colors.white}"
    textColor: "{colors.navy}"
    rounded: "{rounded.field}"
    padding: "12px 14px"
  resource-card:
    textColor: "{colors.ink}"
    rounded: "{rounded.card}"
  question:
    textColor: "{colors.navy}"
---
# Safe Harbours design system

## Overview

**The Safe Harbours lighthouse**

Visitors often arrive with a personal question about fostering. Give them a calm place to read, a clear next step and room to change their minds. Keep the lighthouse visible and use photographs that respect the dignity of children and families.

The public site follows a day in the life of a foster family. Pair large serif headings with family photography, a warm paper background and short invitations to talk. The editing console retains its own slate palette and compact controls. Its lists and status colours help editors distinguish a draft from a published page.

- Dark text on light reading surfaces
- Gold for the main action and coral for an alternative
- Generous space between questions and short, labelled fields

## Colors

Use the role variables in [tokens.css](web/src/styles/tokens.css). Pair `--sh-action` with `--sh-on-action` and `--sh-secondary` with `--sh-on-secondary`. The two pairs exchange places on hover and focus. Keep gold and light coral out of small text on white.

Pair `--sh-text` with warm `--sh-paper` for introductions and enquiry pages. Use `--sh-text` on `--sh-surface`, and `--sh-on-dark` on `--sh-surface-dark`. Cloud softens supporting text on dark surfaces. Use `--sh-error` for a written explanation on white. The field border, field focus, invalid border and consent action each have their own colour. The console keeps its status colours in [AdminLayout](web/src/layouts/AdminLayout.astro).

## Typography

Use Young Serif at weight 400 for display headings and quotations. Use Montserrat for navigation, actions and time labels. Source Sans 3 carries paragraphs and field labels. Public fonts are self-hosted with their SIL licences in [fostering](web/public/assets/fostering). Keep paragraphs within `--sh-measure` where possible. Allow smaller headings and natural wrapping on a phone. Choose heading levels by document structure.

## Layout

The inherited Foundation grid changes at 40em and 64em and has an 80rem maximum. Newer sections use `--sh-content-width` and `--sh-gutter`. Follow the surrounding page grid. Use small gaps between related controls, larger ones between groups and `--sh-space-section` between sections. Stack columns before the text or controls become cramped.

## Elevation & Depth

Use whitespace and a dividing line for lists. Resource summaries use a full-width photo and a fine rule. Underline the title on hover and show the focus outline on the whole link. Editor panels use `--sh-shadow-subtle`. Keep the field focus ring visible.

## Shapes

Place a photograph flush against its section boundaries. Anchor cutout portraits to the bottom edge. Keep logos and guide covers uncropped. Use the field radius for inputs, the action radius for links styled as buttons and the smaller control radius for compact editor controls. Reserve fully rounded pills for short labels.

## Components

Open `/design-system` in development to try the actual components. [The CSS guide](web/README.md#8-css) explains how to maintain them.

- **ActionLink** takes a destination and an optional secondary variant. Keep its accessible name specific. Use a native button for an action on the current page.
- **TextField** pairs a visible label with a text, telephone or email input in a `.sh-form`. Supply a unique ID, the submitted name and a length limit. Required fields include a linked error message. Keep the message beside the field when validation fails.
- **SiteHeader** groups published menu links under Fostering, Our agency and Resources. Keep the final menu link prominent. **SiteNav** draws the footer links.
- **FosteringDay** leads the home introduction. Keep the clock controls visible on shallow screens and provide manual navigation with reduced motion. The light and cat tail play once per pass. School pickup choices stay in the browser.
- **Testimonials** shows one quote and its attribution at a time. Leave all quotes readable without scripts and in editing previews.
- **PostCard** links the whole image, title, excerpt and date to one resource. Keep the title meaningful on its own.
- **Faqs** groups short questions. Both layouts use native disclosure controls, so the question remains readable while the answer is closed.

## Do's and Don'ts

### Do

- **Do** give each section one clear next step.
- **Do** test keyboard focus, long labels and enlarged text on a narrow screen.
- **Do** reuse a role token when a colour already has the same purpose.

### Don't

- **Don't** communicate errors or publishing status through colour alone.
- **Don't** put white text on a gold or light coral action.
- **Don't** remove a theme class because it appears unused in a local fixture.

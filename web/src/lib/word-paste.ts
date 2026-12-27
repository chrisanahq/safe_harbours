// Lists pasted from desktop Word. Word puts a list on the clipboard as ordinary
// paragraphs, each starting with a typed bullet or number and marked
// `mso-list:l0 level1 lfo1` in its style, so without this they arrive as
// paragraphs beginning "·". Works on a parsed document, before the text box
// reads it. Sub-items become a list inside their item, and a numbered list that
// goes on after other text keeps its number.

const LIST_STYLE = /mso-list\s*:\s*l\d+\s+level(\d+)/i;
const MARKER_STYLE = /mso-list\s*:\s*ignore/i;
// "1." "2)" "(a)" "iv." "2.1": a numbered list, whose number is the last one in it.
// Anything else (·, o, §, –) is a bullet.
const NUMBERED = /^\(?(?:(?:\d+\.)*(\d+)[.)]?|(?:[a-z]|[ivxlc]+)[.)])$/i;

const styleOf = (el: Element) => el.getAttribute('style') ?? '';

/** Takes Word's typed bullet or number out of a paragraph, and returns it. */
function takeMarker(el: Element): string {
  const marker = [...el.querySelectorAll('span')].find((s) => MARKER_STYLE.test(styleOf(s)));
  if (!marker) return '';
  // With the spans around it, which hold nothing else.
  let gone: Element = marker;
  while (gone.parentElement?.localName === 'span' && gone.parentElement.textContent === marker.textContent) gone = gone.parentElement;
  gone.remove();
  return marker.textContent.trim();
}

/** True when pasted HTML holds a Word list. */
export function hasWordList(html: string): boolean {
  return LIST_STYLE.test(html);
}

/** Turns each run of Word's list paragraphs into a real list, in place. */
export function convertWordLists(doc: Document): void {
  // A numbered heading stays a heading, with its number as words.
  for (const h of doc.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (!LIST_STYLE.test(styleOf(h))) continue;
    const marker = takeMarker(h);
    if (marker) h.insertBefore(doc.createTextNode(`${marker} `), h.firstChild);
  }

  // The lists still open, outermost first, each with the level Word gave it.
  let open: { level: number; list: HTMLElement }[] = [];
  for (const p of doc.querySelectorAll<HTMLElement>('p')) {
    const style = LIST_STYLE.exec(styleOf(p));
    if (!style) continue;
    const level = Number(style[1]);
    const marker = takeMarker(p);
    const numbered = NUMBERED.exec(marker);
    const tag = numbered ? 'ol' : 'ul';
    const start = Number(numbered?.[1] ?? 1);
    const item = doc.createElement('li');
    while (p.firstChild) item.appendChild(p.firstChild);

    // Anything between this paragraph and the list before it ends that list.
    if (open.length > 0 && p.previousElementSibling !== open[0].list) open = [];
    while (open.length > 0 && open[open.length - 1].level > level) open.pop();
    const last = open.at(-1);
    if (last?.level === level && last.list.localName === tag) {
      last.list.appendChild(item);
      p.remove();
      continue;
    }
    if (last?.level === level) open.pop(); // another kind of list at the same level
    const list = doc.createElement(tag);
    if (start > 1) list.setAttribute('start', String(start));
    list.appendChild(item);
    const parent = open.at(-1)?.list.lastElementChild;
    if (parent) {
      parent.appendChild(list);
      p.remove();
    } else {
      p.replaceWith(list);
    }
    open.push({ level, list });
  }
}

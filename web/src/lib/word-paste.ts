// Lists pasted from desktop Word. Word puts a list on the clipboard as ordinary
// paragraphs, each starting with a typed bullet or number and marked
// `mso-list:l0 level1 lfo1` in its style, so without this they arrive as
// paragraphs beginning "·". Works on a parsed document, before the text box
// reads it. Every level becomes one flat list: the text box has no button for a
// list inside a list.

const LIST_STYLE = /mso-list\s*:\s*(?!ignore)/i;
const MARKER_STYLE = /mso-list\s*:\s*ignore/i;
// "1." "2)" "a." "iv)": a numbered list. Anything else (·, o, §, –) is a bullet.
const NUMBERED = /^\s*(?:\d+|[a-z]|[ivxlc]+)\s*[.)]/i;

const styleOf = (el: Element) => el.getAttribute('style') ?? '';

/** True when pasted HTML holds a Word list. */
export function hasWordList(html: string): boolean {
  return LIST_STYLE.test(html);
}

/** Turns each run of Word's list paragraphs into a real list, in place. */
export function convertWordLists(doc: Document): void {
  let list = null as HTMLElement | null;
  for (const p of doc.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, h5, h6')) {
    if (!LIST_STYLE.test(styleOf(p))) continue;
    const marker = [...p.querySelectorAll('span')].find((s) => MARKER_STYLE.test(styleOf(s)));
    const tag = NUMBERED.test(marker?.textContent ?? '') ? 'ol' : 'ul';
    marker?.remove();
    const item = doc.createElement('li');
    while (p.firstChild) item.appendChild(p.firstChild);
    // The same list goes on only if nothing but this list came before it.
    if (list?.localName === tag && p.previousElementSibling === list) {
      list.appendChild(item);
      p.remove();
    } else {
      list = doc.createElement(tag);
      list.appendChild(item);
      p.replaceWith(list);
    }
  }
}

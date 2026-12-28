// A picture between two paragraphs in the article text box (lib/rich-text-client.ts).
// Its HTML is <figure><img src alt width height></figure>: only the address of the
// picture; the article page adds its other sizes (lib/article-contents.ts).
// Also what keeps a list's numbers right when anything is pasted into it ($keepCounting).
import { PICTURE_ADDRESS } from './sanitize';
import { $createListNode, $isListItemNode, $isListNode, type ListItemNode, type ListNode } from '@lexical/list';
import { $isAtEndOfNode, $isAtStartOfNode } from '@lexical/utils';
import {
  $applyNodeReplacement, $createParagraphNode, $findMatchingParent, $getEditor, $getPreviousSelection, $getRoot, $getSelection, $isElementNode, $isRangeSelection, $isRootOrShadowRoot, DecoratorNode,
  type BaseSelection, type DOMConversionMap, type DOMExportOutput, type LexicalNode, type NodeKey, type SerializedLexicalNode, type Spread,
} from 'lexical';

export interface ArticlePicture { src: string; alt: string; w?: number; h?: number }
type SerializedPicture = Spread<{ picture: ArticlePicture }, SerializedLexicalNode>;

/** The picture an <img> shows, or null when it is not one of this site's (pasted from another). */
function pictureIn(img: Element | null): ArticlePicture | null {
  const typed = img?.getAttribute('src') ?? '';
  // One copied from a page of this site comes with its full address.
  const src = typed.startsWith(`${location.origin}/`) ? typed.slice(location.origin.length) : typed;
  if (!img || !PICTURE_ADDRESS.test(src)) return null;
  return { src, alt: img.getAttribute('alt') ?? '', w: Number(img.getAttribute('width')) || undefined, h: Number(img.getAttribute('height')) || undefined };
}

function imgOf({ src, alt, w, h }: ArticlePicture): HTMLImageElement {
  const img = document.createElement('img');
  img.setAttribute('src', src);
  img.setAttribute('alt', alt);
  if (w) img.setAttribute('width', String(w));
  if (h) img.setAttribute('height', String(h));
  return img;
}
const figureOf = (picture: ArticlePicture) => { const f = document.createElement('figure'); f.appendChild(imgOf(picture)); return f; };

export class PictureNode extends DecoratorNode<null> {
  __picture: ArticlePicture;

  static getType(): string { return 'picture'; }
  static clone(node: PictureNode): PictureNode { return new PictureNode(node.__picture, node.__key); }
  constructor(picture: ArticlePicture = { src: '', alt: '' }, key?: NodeKey) {
    super(key);
    this.__picture = picture;
  }

  static importDOM(): DOMConversionMap {
    const conversion = (picture: ArticlePicture | null) => picture && { conversion: () => ({ node: $createPictureNode(picture), after: () => [] }), priority: 1 as const };
    return {
      // The whole figure is the picture: made from the <img> inside it alone, the picture
      // would be put in a paragraph, and gain blank lines each time the text is opened.
      figure: (el) => (el.textContent.trim() === '' && el.querySelectorAll('img').length === 1 ? conversion(pictureIn(el.querySelector('img'))) : null),
      img: (el) => conversion(pictureIn(el)),
    };
  }
  static importJSON(json: SerializedPicture): PictureNode { return $createPictureNode(json.picture); }
  exportJSON(): SerializedPicture { return { ...super.exportJSON(), picture: this.getPicture() }; }
  exportDOM(): DOMExportOutput { return { element: figureOf(this.getPicture()) }; }

  getPicture(): ArticlePicture { return this.getLatest().__picture; }
  setPicture(picture: ArticlePicture): void { this.getWritable().__picture = picture; }

  createDOM(): HTMLElement { const f = figureOf(this.__picture); f.className = 'rt-picture'; return f; }
  updateDOM(before: PictureNode): boolean { return before.__picture !== this.__picture; }
  isInline(): boolean { return false; }
  decorate(): null { return null; }
}

export const $createPictureNode = (picture: ArticlePicture): PictureNode => $applyNodeReplacement(new PictureNode(picture));
export const $isPictureNode = (node: unknown): node is PictureNode => node instanceof PictureNode;

/** The pictures in a node, itself included. */
const $picturesIn = (n: LexicalNode): PictureNode[] => ($isPictureNode(n) ? [n] : $isElementNode(n) ? n.getChildren().flatMap($picturesIn) : []);

/** A list inside a list sits in an item of its own, after the one it belongs to. */
const $holdsList = (n: LexicalNode | null): n is ListItemNode => $isListItemNode(n) && $isListNode(n.getFirstChild());

/** How many of a list's items have a number of their own. */
const $steps = (items: LexicalNode[]): number => items.filter((n) => !$holdsList(n)).length;

/** The whole paragraph, heading, quote or table a node is in; in a list, the step. */
function $blockAround(at: LexicalNode): LexicalNode | null {
  const block = $findMatchingParent(at, (n) => $isRootOrShadowRoot(n.getParent()));
  const step = $isListNode(block) ? $findMatchingParent(at, (n) => block.is(n.getParent())) : null;
  return step ?? block;
}

// Between two steps: the list goes on in a second one below the picture, with the next number.
function $putInList(node: PictureNode, list: ListNode, item: LexicalNode, above: boolean): void {
  let last = item;
  for (let next = item.getNextSibling(); !above && $holdsList(next); next = next.getNextSibling()) last = next; // the steps under it stay with it
  const rest = above ? [item, ...item.getNextSiblings()] : last.getNextSiblings();
  const first = list.getChildren().slice(0, list.getChildrenSize() - rest.length);
  if (!first.length) { list.insertBefore(node); return; }
  list.insertAfter(node);
  if (!rest.length) return;
  const type = list.getListType();
  const second = $createListNode(type, type === 'number' ? list.getStart() + $steps(first) : 1);
  node.insertAfter(second);
  second.append(...rest);
}

/**
 * Whether what is pasted holds anything: words, a line, a picture of ours. A picture from
 * another site leaves only the empty link or paragraph it was in, and must not replace
 * what is selected.
 */
export const $holdsAnything = (pasted: LexicalNode[]): boolean => pasted.some((n) => n.getTextContent() !== '' || $picturesIn(n).length > 0);

/**
 * Call this right before a paste. Blocks pasted into a list cut it in two, and Lexical starts
 * the second part at the number of a step it has only just made, which is not counted yet:
 * the numbers repeat. So once the blocks are in, the second part goes on from the first, and
 * the steps under the last step of the first stay with it.
 */
export function $keepCounting(pasted: LexicalNode[]): void {
  const sel = $getSelection();
  if (!$isRangeSelection(sel)) return;
  if (!sel.isCollapsed()) sel.removeText(); // what is selected is replaced, as by any paste
  const step = $findMatchingParent(sel.anchor.getNode(), $isListItemNode);
  const list = step?.getParent();
  const around = list?.getParent();
  if (!step || !$isListNode(list) || !around) return;
  const below = list.getNextSibling();
  const atEnd = $isAtEndOfNode(sel.anchor, step);
  // Inside an update, this one runs right after it, as part of the same undo step.
  $getEditor().update(() => {
    const rest = below ? below.getPreviousSibling() : around.getLastChild();
    if (!$isListNode(rest) || rest.is(list) || pasted.some((n) => n.is(rest))) return; // the list was not cut
    // Not when the end of the step's words went on into a pasted list: they are under those.
    if (step.isAttached() && (atEnd || !$isListNode(rest.getPreviousSibling()))) {
      for (let under = rest.getFirstChild(); $holdsList(under); under = rest.getFirstChild()) list.append(under);
      if (rest.isEmpty()) { rest.remove(); return; }
    }
    if (list.getListType() !== 'number') return;
    // Lists that touch are about to become one, which starts where the first does.
    const goesOn = (n: LexicalNode | null): n is ListNode => $isListNode(n) && n.getListType() === 'number';
    let next = list.getStart() + $steps(list.getChildren());
    for (let n = list.getNextSibling(); goesOn(n); n = n.getNextSibling()) next += $steps(n.getChildren());
    let second = rest;
    for (let n = rest.getPreviousSibling(); goesOn(n); n = n.getPreviousSibling()) second = n;
    if (!second.is(list)) second.setStart(next);
  });
}

/**
 * Puts a picture below the block `at` is in, or above it, or in place of an empty one, as
 * WordPress does. A text is never cut in two, so no empty half of one is left behind.
 */
function $put(node: PictureNode, at: LexicalNode | null, above = false): void {
  const block = at && $blockAround(at);
  if (!block) { $getRoot().append(node); return; }
  const empty = $isElementNode(block) && block.isEmpty() && !$holdsList(block.getNextSibling());
  const list = block.getParent();
  if (!$isListNode(list)) {
    if (empty) block.replace(node);
    else if (above) block.insertBefore(node);
    else block.insertAfter(node);
  } else {
    $putInList(node, list, block, empty || (above && !$holdsList(block)));
    if (empty) block.remove(); // and the list, when that was its only step
  }
}

/** Puts a picture where the cursor is, and the cursor below it. */
export function $insertPicture(picture: ArticlePicture): void {
  const node = $createPictureNode(picture);
  const sel = $getSelection() ?? $getPreviousSelection();
  if ($isRangeSelection(sel)) {
    const point = sel.isBackward() ? sel.anchor : sel.focus;
    const at = point.getNode();
    // Beside a picture or a line, the cursor is between two blocks.
    if ($isRootOrShadowRoot(at)) $put(node, at.getChildAtIndex(Math.max(point.offset - 1, 0)), point.offset === 0);
    else {
      const block = $blockAround(at);
      $put(node, at, sel.isCollapsed() && $isElementNode(block) && $isAtStartOfNode(point, block));
    }
  } else $put(node, sel?.getNodes().at(-1) ?? $getRoot().getLastChild());
  if (!node.getNextSibling()) node.insertAfter($createParagraphNode()); // somewhere to go on typing
  node.getNextSibling()?.selectStart();
}

/** Pasted pictures go where the Picture button would put them. False when there is anything else among them. */
export function $pastePictures({ nodes, selection }: { nodes: LexicalNode[]; selection: BaseSelection }): boolean {
  const pictures = nodes.flatMap($picturesIn);
  // A picture has no text, and a line break or a rule counts as some.
  if (!$isRangeSelection(selection) || !pictures.length || nodes.some((n) => n.getTextContent() !== '')) return false;
  if (!selection.isCollapsed()) selection.removeText(); // what is selected is replaced, as by any paste
  for (const n of pictures) $insertPicture(n.getPicture());
  return true;
}

/** A picture pasted inside a paragraph, a link or a step: moved below it. Stored inside one, it would gain blank lines. */
export function $liftPictures(node: PictureNode): void {
  if ($isRootOrShadowRoot(node.getParent())) return;
  const block = $blockAround(node);
  if (!block) return;
  // The last one first, each right below the block, so they keep their order.
  for (const inside of $picturesIn(block).reverse()) {
    const around = inside.getParents();
    inside.remove();
    // A link or a bullet that held only the picture goes with it.
    for (const n of around) {
      if (n.is(block) || !n.isEmpty()) break;
      n.remove();
    }
    $put($createPictureNode(inside.getPicture()), block);
  }
}

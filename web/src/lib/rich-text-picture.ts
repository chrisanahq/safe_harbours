// A picture between two paragraphs in the article text box (lib/rich-text-client.ts).
// Its HTML is <figure><img src alt width height></figure>: only the address of the
// picture; the article page adds its other sizes (lib/article-contents.ts).
import { PICTURE_ADDRESS } from './sanitize';
import { $applyNodeReplacement, DecoratorNode, type DOMConversionMap, type DOMExportOutput, type NodeKey, type SerializedLexicalNode, type Spread } from 'lexical';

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

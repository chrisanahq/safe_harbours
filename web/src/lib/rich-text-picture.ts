// A picture between two paragraphs in the article text box (lib/rich-text-client.ts).
// Its HTML is <figure><img src alt width height></figure>: only the address of the
// picture; the article page adds its other sizes (lib/article-contents.ts).
import { $applyNodeReplacement, DecoratorNode, type DOMConversionMap, type DOMExportOutput, type NodeKey, type SerializedLexicalNode, type Spread } from 'lexical';

export interface ArticlePicture { src: string; alt: string; w?: number; h?: number }
type SerializedPicture = Spread<{ picture: ArticlePicture }, SerializedLexicalNode>;

// The addresses lib/sanitize.ts keeps. Any other picture (pasted from a website) is left out.
const OURS = /^\/(?:media|assets)\/uploads\/[\w\-./]+\.(?:jpe?g|png)$/i;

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
    return {
      // The figure itself is made again on the way out; what is in it stays.
      figure: () => ({ conversion: () => ({ node: null }), priority: 0 }),
      img: (el) => OURS.test(el.getAttribute('src') ?? '')
        ? { conversion: () => ({ node: $createPictureNode({ src: el.getAttribute('src') ?? '', alt: el.getAttribute('alt') ?? '', w: Number(el.getAttribute('width')) || undefined, h: Number(el.getAttribute('height')) || undefined }) }), priority: 0 }
        : null,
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

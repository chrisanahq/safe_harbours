// Lexical-powered rich-text widgets (MIT, no execCommand). Each `.rt` widget gets
// a Lexical editor on its `.rt-editor` surface, seeded from the adjacent hidden
// `.rt-value` input. On user edits, the serialized HTML is written back to that
// hidden input and a bubbling `input` event is dispatched — so the page's
// orchestration script (autosave/preview) treats it like any other field.
// Bridges via the hidden input so the two scripts stay decoupled.
import {
  createEditor, $getRoot, $getSelection, $isNodeSelection, $isRangeSelection, $insertNodes, $createNodeSelection, $createParagraphNode, $getNearestNodeFromDOMNode,
  $setSelection, CLICK_COMMAND, FORMAT_TEXT_COMMAND, COMMAND_PRIORITY_EDITOR, COMMAND_PRIORITY_LOW, HISTORY_PUSH_TAG, PASTE_COMMAND, REDO_COMMAND, SELECTION_INSERT_CLIPBOARD_NODES_COMMAND, UNDO_COMMAND,
} from 'lexical';
import { registerRichText, HeadingNode, QuoteNode, $createHeadingNode } from '@lexical/rich-text';
import { ListNode, ListItemNode, registerList, INSERT_UNORDERED_LIST_COMMAND, INSERT_ORDERED_LIST_COMMAND } from '@lexical/list';
import { $setBlocksType } from '@lexical/selection';
import { LinkNode, $isLinkNode, $toggleLink } from '@lexical/link';
import { createEmptyHistoryState, registerHistory } from '@lexical/history';
import { HorizontalRuleNode, $createHorizontalRuleNode } from '@lexical/extension';
import { $generateHtmlFromNodes, $generateNodesFromDOM } from '@lexical/html';
import { $findMatchingParent, $insertNodeToNearestRoot, mergeRegister } from '@lexical/utils';
import { TableNode, TableRowNode, TableCellNode, registerTablePlugin, registerTableSelectionObserver } from '@lexical/table';
import { completeUrl, sanitizeUrl } from './sanitize';
import { convertWordLists, hasWordList } from './word-paste';
import { $holdsAnything, $insertPicture, $isPictureNode, $keepCounting, $liftPictures, $pastePictures, PictureNode } from './rich-text-picture';

function attach(rt: Element) {
  const el = rt as HTMLElement;
  if (el.dataset.rtReady) return;
  el.dataset.rtReady = '1';

  const surface = el.querySelector<HTMLElement>('.rt-editor');
  const value = el.querySelector<HTMLInputElement>('.rt-value');
  const toolbar = el.querySelector<HTMLElement>('.rt-toolbar');
  if (!surface || !value) return;
  const tables = el.dataset.rtTables !== undefined;
  const pictures = el.dataset.rtPictures !== undefined; // the article body only, like tables

  const editor = createEditor({
    namespace: 'sh-rich',
    // Without a class for it, a selection dragged across table cells is invisible,
    // and so are underline and bold with italic. A list inside a list sits in an item
    // of its own here, which would show a number or bullet of its own.
    theme: { tableCellSelected: 'rt-cell-selected', list: { nested: { listitem: 'rt-nested' } }, text: { bold: 'rt-bold', italic: 'rt-italic', underline: 'rt-underline' } },
    // Table nodes are registered only where the widget asks for them
    // (data-rt-tables: the article body), so an article that already holds a
    // table survives being opened and edited; without them the editor flattens
    // it to plain paragraphs. There is no toolbar button to insert one. Other
    // fields stay table-free, so a paste from a spreadsheet becomes paragraphs.
    nodes: [LinkNode, HeadingNode, QuoteNode, ListNode, ListItemNode, HorizontalRuleNode, ...(tables ? [TableNode, TableRowNode, TableCellNode] : []), ...(pictures ? [PictureNode] : [])],
    onError: (e) => { console.error('[rich-text]', e); },
  });
  editor.setRootElement(surface);
  editor.setEditable(true);
  surface.setAttribute('contenteditable', 'true');
  // Accessible name for the editing surface (a <label> can't target a contenteditable).
  surface.setAttribute('role', 'textbox');
  surface.setAttribute('aria-multiline', 'true');
  surface.setAttribute('aria-label', el.dataset.rtLabel ?? 'Formatted text');
  mergeRegister(
    registerRichText(editor),
    registerList(editor),
    // The page's title is its only main heading, and the site keeps headings 2 to
    // 4: one pasted at another level becomes the nearest of those here, where it
    // can be seen, instead of turning into plain text when it is saved.
    editor.registerNodeTransform(HeadingNode, (node) => {
      const tag = node.getTag();
      if (tag === 'h1') node.setTag('h2');
      else if (tag === 'h5' || tag === 'h6') node.setTag('h4');
    }),
    // A list from desktop Word (lib/word-paste.ts); every other paste is Lexical's.
    editor.registerCommand(
      PASTE_COMMAND,
      (event) => {
        const html = 'clipboardData' in event ? (event.clipboardData?.getData('text/html') ?? '') : '';
        if (!hasWordList(html)) return false;
        const dom = new DOMParser().parseFromString(html, 'text/html');
        convertWordLists(dom);
        event.preventDefault();
        const nodes = $generateNodesFromDOM(editor, dom);
        if (!$holdsAnything(nodes)) return true;
        $keepCounting(nodes);
        $insertNodes(nodes);
        return true;
      },
      COMMAND_PRIORITY_LOW,
    ),
  );
  if (tables) mergeRegister(registerTablePlugin(editor), registerTableSelectionObserver(editor, true));
  // After the tables, which refuse some pastes: then nothing may change.
  editor.registerCommand(SELECTION_INSERT_CLIPBOARD_NODES_COMMAND, ({ nodes }) => {
    if (!$holdsAnything(nodes)) return true;
    $keepCounting(nodes);
    return false;
  }, COMMAND_PRIORITY_EDITOR);

  // A picture in the text: a click selects it (Backspace then removes it), and the
  // Picture button changes the one selected, or puts a new one where the cursor is.
  const selectedPicture = () => {
    const sel = $getSelection();
    return $isNodeSelection(sel) ? sel.getNodes().find($isPictureNode) : undefined;
  };
  const editPicture = async () => {
    const now = editor.read(() => selectedPicture()?.getPicture());
    const chosen = await window.shPictures.choose({ current: now?.src, alt: now?.alt });
    if (!chosen) return;
    const picture = { src: chosen.src, alt: chosen.alt, w: Number(chosen.img.w) || undefined, h: Number(chosen.img.h) || undefined };
    editor.update(() => {
      const selected = selectedPicture();
      if (selected) selected.setPicture(picture);
      else $insertPicture(picture);
    }, { tag: HISTORY_PUSH_TAG });
    editor.focus();
  };
  if (pictures) {
    mergeRegister(
      editor.registerNodeTransform(PictureNode, $liftPictures),
      editor.registerCommand(SELECTION_INSERT_CLIPBOARD_NODES_COMMAND, $pastePictures, COMMAND_PRIORITY_LOW),
      editor.registerCommand(CLICK_COMMAND, (event) => {
        const figure = event.target instanceof Element ? event.target.closest('.rt-picture') : null;
        const node = figure && $getNearestNodeFromDOMNode(figure);
        if (!$isPictureNode(node)) return false;
        const sel = $createNodeSelection();
        sel.add(node.getKey());
        $setSelection(sel);
        return true;
      }, COMMAND_PRIORITY_LOW),
      editor.registerUpdateListener(() => {
        const key = editor.read(() => selectedPicture()?.getKey());
        surface.querySelectorAll('.rt-picture').forEach((f) => { f.classList.toggle('is-selected', key !== undefined && editor.getElementByKey(key) === f); });
      }),
    );
  }

  // Reflect the current selection's bold/italic state on the toolbar toggles.
  const boldBtn = toolbar?.querySelector<HTMLElement>('[data-rt="bold"]');
  const italicBtn = toolbar?.querySelector<HTMLElement>('[data-rt="italic"]');
  if (boldBtn || italicBtn) {
    editor.registerUpdateListener(() => {
      editor.read(() => {
        const sel = $getSelection();
        const range = $isRangeSelection(sel);
        boldBtn?.setAttribute('aria-pressed', String(range && sel.hasFormat('bold')));
        italicBtn?.setAttribute('aria-pressed', String(range && sel.hasFormat('italic')));
      });
    });
  }

  // Undo and redo. Started once the stored text is in the box, with that as the
  // first step, so undoing can go back to it and never past it to an empty box.
  const button = (cmd: string) => toolbar?.querySelector<HTMLButtonElement>(`[data-rt="${cmd}"]`);
  const startHistory = () => {
    const history = createEmptyHistoryState();
    history.current = { editor, editorState: editor.getEditorState() };
    const [undo, redo] = [button('undo'), button('redo')];
    registerHistory(editor, history, 300, undefined, ({ undoStack, redoStack }) => {
      if (undo) undo.disabled = undoStack.length === 0;
      if (redo) redo.disabled = redoStack.length === 0;
    });
  };

  // Mirror edits to the hidden input + fire `input` so the page autosaves/previews.
  // Only a change to the content counts. Clicking into a field or moving the
  // cursor also commits an editor update, and the editor's own serialisation of
  // untouched text is rarely byte-identical to what is stored; treating that as
  // an edit would re-save (and so re-clean) text nobody changed. And if an edit
  // is undone back to the loaded content, the stored text itself is put back.
  const startTracking = () => {
    const stored = value.value;
    const loaded = editor.read(() => $generateHtmlFromNodes(editor, null));
    editor.registerUpdateListener(({ dirtyElements, dirtyLeaves }) => {
      if (dirtyElements.size === 0 && dirtyLeaves.size === 0) return;
      const html = editor.read(() => $generateHtmlFromNodes(editor, null));
      // A field that started empty and is emptied again holds an empty paragraph,
      // which is not the stored "": some sections show different content when an
      // optional field has anything in it.
      // (The paragraph may carry a direction or alignment left by pasted text.)
      const emptiedAgain = stored === '' && /^<p(?:\s[^>]*)?><br><\/p>$/.test(html);
      const next = html === loaded || emptiedAgain ? stored : html;
      if (value.value === next) return;
      value.value = next;
      value.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };

  // Seed from the stored HTML, THEN start tracking — so the initial seed can
  // never create a spurious draft just by opening the page.
  const $fill = (html: string) => {
    const root = $getRoot();
    root.clear();
    if (!html) return;
    const dom = new DOMParser().parseFromString(html, 'text/html');
    const nodes = $generateNodesFromDOM(editor, dom);
    root.select();
    $insertNodes(nodes);
    // Leave no cursor behind: it would take the focus and scroll the form down to
    // whichever box was filled last, every time a page is opened.
    $setSelection(null);
  };
  const initial = (value.value || '').trim();
  editor.update(() => { $fill(initial); }, { onUpdate: () => { startTracking(); startHistory(); } });
  // New contents from outside (an accepted edit, lib/suggest-texts.ts): written to the form
  // at once, and one step to undo.
  el.addEventListener('rt-set', (e) => {
    const html = (e as CustomEvent<string>).detail;
    editor.update(() => { $fill(html); }, { discrete: true, tag: HISTORY_PUSH_TAG });
  });

  // Links: the box shows where the link goes now, takes an address the way people
  // type one (completeUrl), and says so when it can't be used.
  const editLink = () => {
    const { selected, current } = editor.read(() => {
      const sel = $getSelection();
      if (!$isRangeSelection(sel)) return { selected: false, current: '' };
      // The first link anywhere in the selection, not only at its ends.
      const link = sel.getNodes().map((n) => $findMatchingParent(n, $isLinkNode)).find((l) => l !== null);
      return { selected: !sel.isCollapsed(), current: link?.getURL() ?? '' };
    });
    if (!selected && !current) {
      alert('First select the words you want to turn into a link, then click Link.');
      return;
    }
    const typed = prompt(
      current ? 'Where should this link go? Clear the box to remove the link.' : 'Where should this link go? For example /contact-us or https://example.org',
      current,
    );
    if (typed === null || (typed.trim() === '' && !current)) return;
    const url = completeUrl(typed);
    if (url && !sanitizeUrl(url)) {
      alert('That isn’t an address this site can link to, so nothing was changed. Use a page here, such as /contact-us, or a full address, such as https://example.org.');
      return;
    }
    // Its own undo step: changing part of a link changes no words, which the history
    // would otherwise fold into the step before, losing the old address.
    editor.update(() => {
      if ($isRangeSelection($getSelection())) $toggleLink(url || null);
    }, { tag: HISTORY_PUSH_TAG });
  };

  // Toolbar: Lexical commands instead of execCommand. preventDefault on mousedown
  // keeps the selection in the editor; acting on click makes Enter and Space work.
  toolbar?.addEventListener('mousedown', (e) => { if ((e.target as HTMLElement).closest('[data-rt]')) e.preventDefault(); });
  toolbar?.addEventListener('click', (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-rt]');
    if (!btn) return;
    const cmd = btn.dataset.rt;
    if (cmd === 'bold' || cmd === 'italic') {
      editor.dispatchCommand(FORMAT_TEXT_COMMAND, cmd);
    } else if (cmd === 'h2' || cmd === 'h3') {
      editor.update(() => {
        const sel = $getSelection();
        if ($isRangeSelection(sel)) $setBlocksType(sel, () => $createHeadingNode(cmd));
      });
    } else if (cmd === 'p') {
      editor.update(() => {
        const sel = $getSelection();
        if ($isRangeSelection(sel)) $setBlocksType(sel, () => $createParagraphNode());
      });
    } else if (cmd === 'ul') {
      editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined);
    } else if (cmd === 'ol') {
      editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined);
    } else if (cmd === 'hr') {
      editor.update(() => { $insertNodeToNearestRoot($createHorizontalRuleNode()); });
    } else if (cmd === 'picture') {
      void editPicture();
      return; // the window takes the focus, and gives it back
    } else if (cmd === 'undo') {
      editor.dispatchCommand(UNDO_COMMAND, undefined);
    } else if (cmd === 'redo') {
      editor.dispatchCommand(REDO_COMMAND, undefined);
    } else if (cmd === 'link') {
      editLink();
    }
    editor.focus();
  });
}

declare global {
  interface Window {
    /** public/assets/pictures.js */
    shPictures: { choose: (o: { current?: string; alt?: string; describe?: boolean }) => Promise<{ src: string; alt: string; img: { w?: string | number; h?: string | number } } | null>; show?: (input: HTMLInputElement, untouched?: boolean) => void };
  }
}

export function initRichText() {
  document.querySelectorAll('.rt').forEach(attach);
  // Wire widgets added later (e.g. a new zig-zag step).
  const root = document.querySelector('.pane--edit') ?? document.body;
  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const node of m.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches('.rt')) attach(node);
        node.querySelectorAll('.rt').forEach(attach);
      }
    }
  }).observe(root, { childList: true, subtree: true });
}

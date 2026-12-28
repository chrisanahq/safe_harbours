/* Typing on the page itself, in the preview of the page and article editors.

     window.shEditOnPage(doc, fields, { onPlace, onOpen, onElsewhere });

   doc          the preview, freshly loaded
   fields       Map: an element on the page → its box in the form. Plain text is typed
                right there and goes through its box, so saving and cleaning are the
                box's own. Formatted text has its toolbar in the form: a click opens
                its box, with the cursor at the word that was clicked. A click on a
                picture opens the picture library (pictures.js).
   onPlace      (box) someone started typing in that box's text on the page
   onOpen       (box) a click on its text is about to open that box
   onElsewhere  (element) a click on anything that is not one of the fields */
(function () {
  const CSS = `
    [data-sh-types] { cursor: text !important; user-select: text !important; -webkit-user-select: text !important; }
    [data-sh-opens], [data-sh-picture] { cursor: pointer; }
    picture[data-sh-picture]:hover img, [data-sh-picture]:not(picture):hover:not(:has([data-sh-types]:hover, [data-sh-opens]:hover, form:hover)) { outline: 2px dashed #2f6fed !important; outline-offset: -4px; }
    /* The larger touch area over a button (a11y-overrides.css) would take the click from its letters. */
    [data-sh-types]::before, [data-sh-types]::after, [data-sh-opens] a::before, [data-sh-opens] a::after { pointer-events: none !important; }
    [data-sh-types]:hover, [data-sh-opens]:hover { outline: 2px dashed #2f6fed !important; outline-offset: 4px; box-shadow: 0 0 0 4px rgb(255 255 255 / 60%) !important; }
    [data-sh-types]:focus { outline: 2px solid #2f6fed !important; outline-offset: 4px; box-shadow: 0 0 0 4px rgb(255 255 255 / 60%) !important; white-space: pre-wrap; }
    [data-sh-types]:empty:focus::before { content: attr(aria-label); opacity: 0.6; }`;

  // Where someone is typing on the page: { box, from, to }. When the preview is
  // redrawn under them, they are put back there.
  let place = null;

  const isFormatted = (box) => box.classList.contains('rt-value');
  const nameOf = (box) => ((box.labels && box.labels[0]) || box.previousElementSibling || box).textContent.trim();
  const oneLine = (s) => s.replace(/\s*[\r\n]+\s*/g, ' ');

  /** How far into `el`'s text a spot in it is. */
  function offsetIn(el, node, at) {
    const r = el.ownerDocument.createRange();
    r.selectNodeContents(el);
    r.setEnd(node, at);
    return r.toString().length;
  }
  /** The spot that far into `el`'s text: [node, offset]. */
  function spotAt(el, offset) {
    const texts = el.ownerDocument.createTreeWalker(el, 4 /* text */);
    let left = offset, last = null;
    while (texts.nextNode()) {
      last = texts.currentNode;
      if (left <= last.length) return [last, left];
      left -= last.length;
    }
    return last ? [last, last.length] : [el, 0];
  }
  function select(el, from, to) {
    el.ownerDocument.getSelection().setBaseAndExtent(...spotAt(el, from), ...spotAt(el, to));
  }

  // The same spot on the page and in the box. Their spaces and line breaks differ (the
  // box leaves out those between two list items), so it is found by counting letters.
  /** A spot on the page: how many letters come before it in `el`, and whether it is just before the next one. */
  function spotOf(el, node, at) {
    const r = el.ownerDocument.createRange();
    r.selectNodeContents(el);
    r.setEnd(node, at);
    const before = r.toString();
    return { letters: before.replace(/\s/g, '').length, next: at === 0 || /\s$/.test(before) };
  }
  /** That spot in the box: [node, offset]. */
  function spotIn(surface, { letters, next }) {
    const texts = document.createTreeWalker(surface, 4 /* text */);
    let seen = 0, last = null;
    while (texts.nextNode()) {
      last = texts.currentNode;
      for (let i = 0; i < last.length; i++) {
        if (/\s/.test(last.data[i])) continue;
        if (next && seen === letters) return [last, i];
        seen += 1;
        if (!next && seen === letters) return [last, i + 1];
      }
    }
    return last ? [last, last.length] : null;
  }
  /** What a click picked out: a word or paragraph (a double or triple click), or one spot. */
  function clicked(el, e) {
    const doc = el.ownerDocument;
    const s = doc.getSelection();
    const range = e.detail > 1 && s.rangeCount && !s.isCollapsed ? s.getRangeAt(0) : null;
    if (range && el.contains(range.startContainer)) {
      const end = el.contains(range.endContainer) ? spotOf(el, range.endContainer, range.endOffset) : spotOf(el, el, el.childNodes.length);
      return [{ ...spotOf(el, range.startContainer, range.startOffset), next: true }, { ...end, next: false }];
    }
    if (!e.detail) return null; // from a keyboard or a screen reader: no place
    // From where the pointer was: a click on a link doesn't move the selection.
    const at = doc.caretPositionFromPoint ? doc.caretPositionFromPoint(e.clientX, e.clientY) : null;
    const old = !at && doc.caretRangeFromPoint ? doc.caretRangeFromPoint(e.clientX, e.clientY) : null;
    const [node, offset] = at ? [at.offsetNode, at.offset] : old ? [old.startContainer, old.startOffset] : [];
    if (!node || !el.contains(node)) return null;
    if (e.detail > 1 && node.data) { // the browser picks out no word in a link either
      const [before] = /[\p{L}\p{N}'’]*$/u.exec(node.data.slice(0, offset));
      const [after] = /^[\p{L}\p{N}'’]*/u.exec(node.data.slice(offset));
      if (before || after) return [{ ...spotOf(el, node, offset - before.length), next: true }, { ...spotOf(el, node, offset + after.length), next: false }];
    }
    const spot = spotOf(el, node, offset);
    return [spot, spot];
  }

  /** Open a box in the form, at the words clicked on the page when it holds formatted text. */
  function open(box, el, e) {
    if (!isFormatted(box)) { box.focus({ preventScroll: true }); box.scrollIntoView({ block: 'center' }); return; }
    const whole = box.closest('.rt');
    const surface = whole.querySelector('.rt-editor');
    const [from, to] = (clicked(el, e) || []).map((spot) => spotIn(surface, spot));
    surface.focus({ preventScroll: true });
    if (from && to) document.getSelection().setBaseAndExtent(...from, ...to);
    // The box with its toolbar; in one too tall for that, the words. At once, so that
    // typing straight away doesn't cut a slow scroll short.
    (from && whole.offsetHeight > window.innerHeight * 0.7 ? from[0].parentElement : whole).scrollIntoView({ block: 'center' });
  }

  window.shEditOnPage = function (doc, fields, { onPlace = () => {}, onOpen = () => {}, onElsewhere = () => {} } = {}) {
    const style = doc.createElement('style');
    style.textContent = CSS;
    doc.head.appendChild(style);
    for (const [el, box] of fields) {
      if (box.matches('[data-picture]')) { el.dataset.shPicture = ''; continue; }
      // A <summary> takes the space bar for itself, so its text is edited in the form.
      if (isFormatted(box) || el.localName === 'summary') { el.dataset.shOpens = ''; continue; }
      el.setAttribute('contenteditable', 'plaintext-only');
      if (el.isContentEditable === false) { el.removeAttribute('contenteditable'); el.dataset.shOpens = ''; continue; } // an older browser
      el.dataset.shTypes = '';
      el.setAttribute('role', 'textbox');
      el.setAttribute('aria-label', nameOf(box));
      el.setAttribute('draggable', 'false'); // a link would be dragged instead of its words selected
    }
    const typed = (e) => (e.target.closest ? e.target.closest('[data-sh-types]') : null);
    const on = (name, fn) => doc.addEventListener(name, fn, true);

    on('focusin', (e) => {
      const el = typed(e);
      if (!el) return;
      const box = fields.get(el);
      if (el.textContent !== box.value) el.textContent = box.value;
      if (!place || place.box !== box) place = { box, from: 0, to: 0 };
      onPlace(box);
    });
    // Leaving the text forgets the place, but not when it is the page that goes away.
    let going = false;
    doc.defaultView.addEventListener('pagehide', () => { going = true; });
    on('focusout', () => { if (!going && doc.defaultView) place = null; });
    on('selectionchange', () => {
      const s = doc.getSelection();
      const el = place && s.anchorNode && [...fields.keys()].find((k) => fields.get(k) === place.box);
      if (el && el.contains(s.anchorNode) && el.contains(s.focusNode)) Object.assign(place, { from: offsetIn(el, s.anchorNode, s.anchorOffset), to: offsetIn(el, s.focusNode, s.focusOffset) });
    });
    on('input', (e) => {
      const el = typed(e);
      if (!el) return;
      const box = fields.get(el);
      if (el.textContent === '') el.replaceChildren(); // the browser leaves a line break behind
      box.value = el.textContent;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    // The site's own keys (an FAQ question opens on the space bar) are off while typing.
    on('keydown', (e) => {
      const el = typed(e);
      if (!el) return;
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return; // choosing a word in, say, Chinese (229: Safari)
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); el.blur(); }
    });
    // Always one line of plain text, whichever way it gets there.
    on('beforeinput', (e) => {
      if (typed(e) && /^(insertParagraph|insertLineBreak|insertFromDrop|format)/.test(e.inputType)) e.preventDefault();
    });
    on('paste', (e) => {
      if (!typed(e)) return;
      e.preventDefault();
      doc.execCommand('insertText', false, oneLine(e.clipboardData.getData('text/plain')));
    });
    for (const name of ['dragover', 'drop']) on(name, (e) => e.preventDefault()); // a dropped file would replace the page

    // A new click starts afresh. On a link the browser would keep the words selected before.
    let wasTyping = false; // when the button went down
    on('mousedown', (e) => {
      wasTyping = Boolean(typed({ target: doc.activeElement }));
      if (!typed(e) && e.button === 0 && e.detail === 1 && !e.shiftKey) doc.getSelection().removeAllRanges();
    });
    on('click', (e) => {
      const el = typed(e);
      if (el) {
        e.preventDefault();
        // A click in a question that is open moves the cursor; it doesn't close it.
        if (el.getAttribute('aria-expanded') === 'true') e.stopPropagation();
        return;
      }
      const opens = e.target.closest && e.target.closest('[data-sh-opens]');
      if (e.detail < 2 && !doc.getSelection().isCollapsed) return; // words selected by dragging, to copy them
      const picture = !opens && e.target.closest && e.target.closest('[data-sh-picture]');
      // Not the form or the buttons that sit on a photo, nor a video that hides it. And a
      // click beside a text, on the photo behind it, is how people stop typing in it.
      const video = picture && picture.querySelector(':scope > .background-video');
      if (picture && !(wasTyping && !picture.matches('picture')) && !(video && video.offsetHeight) && !e.target.closest('form, a, button, input, textarea, select, label')) { onElsewhere(e.target); void window.shPictures.change(fields.get(picture)); return; }
      if (!opens) { onElsewhere(e.target); return; }
      if (opens.localName !== 'summary') e.preventDefault();
      onOpen(fields.get(opens));
      open(fields.get(opens), opens, e);
    });

    if (!place) return;
    // Gone on to the form while the page was being redrawn: leave them there.
    const now = document.activeElement;
    if (now && now !== document.body && now.localName !== 'iframe') { place = null; return; }
    const [back] = [...fields].find(([, box]) => box === place.box) || [];
    if (!back || back.dataset.shTypes === undefined) { place = null; return; }
    const { from, to } = place;
    back.focus({ preventScroll: true });
    select(back, from, to);
  };
})();

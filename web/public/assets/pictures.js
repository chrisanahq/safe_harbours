/* The picture library: the "Choose a picture" window, and the picture boxes in the
   three editors that open it.

     window.shPictures.box({ kind, attrs, value, shows })  the HTML of a picture box
     window.shPictures.change(input)                       open the window for a box
     window.shPictures.choose({ current, alt, describe })  just the window; resolves to
                                                           { src, img, alt }, or null

   A box holds its picture in a hidden input, as its `kind` says: "image" (the picture
   with all its sizes and its description, as JSON), "background" (CSS: url('…')) or
   "address". `shows` is what the page shows while nothing was chosen. A change is sent
   on as an `input` event, so the editors save it like any other box. The pictures come
   from /api/admin/pictures; upload-image.js sends a new one. */
(function () {
  const API = '/api/admin/pictures';
  const el = window.shEl;
  const esc = window.shEsc;
  const parsed = (json) => window.shParsed(json, {});
  const small = (img) => (img.webpset || img.webp || '').split(' ')[0] || img.jpg;

  // ---- The window -----------------------------------------------------------------
  let dialog, grid, side, status, picked = null, finish = null, describe = true;
  let pictures = []; // the list as it last came, and new uploads
  let steps = 0; // counts what the person picks and writes, to tell whether they went on during an upload

  function build() {
    const file = el('input', { type: 'file', accept: 'image/jpeg,image/png', hidden: true });
    const upload = el('button', { type: 'button', className: 'btn btn--ghost', textContent: 'Upload a new one' });
    upload.addEventListener('click', () => file.click());
    file.addEventListener('change', () => { if (file.files[0]) void add(file.files[0]); file.value = ''; });
    const cancel = el('button', { type: 'button', className: 'btn btn--quiet', textContent: 'Cancel' });
    cancel.addEventListener('click', () => dialog.close());
    status = el('p', { className: 'pictures__status muted' });
    status.setAttribute('role', 'status');
    grid = el('div', { className: 'pictures__grid' });
    side = el('div', { className: 'pictures__side', tabIndex: -1 });
    side.setAttribute('role', 'group');
    side.setAttribute('aria-label', 'The picture you picked');
    side.addEventListener('input', () => { steps += 1; });
    dialog = el('dialog', { className: 'pictures' },
      el('div', { className: 'pictures__head' }, el('h2', { id: 'pictures-title', textContent: 'Choose a picture' }), el('span', { className: 'pictures__do' }, upload, cancel)),
      status, el('div', { className: 'pictures__body' }, grid, side), file);
    dialog.setAttribute('aria-labelledby', 'pictures-title');
    dialog.addEventListener('close', () => { const f = finish; finish = null; if (f) f(null); });
    document.body.append(dialog);
  }

  function draw() {
    grid.replaceChildren(...pictures.map((p) => {
      const b = el('button', { type: 'button', className: 'pictures__one', title: p.name }, el('img', { src: small(p.img), alt: p.alt || p.name || 'Picture without a name', loading: 'lazy', decoding: 'async' }));
      b.setAttribute('aria-pressed', String(p === picked));
      b.addEventListener('click', (e) => { pick(p); if (!e.detail) side.focus(); }); // from the keyboard: on to its words and buttons
      return b;
    }));
  }
  const buttonOf = (p) => grid.children[pictures.indexOf(p)];

  /** Show one picture at the side, with what can be done with it. `alt`: the words it has where it is used. */
  function pick(p, alt = p.alt) {
    picked = p;
    steps += 1;
    [...grid.children].forEach((b, i) => b.setAttribute('aria-pressed', String(pictures[i] === p)));
    const big = el('img', { className: 'pictures__big', src: p.img.jpg, alt: '' });
    const words = el('textarea', { className: 'field', rows: 2, maxLength: 300, value: alt, id: 'pictures-alt' });
    const used = el('p', { className: 'muted pictures__used' });
    const use = el('button', { type: 'button', className: 'btn btn--primary', textContent: 'Use this picture' });
    use.addEventListener('click', () => void done(p, big, describe ? words.value.replace(/\s+/g, ' ').trim() : p.alt));
    side.replaceChildren(big, el('p', { className: 'pictures__name', textContent: p.name }));
    if (describe) {
      side.append(el('label', { htmlFor: 'pictures-alt', className: 'mini', textContent: 'Describe it, for people who can’t see it' }), words,
        el('p', { className: 'muted pictures__hint', textContent: 'Leave this empty if it is only decoration.' }));
    }
    side.append(used, el('div', { className: 'pictures__do' }, use));
    void showUses(p, used);
  }

  async function showUses(p, used) {
    const r = await window.shRequest(`${API}?${new URLSearchParams({ uses: p.src })}`);
    if (picked !== p || !r.ok) return;
    const { on, old } = r.data;
    // The site's own screens (the Resources list, Careers, the author card) show some of what came with it.
    used.textContent = on.length ? `Used on: ${on.join(', ')}` : p.uploaded ? 'Not used on any page or article.' : 'Came with the website, so it can’t be deleted.';
    // What came with the site can't be deleted, nor what is in use.
    if (!p.uploaded || on.length) return;
    const del = el('button', { type: 'button', className: 'btn btn--quiet', textContent: 'Delete' });
    let sure = false;
    del.addEventListener('click', async (e) => {
      if (e.detail > 1) return; // the second half of a double click confirms nothing
      if (!sure) {
        sure = true;
        del.textContent = 'Click again to delete it for good';
        if (old) used.textContent += ` ${old === 1 ? 'An old version or deleted page shows' : `${old} old versions or deleted pages show`} it, and would have a gap.`;
        return;
      }
      del.disabled = true;
      const gone = await window.shRequest(API, { method: 'DELETE', json: { src: p.src } });
      if (!gone.ok) { del.disabled = false; status.textContent = gone.error; return; }
      const at = pictures.indexOf(p);
      pictures = pictures.filter((x) => x !== p);
      picked = null;
      side.replaceChildren();
      status.textContent = 'Deleted.';
      draw();
      (grid.children[at] || grid.lastElementChild)?.focus();
    });
    side.querySelector('.pictures__do').append(del);
  }

  async function add(file) {
    status.textContent = 'Uploading…';
    const before = steps;
    const r = await window.shUploadImage(file);
    if (!r.ok) { status.textContent = r.error; return; }
    pictures = [r.picture, ...pictures];
    draw();
    // Picked something else, or writing about it, meanwhile: leave them to it.
    if (steps !== before) { status.textContent = 'Uploaded. It is the first picture below.'; return; }
    status.textContent = 'Uploaded.';
    pick(r.picture);
    buttonOf(r.picture).scrollIntoView({ block: 'nearest' });
    side.focus({ preventScroll: true });
  }

  async function done(p, big, alt) {
    const img = { ...p.img };
    // The height of one uploaded before heights were kept.
    if (!img.h && big.naturalWidth) img.h = Math.round((img.w * big.naturalHeight) / big.naturalWidth);
    delete img.alt;
    if (alt) img.alt = alt;
    // And for the next time it is used. None means decoration here, not that the library's words are wrong.
    if (describe && alt && alt !== p.alt) {
      p.alt = alt;
      void window.shRequest(API, { json: { src: p.src, alt } });
    }
    const f = finish;
    finish = null;
    dialog.close();
    if (f) f({ src: p.src, img, alt });
  }

  async function choose({ current = '', alt, describe: words = true } = {}) {
    if (!dialog) build();
    describe = words;
    picked = null;
    side.replaceChildren();
    const answer = new Promise((resolve) => { finish = resolve; });
    dialog.showModal();
    void list(current, alt);
    return answer;
  }

  /** The list, asked for each time: someone else may have added or deleted some. Until it comes, the last one can be used. */
  async function list(current, alt) {
    const opening = finish;
    const showCurrent = () => {
      const now = pictures.find((p) => p.src === current);
      if (now) { pick(now, alt ?? now.alt); buttonOf(now).scrollIntoView({ block: 'nearest' }); }
    };
    status.textContent = 'Loading your pictures…';
    draw();
    showCurrent();
    const before = steps;
    const known = new Set(pictures);
    const r = await window.shRequest(API);
    if (finish !== opening) return; // closed, or opened for another box, meanwhile
    if (!r.ok) { status.textContent = r.error; return; }
    const all = r.data.pictures;
    const held = pictures[[...grid.children].indexOf(document.activeElement)]; // the one a keyboard is on
    const uploaded = pictures.filter((p) => !known.has(p) && !all.some((x) => x.src === p.src)); // while it was on its way
    // One that is picked keeps what was written about it.
    pictures = [...uploaded, ...all.map((x) => (picked && x.src === picked.src ? Object.assign(picked, x) : x))];
    status.textContent = `${pictures.length} pictures, newest first.`;
    if (picked && !pictures.includes(picked)) {
      picked = null;
      side.replaceChildren();
      status.textContent = 'That picture was deleted. Choose another one.';
    }
    draw();
    if (held) grid.children[pictures.findIndex((p) => p.src === held.src)]?.focus({ preventScroll: true });
    if (!picked && steps === before) showCurrent();
  }

  // ---- The boxes ------------------------------------------------------------------
  /** The address of the picture in a box, '' when there is none. In CSS with several, the last is the plain file. */
  function addressIn(input) {
    const v = input.value;
    if (input.dataset.picture === 'image') return parsed(v).jpg || '';
    if (input.dataset.picture === 'background') return [...v.matchAll(/url\(['"]?([^'")]+)/g)].at(-1)?.[1] || '';
    return v;
  }
  function box({ kind, attrs = '', value = '', shows = '' }) {
    return `<div class="zz-image"><img class="zz-thumb" alt="" hidden><input type="hidden" data-picture="${kind}" data-shows="${esc(shows)}" ${attrs} value="${esc(value)}"><button type="button" class="btn btn--ghost zz-choose">Choose a picture…</button><button type="button" class="btn btn--quiet zz-remove" hidden>Remove</button><span class="zz-alt muted"></span></div>`;
  }
  /** Bring a box's own picture, button and words up to date. `untouched`: nothing was chosen or removed yet. */
  function show(input, untouched) {
    const at = input.closest('.zz-image');
    const src = addressIn(input) || (untouched ? input.dataset.shows : '');
    const thumb = at.querySelector('.zz-thumb');
    thumb.hidden = !src;
    if (src) thumb.src = src; else thumb.removeAttribute('src');
    at.querySelector('.zz-remove').hidden = !src;
    const alt = parsed(input.dataset.picture === 'image' ? input.value : '').alt;
    at.querySelector('.zz-alt').textContent = src && input.dataset.picture === 'image' ? (alt ? `“${alt}”` : 'No description') : '';
    if (!untouched) input.dataset.shows = '';
  }
  function set(input, value) {
    input.value = value;
    show(input);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  async function change(input) {
    const kind = input.dataset.picture;
    const r = await choose({ current: addressIn(input) || input.dataset.shows, alt: kind === 'image' ? parsed(input.value).alt : undefined, describe: kind === 'image' });
    if (r) set(input, kind === 'image' ? JSON.stringify(r.img) : kind === 'background' ? `url('${r.src}')` : r.src);
  }
  document.addEventListener('click', (e) => {
    const at = e.target.closest && e.target.closest('.zz-choose, .zz-remove');
    if (!at) return;
    const input = at.closest('.zz-image').querySelector('[data-picture]');
    if (at.matches('.zz-choose')) void change(input);
    else { set(input, input.dataset.picture === 'image' ? '{}' : ''); at.parentElement.querySelector('.zz-choose').focus(); }
  });

  window.shPictures = { box, show, change, choose };
})();

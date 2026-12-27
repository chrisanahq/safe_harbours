/* Sends an image from an admin screen to /api/admin/upload. Shared by the page
   editor (composer.js) and the article editor, so there is one copy of it.

   A photo straight off a phone is far larger than any page shows, and too large
   for the server to resize (it would run out of memory). So a picture longer
   than MAX_SIDE on either side is made smaller here, in the browser, before it
   is sent. Smaller pictures are sent untouched. The server refuses anything over
   its own limit with a message, in case this step could not run.

   Use: const r = await window.shUploadImage(file);  →  { ok: true, img } or
   { ok: false, error }. It never throws. */
(function () {
  var MAX_SIDE = 2400; // pixels on the longer side; the server's limit (api/admin/upload.ts) is the same

  async function shrink(file) {
    if (typeof createImageBitmap !== 'function') return file;
    var bmp;
    try { bmp = await createImageBitmap(file); } catch (e) { return file; }
    var scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    if (scale === 1) { bmp.close(); return file; }
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    var ctx = canvas.getContext('2d');
    if (!ctx) { bmp.close(); return file; }
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    // A PNG stays a PNG so a see-through background survives; a photo stays a JPEG.
    var type = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, type, 0.9); });
    return blob ? new File([blob], file.name, { type: type }) : file;
  }

  window.shUploadImage = async function (file) {
    try {
      var fd = new FormData();
      fd.append('file', await shrink(file));
      // Not followed: an expired sign-in answers with a redirect to another site (editor-save.js).
      var res = await fetch('/api/admin/upload', { method: 'POST', body: fd, redirect: 'manual' });
      if (res.type === 'opaqueredirect' || res.status === 401) return { ok: false, error: 'You’ve been signed out. Sign in again in another tab, then choose the picture again.' };
      var d = await res.json();
      if (d && d.ok) return { ok: true, img: d.img };
      return { ok: false, error: (d && d.error) || 'Upload failed' };
    } catch (e) {
      return { ok: false, error: 'Upload failed' };
    }
  };
})();

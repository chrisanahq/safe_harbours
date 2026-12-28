// The picture library: every uploaded picture and every picture that came with the
// site, with the words describing it. The files are in the MEDIA bucket. What is known
// of a picture (its name, description and size) is on an empty object beside them, at
// library/<address>, so one listing answers everything; pages/media does not serve those.
import { sitePictures } from '../data/site-pictures';
import type { ZigImage } from './content';
import { requireDb } from './db';
import { mediaBucket } from './media';
import { findPage } from './pages';
import { isSitePicture, pictureImg, STANDARD_PICTURES, uploadedPicture, uploadWidths } from './picture';
import { toPlainText } from './sanitize';
import { WAITING } from './versions';

export interface LibraryPicture {
  src: string;
  img: ZigImage;
  name: string;
  /** What it shows, for people who can't see it. */
  alt: string;
  /** Uploaded in the editor, so it can be deleted there. */
  uploaded: boolean;
}

const bucket = (): R2Bucket => {
  const media = mediaBucket();
  if (!media) throw new Error('The MEDIA bucket is not set up');
  return media;
};

const MAX_ALT = 300;
const MAX_NAME = 100;

interface Note { name: string; alt: string; w?: number; h?: number }
const noteKey = (src: string) => `library${src}`;
// Kept in the object's headers, which hold plain letters only: everything is encoded.
const written = (n: Note): Record<string, string> =>
  Object.fromEntries(Object.entries(n).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, encodeURIComponent(String(v))]));
function readNote(o: R2Object | null | undefined): Note {
  const get = (k: string) => { try { return decodeURIComponent(o?.customMetadata?.[k] ?? ''); } catch { return ''; } };
  return { name: get('name'), alt: get('alt'), w: Number(get('w')) || undefined, h: Number(get('h')) || undefined };
}

async function listAll(prefix: string, include?: R2ListOptions['include']): Promise<R2Object[]> {
  const out: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket().list({ prefix, include, cursor });
    out.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

const plain = (s: string, max: number) => toPlainText(s).slice(0, max).trim();
/** A picture's name from its file's, without what WordPress and picture shops add to one. */
const nameFrom = (file: string) =>
  plain(file.replace(/^.*\//, '').replace(/\.[^.]*$/, '').replace(/-e\d{10,}|-scaled\b|\b[0-9a-f]{20,}\b/g, '').replace(/[-_]+/g, ' '), MAX_NAME);

/** Write down what is known of a picture that was just uploaded. */
export async function addNote(src: string, file: string, w: number, h: number): Promise<LibraryPicture> {
  const name = nameFrom(file);
  await bucket().put(noteKey(src), '', { customMetadata: written({ name, alt: '', w, h }) });
  return { src, img: pictureImg(src, w, h), name, alt: '', uploaded: true };
}

/** Every picture: the uploaded ones, newest first, then those that came with the site. Throws on a failed read. */
export async function listPictures(): Promise<LibraryPicture[]> {
  const [files, notes] = await Promise.all([listAll('uploads/'), listAll('library/', ['customMetadata'])]);
  const noted = new Map(notes.map((o) => [o.key, readNote(o)]));
  // Each upload is several files; its address is that of its largest.
  const largest = new Map<string, { src: string; w: number; at: number }>();
  for (const o of files) {
    const src = `/media/${o.key}`;
    const up = uploadedPicture(src);
    if (up && up.w > (largest.get(up.id)?.w ?? 0)) largest.set(up.id, { src, w: up.w, at: o.uploaded.getTime() });
  }
  const picture = (src: string, uploaded: boolean): LibraryPicture => {
    const n = noted.get(noteKey(src)) ?? { name: '', alt: '' };
    return { src, img: pictureImg(src, n.w, n.h, n.alt), name: n.name || (uploaded ? '' : nameFrom(src)), alt: n.alt, uploaded };
  };
  return [
    ...[...largest.values()].sort((a, b) => b.at - a.at).map((u) => picture(u.src, true)),
    ...sitePictures.map(([src]) => picture(src, false)),
  ];
}

/** Keep the words describing a picture. False when there is no such picture. */
export async function describePicture(src: string, alt: string): Promise<boolean> {
  if (uploadedPicture(src) ? !(await bucket().head(src.slice('/media/'.length))) : !isSitePicture(src)) return false;
  const note = readNote(await bucket().head(noteKey(src)));
  await bucket().put(noteKey(src), '', { customMetadata: written({ ...note, alt: plain(alt, MAX_ALT) }) });
  return true;
}

export interface Uses {
  /** The pages and articles it is on, live, in a draft or waiting to go live, and the redirects that lead to it. */
  on: string[];
  /** How many old versions and trashed items show it. */
  old: number;
}

interface Row { item: string; title: string; inDraft: number; hasDraft: number }

/** Where a picture is used. Throws on a failed read. */
export async function usesOf(src: string): Promise<Uses> {
  const d = requireDb();
  // Every size of an uploaded picture has its id in the address.
  const words = uploadedPicture(src)?.id ?? src;
  // Sections that show this picture until another is chosen (picture.ts).
  const standard = JSON.stringify(Object.values(STANDARD_PICTURES).filter((s) => s.src === src));
  const showsStandard = (kind: string, body: string) => `EXISTS (SELECT 1 FROM json_each(?2) s WHERE json_extract(s.value, '$.kind') = ${kind} AND json_valid(${body})
    AND json_extract(${body}, '$.' || json_extract(s.value, '$.field')) IS NULL AND json_extract(${body}, '$.showImage') IS NOT 0)`;
  // One row per page or article: whether its draft has the picture, and whether it has a draft.
  const using = (table: string, item: string, title: string, uses: string) =>
    d.prepare(`SELECT ${item} AS item, ${title} AS title, MAX(state = 'draft') AS inDraft, EXISTS (SELECT 1 FROM ${table} o WHERE o.${item} = t.${item} AND o.state = 'draft') AS hasDraft
                 FROM ${table} t WHERE ${uses} GROUP BY ${item}`);
  const [pages, campaigns, articles, redirects, waiting, old] = await Promise.all([
    using('content_blocks', 'page', "''", `instr(body, ?1) > 0 OR ${showsStandard('t.kind', 't.body')}`).bind(words, standard).all<Row>(),
    using('pages', 'slug', 'MAX(title)', `instr(blocks, ?1) > 0 OR EXISTS (SELECT 1 FROM json_each(t.blocks) b WHERE ${showsStandard("json_extract(b.value, '$.kind')", "json_extract(b.value, '$.body')")})`).bind(words, standard).all<Row>(),
    using('articles', 'slug', 'MAX(title)', "instr(hero_image || ' ' || thumbnail || ' ' || body, ?1) > 0").bind(words).all<Row>(),
    d.prepare('SELECT from_path FROM redirects WHERE instr(to_path, ?) > 0').bind(words).all<{ from_path: string }>(),
    d.prepare(`SELECT title FROM versions WHERE kind = '${WAITING}' AND instr(body, ?) > 0`).bind(words).all<{ title: string }>(),
    d.prepare(`SELECT COUNT(*) AS n FROM versions WHERE kind != '${WAITING}' AND instr(body, ?) > 0`).bind(words).first<{ n: number }>(),
  ]);
  // Taken off in the draft, but still what visitors see.
  const named = (r: Row, name: string) => (r.hasDraft && !r.inDraft ? `${name} (until you publish it)` : name);
  return {
    on: [
      ...pages.results.map((r) => named(r, findPage(r.item)?.name ?? r.item)),
      ...[...campaigns.results, ...articles.results].map((r) => named(r, r.title || r.item)),
      ...waiting.results.map((r) => `${r.title} (waiting to go live)`),
      ...redirects.results.map((r) => `the redirect from ${r.from_path}`),
    ],
    old: old?.n ?? 0,
  };
}

/** Delete an uploaded picture for good. Refused, with the reason, while a page or article uses it. */
export async function deletePicture(src: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const up = uploadedPicture(src);
  if (!up) return { ok: false, error: 'This picture came with the site, so it can’t be deleted here.' };
  const { on } = await usesOf(src);
  if (on.length) return { ok: false, error: `This picture is still used on ${on.join(', ')}. Take it off there, and publish, first.` };
  await bucket().delete([...uploadWidths(up.w).flatMap((w) => [`uploads/${up.id}-${w}.webp`, `uploads/${up.id}-${w}.jpg`]), noteKey(src)]);
  return { ok: true };
}

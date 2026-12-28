// The picture library: every uploaded picture and every picture that came with the
// site, with the words describing it. The files are in the MEDIA bucket. What is known
// of a picture (its name, description and size) is on an empty object beside them, at
// library/<address>, so one listing answers everything; pages/media does not serve those.
import { env } from 'cloudflare:workers';
import { sitePictures } from '../data/site-pictures';
import type { ZigImage } from './content';
import { requireDb } from './db';
import { findPage } from './pages';
import { isSitePicture, pictureImg, STANDARD_PICTURES, uploadedPicture, uploadWidths } from './picture';
import { toPlainText } from './sanitize';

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
  const media = (env as unknown as { MEDIA?: R2Bucket }).MEDIA;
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
  /** The pages and articles it is on, live or in a draft. */
  on: string[];
  /** How many old versions and trashed items show it. */
  old: number;
}

/** Where a picture is used. Throws on a failed read. */
export async function usesOf(src: string): Promise<Uses> {
  const d = requireDb();
  // Every size of an uploaded picture has its id in the address.
  const words = uploadedPicture(src)?.id ?? src;
  // Sections that show this picture until another is chosen.
  const kinds = JSON.stringify(Object.entries(STANDARD_PICTURES).filter(([, s]) => s.src === src).map(([, s]) => s.kind));
  const [pages, campaigns, articles, old] = await Promise.all([
    d.prepare(`SELECT DISTINCT page FROM content_blocks WHERE instr(body, ?1) > 0
                 OR (kind IN (SELECT value FROM json_each(?2)) AND json_valid(body) AND json_extract(body, '$.img') IS NULL)`).bind(words, kinds).all<{ page: string }>(),
    d.prepare('SELECT slug, MAX(title) AS title FROM pages WHERE instr(blocks, ?) > 0 GROUP BY slug').bind(words).all<{ slug: string; title: string }>(),
    d.prepare("SELECT slug, MAX(title) AS title FROM articles WHERE instr(hero_image || ' ' || thumbnail || ' ' || body, ?) > 0 GROUP BY slug").bind(words).all<{ slug: string; title: string }>(),
    d.prepare('SELECT COUNT(*) AS n FROM versions WHERE instr(body, ?) > 0').bind(words).first<{ n: number }>(),
  ]);
  return {
    on: [...pages.results.map((r) => findPage(r.page)?.name ?? r.page), ...campaigns.results.map((r) => r.title || r.slug), ...articles.results.map((r) => r.title || r.slug)],
    old: old?.n ?? 0,
  };
}

/** Delete an uploaded picture for good. Refused, with the reason, while a page or article uses it. */
export async function deletePicture(src: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const up = uploadedPicture(src);
  if (!up) return { ok: false, error: 'This picture came with the site, so it can’t be deleted here.' };
  const { on } = await usesOf(src);
  if (on.length) return { ok: false, error: `This picture is still used on ${on.join(', ')}. Take it off there first.` };
  await bucket().delete([...uploadWidths(up.w).flatMap((w) => [`uploads/${up.id}-${w}.webp`, `uploads/${up.id}-${w}.jpg`]), noteKey(src)]);
  return { ok: true };
}

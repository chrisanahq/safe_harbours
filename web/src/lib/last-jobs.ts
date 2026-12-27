// The last job list FileDrop gave, kept so the Careers pages still work while
// FileDrop is paused for a release or can't be reached (lib/careers.ts). It is
// one object in the upload bucket, which every running copy of the Worker
// shares, and holds only the public adverts. pages/media serves uploads only,
// so it has no web address.
import { env } from 'cloudflare:workers';
import { isRecord } from './plain-object';

const KEY = 'private/last-jobs.json';
/** Older than this is not shown: a job may have closed since. */
const KEEP_MS = 48 * 60 * 60_000;
/** An unchanged list is stored again this often, so its time stays true without a write per visit. */
const REWRITE_MS = 10 * 60_000;

const bucket = () => (env as unknown as { MEDIA?: R2Bucket }).MEDIA;

/** Names a connection without revealing its code: a list is only ever shown for the agency it came from. */
async function scopeOf(url: string, connection: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${url}\n${connection}`));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

let written: { text: string; at: number } | undefined;

/** Keep this list. Never throws: a page must not fail because its copy could not be stored. */
export async function rememberJobs(url: string, connection: string, jobs: unknown[]): Promise<void> {
  try {
    const text = JSON.stringify({ scope: await scopeOf(url, connection), jobs });
    if (written?.text === text && Date.now() - written.at < REWRITE_MS) return;
    await bucket()?.put(KEY, JSON.stringify({ at: Date.now(), ...(JSON.parse(text) as object) }));
    written = { text, at: Date.now() };
  } catch (err) {
    console.error('[careers] Could not keep the job list', err instanceof Error ? err.message : err);
  }
}

/** The kept list for this connection, or null when there is none or it is too old. Never throws. */
export async function lastJobs(url: string, connection: string): Promise<unknown[] | null> {
  try {
    const kept: unknown = await (await bucket()?.get(KEY))?.json();
    if (!isRecord(kept) || typeof kept.at !== 'number' || Date.now() - kept.at > KEEP_MS || !Array.isArray(kept.jobs)) return null;
    return kept.scope === (await scopeOf(url, connection)) ? kept.jobs : null;
  } catch (err) {
    console.error('[careers] Could not read the kept job list', err instanceof Error ? err.message : err);
    return null;
  }
}

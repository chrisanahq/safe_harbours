// The last job list FileDrop gave, kept so the Careers pages still work while
// FileDrop is paused for a release or can't be reached (lib/careers.ts). It is
// one object in the upload bucket, which every running copy of the Worker
// shares, and holds only the public adverts. pages/media serves uploads only,
// so it has no web address.
import { env, waitUntil } from 'cloudflare:workers';
import { sha256Hex } from './job-application';
import { isRecord } from './plain-object';

const KEY = 'private/last-jobs.json';
/** Older than this is not shown: a job may have closed since. */
const KEEP_MS = 24 * 60 * 60_000;
/** A page doesn't wait longer than this for the kept list. */
const READ_MS = 2000;

const bucket = () => (env as unknown as { MEDIA?: R2Bucket }).MEDIA;

/** Names a connection without revealing its code: a list is only ever shown for the agency it came from. */
const scopeOf = (url: string, connection: string) => sha256Hex(new TextEncoder().encode(`${url}\n${connection}`));

/**
 * Keep this list, after the page has been answered. Called for every list read
 * from FileDrop (at most one per copy of the Worker each 30 seconds, and one per
 * application), so the kept list is never older than what any copy last saw.
 */
export function rememberJobs(url: string, connection: string, jobs: unknown[]): void {
  waitUntil((async () => {
    await bucket()?.put(KEY, JSON.stringify({ at: Date.now(), scope: await scopeOf(url, connection), jobs }));
  })().catch((err: unknown) => {
    console.error('[careers] Could not keep the job list', err instanceof Error ? err.message : err);
  }));
}

/** The kept list for this connection, or null when there is none, it is too old, or it can't be read. */
export async function lastJobs(url: string, connection: string): Promise<unknown[] | null> {
  try {
    const kept = await Promise.race([
      (async (): Promise<unknown> => (await bucket()?.get(KEY))?.json())(),
      new Promise<null>((resolve) => { setTimeout(resolve, READ_MS, null); }),
    ]);
    if (!isRecord(kept) || typeof kept.at !== 'number' || Date.now() - kept.at > KEEP_MS || !Array.isArray(kept.jobs)) return null;
    return kept.scope === (await scopeOf(url, connection)) ? kept.jobs : null;
  } catch (err) {
    console.error('[careers] Could not read the kept job list', err instanceof Error ? err.message : err);
    return null;
  }
}

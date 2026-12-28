// The site's one bucket (R2, binding `MEDIA`): uploaded pictures, what is known of
// each picture (lib/pictures.ts) and the last job list (lib/last-jobs.ts).
import { env } from 'cloudflare:workers';

/** The bucket, or undefined when the binding is missing. */
export const mediaBucket = (): R2Bucket | undefined => (env as unknown as { MEDIA?: R2Bucket }).MEDIA;

// For tests only: stands in for the Worker runtime's `cloudflare:workers`
// module (vitest.config.ts points that name here), so modules that read the
// Worker's settings (lib/worker-env.ts) can be tested. A test sets the settings
// it needs on `env`.
export const env: Record<string, unknown> = {};

/** Work left to finish after the answer. A test waits for it with `settled()`. */
let left: Promise<unknown>[] = [];
export const waitUntil = (work: Promise<unknown>): void => { left.push(work); };
export const settled = async (): Promise<void> => { await Promise.all(left.splice(0)); left = []; };

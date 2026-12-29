// The deploy's log is public, and wrangler prints the settings it is about to overwrite,
// with their values. These are examples of that output through the filter that
// .github/workflows/deploy.yml puts it through.
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { readWeb } from './seed-rows';

const filtered = (lines: string[]) =>
  spawnSync('sed', ['-uEf', '../.github/hide-values.sed'], { input: lines.join('\n'), encoding: 'utf8', cwd: new URL('../../', import.meta.url) }).stdout.split('\n');

const RED = '\u001b[31m';
const END = '\u001b[39m';
const START = '▲ [WARNING] The local configuration being used differs from the remote configuration of your Worker set via the Cloudflare Dashboard:';
const STOP = '  Uploading the Worker will override the remote configuration with your local one.';

describe('the deploy log', () => {
  it('shows which settings differ, and none of their values', () => {
    const out = filtered([
      START, '', '   {', '  -  preview_urls: false', '     ...', '     vars: {',
      '  -    API_KEY: "SECRET-1"', `${RED}  -    "OTHER-KEY": "SECRET-2 with: a colon"${END}`,
      '  -    JSON_ONE: {', '  -      /path: "SECRET-3"', '  -      "with space": "SECRET-4"', '  -      "SECRET-5"', '  -    }',
      '         "SECRET-6"', '       "~",', '       "SECRET-7: wrapped', 'SECRET-8: at the start of a line"',
      '  -    LAST: "Uploading the Worker will override SECRET-9"', '  -    AFTER: "SECRET-10"', '     }', '   }', '', STOP,
    ]);
    expect(out.join('\n')).not.toContain('SECRET');
    expect(out.slice(0, 8)).toEqual([START, '', '   {', '  -  preview_urls: (hidden)', '     ...', '     vars: {', '  -    API_KEY: (hidden)', `${RED}  -    "OTHER-KEY": (hidden)`]);
    expect(out.at(-1)).toBe(STOP);
  });

  it('hides them also when the list starts with other words', () => {
    expect(filtered(['Something new:', '   {', '  -    API_KEY: "SECRET-1"', '  -      /path: "SECRET-2"', '  +      "SECRET-3"']).join('\n')).not.toContain('SECRET');
  });

  it('leaves everything else as it is, reasons for a failure included', () => {
    const rest = [
      'Processing dist/server/wrangler.json configuration:', '  - Unexpected fields found in top-level field: "foo"',
      'Your Worker failed validation because it exceeded size limits.', ' - Your Worker exceeded the size limit of 3 MiB.', '- name: message',
      '+ /_astro/index.css', '✘ [ERROR] A request to the Cloudflare API failed.', 'env.DB (safeharbours-jobs)           D1 Database', 'Current Version ID: 89aad481',
    ];
    expect(filtered([START, STOP, ...rest]).slice(2)).toEqual(rest);
  });

  it('knows the words of the wrangler that is installed', () => {
    const wrangler = readWeb('node_modules/wrangler/wrangler-dist/cli.js');
    expect(wrangler).toContain('differs from the remote configuration of your Worker set via the Cloudflare Dashboard:\\n${configDiff.diff}\\n\\nUploading the Worker will override');
  });
});

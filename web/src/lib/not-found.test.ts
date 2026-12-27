import { describe, expect, it } from 'vitest';
import { isProbe, lowercasePath } from './not-found';

describe('which "not found" answer an address gets', () => {
  it('gives a person who followed a broken link the designed page', () => {
    for (const path of ['old-campaign', 'careers/a/b', 'our-story/team', 'resources/missing/extra']) expect(isProbe(path, { atRoot: true }), path).toBe(false);
    // An article called "Media" is a page, not the site's media folder.
    expect(isProbe('media')).toBe(false);
  });

  it('gives a bot probing for files or system paths the plain answer', () => {
    for (const path of ['wp-login.php', '.env', 'xmlrpc.php', 'backup/site.zip', 'wp-admin/setup', 'api/nothing', 'assets/old.css', '.git/config', 'index.php/x', 'resources/wp-login.php']) expect(isProbe(path, { atRoot: true }), path).toBe(true);
  });
});

describe('lowercasePath', () => {
  it('gives the lower-case address for one typed with capitals', () => {
    expect(lowercasePath('/Careers')).toBe('/careers');
    expect(lowercasePath('/Resources/Is-Fostering-Right-For-You')).toBe('/resources/is-fostering-right-for-you');
  });

  it('leaves everything else alone', () => {
    for (const path of ['/careers', '/', '/Wp-Login.php', '/Assets/x', '/Admin', '/a//B', '/%41']) expect(lowercasePath(path)).toBeNull();
  });
});

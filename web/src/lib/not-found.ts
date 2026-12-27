// Which "not found" answer an address gets. A person who followed a broken link
// gets the designed page (pages/404.astro); a bot probing for files
// (/wp-login.php, /.env) or the site's own system paths gets a plain answer, so
// the flood of such requests costs no page render and no database read.
import { SYSTEM_PREFIXES } from './reserved-slugs';

/**
 * True when the address (without its leading slash) is not one a person would
 * visit. `atRoot`: the path starts at the site's root (the catch-all route), so
 * its first part is a top-level folder and the site's own system folders count;
 * not for a route's own part, such as an article's address.
 */
export function isProbe(path: string, { atRoot = false }: { atRoot?: boolean } = {}): boolean {
  const parts = path.split('/');
  const last = parts[parts.length - 1] ?? '';
  return (
    /\.[A-Za-z0-9]{1,8}$/.test(last) || // a file: /wp-login.php
    parts.some((p) => p.startsWith('.') || /\.php$/i.test(p)) || // a hidden folder or a script: /.git/config, /index.php/x
    (atRoot && SYSTEM_PREFIXES.has(parts[0].toLowerCase()))
  );
}

/**
 * The lower-case address to try for one that found nothing, or null when it has
 * no capitals or is not an address a person would type (files, the site's own
 * folders, anything but plain letters, digits, dashes and slashes).
 */
export function lowercasePath(pathname: string): string | null {
  const lower = pathname.toLowerCase();
  if (lower === pathname || !/^(?:\/[a-z0-9-]+)+\/?$/.test(lower)) return null;
  return isProbe(lower.slice(1), { atRoot: true }) ? null : lower;
}

import tokens from '../styles/tokens.css?raw';

// Content-hash the theme assets we iterate on so an edit busts the 1-day cache
// immediately. The _headers cache rules match by path (the ?v query is ignored),
// so each versioned URL still gets the long, immutable-style cache. Without this,
// a tuned stylesheet or form script keeps serving the previous version for up to
// a day, which makes already-fixed changes look like live regressions.
// Worked out once per Worker instance, not on every page render.
const assetRaw = import.meta.glob<string>(
  ['../../public/assets/a11y-overrides.css', '../../public/assets/forms.js', '../../public/assets/fostering/*.js', '../../public/assets/theme/build/app.css'],
  { query: '?raw', import: 'default', eager: true },
);

const hashStr = (s: string) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
};

const versions = new Map<string, string>();
for (const [path, raw] of Object.entries(assetRaw)) versions.set(path.replace('../../public', ''), hashStr(raw));

/** The asset's address with ?v=<content hash>, or the address as given for an asset not versioned here. */
export function ver(publicPath: string): string {
  const v = versions.get(publicPath);
  return v ? `${publicPath}?v=${v}` : publicPath;
}

// Public CSS uses variables supplied by the page. A cached page from an older
// deploy may lack those variables even when its CSS URLs still resolve.
export const pageStyleVersion = hashStr(tokens + ver('/assets/theme/build/app.css') + ver('/assets/a11y-overrides.css'));

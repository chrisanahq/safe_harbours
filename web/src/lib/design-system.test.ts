import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { describe, expect, it } from 'vitest';
import { readHtml } from '../../test/dom';
import { readWeb } from './seed-rows';

type Component = Parameters<AstroContainer['renderToResponse']>[0];
const controls = import.meta.glob<Component>('../components/{ActionLink,TextField}.astro', { import: 'default', eager: true });

const tokenFile = readWeb('src/styles/tokens.css');
const tokens = new Map([...tokenFile.matchAll(/--sh-([\w-]+):\s*([^;]+);/g)].map(([, name, value]) => [name, value]));
const sources = import.meta.glob<string>([
  '../components/**/*.astro', '../layouts/*.astro', '../styles/*.css', '../design/*.astro',
  '../../public/assets/a11y-overrides.css', '../../public/assets/theme/build/app.css',
], { query: '?raw', import: 'default', eager: true });

describe('the shared style tokens', () => {
  it('defines every token referenced by styles, including aliases', () => {
    for (const [path, source] of Object.entries(sources)) {
      for (const [, key] of source.matchAll(/var\(\s*--sh-([\w-]+)\s*[,)]/g)) {
        expect(tokens.has(key), path + ' uses an unknown --sh-' + key).toBe(true);
      }
    }
  });

  it('keeps the documented palette in sync with the CSS', () => {
    const design = readWeb('../DESIGN.md').split('colors:')[1].split('typography:')[0];
    for (const [name, value] of tokens) {
      if (value.startsWith('#')) expect(design).toContain('  ' + name + ': "' + value + '"');
    }
  });

  it('keeps brand colour literals out of component and theme styles', () => {
    const palette = ['navy', 'slate', 'gold', 'coral', 'ink', 'deep-coral'].map(key => tokens.get(key));
    for (const [path, source] of Object.entries(sources)) {
      if (path.endsWith('/tokens.css')) continue;
      // Markup contains original SVG artwork. Only the styles belong to this check.
      const styles = path.endsWith('.astro')
        ? [...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n')
        : source;
      const css = styles.replace(/\/\*[\s\S]*?\*\/|url\([^)]*\)/g, '');
      const literals = css.toLowerCase().match(/#[a-f0-9]{6}\b/g) ?? [];
      expect(literals.filter(value => palette.includes(value)), path).toEqual([]);
    }
  });
});

describe('shared public controls', () => {
  it.each([[undefined, 'button'], ['secondary', 'button-secondary']])('renders a %s action and preserves editor attributes', async (variant, className) => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(controls['../components/ActionLink.astro'], {
      props: { variant, href: '/resources', 'data-cms-field': 'label', 'aria-label': 'View all resources' },
      slots: { default: 'Resources' },
    });
    const link = readHtml(html).querySelector('a');
    if (!link) throw new Error('ActionLink did not render a link.');
    expect(link.className).toBe(className);
    expect(link.getAttribute('href')).toBe('/resources');
    expect(link.dataset.cmsField).toBe('label');
    expect(link.getAttribute('aria-label')).toBe('View all resources');
    expect(link.textContent).toBe('Resources');
  });

  it.each([true, false])('links the label and any validation message to the field (required = %s)', async (required) => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(controls['../components/TextField.astro'], {
      props: { id: 'c-phone', name: 'phone', label: 'Phone', type: 'tel', maxlength: 40, autocomplete: 'tel', required },
    });
    const doc = readHtml(html);
    const input = doc.querySelector<HTMLInputElement>('.sh-field input');
    if (!input) throw new Error('TextField did not render an input.');
    expect(input.labels?.[0].textContent).toContain('Phone');
    expect(input.name).toBe('phone');
    expect(input.type).toBe('tel');
    expect(input.maxLength).toBe(40);
    expect(input.autocomplete).toBe('tel');
    expect(input.required).toBe(required);
    expect(input.getAttribute('aria-describedby')).toBe(required ? 'c-phone-error' : null);
    expect(doc.querySelector('.sh-err[role="alert"]')?.id).toBe(required ? 'c-phone-error' : undefined);
  });
});

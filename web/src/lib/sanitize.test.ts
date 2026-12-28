import { describe, expect, it } from 'vitest';
import { completeUrl, phoneHref, sanitizeArticle, sanitizeRich, sanitizeUrl, toPlainText } from './sanitize';
import { jsonForScript } from './script-json';

describe('sanitizeRich', () => {
  it('keeps a table and its cells', () => {
    const html = '<table><tbody><tr><td><strong>Agency</strong></td><td colspan="2">Overview</td></tr></tbody></table>';
    expect(sanitizeRich(html)).toBe(html);
  });

  it('drops the styling the editor adds to table cells, keeping the table', () => {
    const out = sanitizeRich('<table class="t"><colgroup><col style="width: 75px;"></colgroup><tbody><tr><td style="border: 1px solid black; width: 75px; vertical-align: top;">A</td></tr></tbody></table>');
    expect(out).toContain('<table>');
    expect(out).toContain('A</td>');
    expect(out).not.toContain('border');
    expect(out).not.toContain('colgroup');
  });

  it('stores the first line of a table cell without the paragraph the editor adds', () => {
    const fromEditor = '<table><tbody><tr><td style="border: 1px solid black;"><p><b><strong>Agency</strong></b></p><p>Address</p></td><th><p>Overview</p></th></tr></tbody></table><p>After</p>';
    expect(sanitizeRich(fromEditor)).toBe('<table><tbody><tr><td><b><strong>Agency</strong></b><p>Address</p></td><th>Overview</th></tr></tbody></table><p>After</p>');
  });

  it('leaves an unclosed paragraph in a cell alone rather than reaching past the cell', () => {
    const html = '<table><tbody><tr><td><p>Cell 1</td></tr></tbody></table><p>After</p>';
    expect(sanitizeRich(html)).toBe(html);
    const nested = sanitizeRich('<table><tbody><tr><td><p>One</p></td><td><p>Two</p><p>More</p></td></tr></tbody></table>');
    expect(nested).toBe('<table><tbody><tr><td>One</td><td>Two<p>More</p></td></tr></tbody></table>');
  });

  it('keeps a small cell span and drops anything else', () => {
    expect(sanitizeRich('<table><tr><td colspan="2" rowspan="12">a</td><td colspan="1000" rowspan="x">b</td></tr></table>')).toBe('<table><tr><td colspan="2" rowspan="12">a</td><td>b</td></tr></table>');
  });

  it('keeps centred text and nothing else from a style', () => {
    const out = sanitizeRich('<p style="text-align: center; color: red; position: fixed;">Hi</p>');
    expect(out).toMatch(/^<p style="text-align:\s*center;?">Hi<\/p>$/);
  });

  it('keeps quotes, rules, headings, lists and links', () => {
    const html = '<blockquote>Q</blockquote><hr><h2>H</h2><ul><li>a</li></ul><p><a href="https://example.org/">x</a></p>';
    const out = sanitizeRich(html);
    for (const tag of ['<blockquote>', '<hr', '<h2>', '<ul>', '<li>', '<a href="https://example.org/">']) expect(out).toContain(tag);
  });

  it('removes script, handlers and unsafe link targets', () => {
    const out = sanitizeRich('<p onclick="x()">a<script>alert(1)</script><a href="javascript:alert(1)">b</a><img src=x onerror=y></p>');
    expect(out).not.toMatch(/script|onclick|javascript:|onerror|<img/);
    expect(out).toContain('a');
  });
});

describe('sanitizeUrl and toPlainText', () => {
  it('accepts site paths, web addresses, mail and phone links only', () => {
    expect(sanitizeUrl('tel:+19052942137')).toBe('tel:+19052942137');
    expect(sanitizeUrl('/contact-us')).toBe('/contact-us');
    expect(sanitizeUrl('https://calendly.com/x')).toBe('https://calendly.com/x');
    expect(sanitizeUrl('mailto:info@example.org')).toBe('mailto:info@example.org');
    expect(sanitizeUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeUrl('//evil.example/x')).toBe('');
    expect(sanitizeUrl('/\\evil.example/x')).toBe('');
    expect(sanitizeUrl('/\t/evil.example/x')).toBe('');
    expect(sanitizeUrl('/resources/is-fostering-right-for-you')).toBe('/resources/is-fostering-right-for-you');
    expect(sanitizeUrl('/images/hero photo.jpg')).toBe('/images/hero photo.jpg');
    expect(sanitizeUrl('/\n/evil.example/x')).toBe('');
    expect(sanitizeUrl('data:text/html,x')).toBe('');
  });

  it('flattens markup to text', () => {
    expect(toPlainText('<b>Hello</b>&nbsp;<i>there</i>')).toBe('Hello there');
    expect(toPlainText('a<br/>b <a href="/x" class="y">c</a><!-- d -->')).toBe('a b c');
  });

  it('keeps words that only look like markup', () => {
    expect(toPlainText('Call Sam <sam@example.org> for ages <5 and >12')).toBe('Call Sam <sam@example.org> for ages <5 and >12');
  });

  it.each([
    ['example.org', 'https://example.org'],
    ['www.example.org/a?b=1', 'https://www.example.org/a?b=1'],
    ['info@example.org', 'mailto:info@example.org'],
    ['1-905-555-0100', 'tel:+19055550100'],
    ['Https://Example.org/A', 'https://Example.org/A'],
    ['contact-us', '/contact-us'],
    ['/contact-us', '/contact-us'],
    ['https://example.org', 'https://example.org'],
    ['', ''],
  ])('completes the address %j to %j', (typed, full) => {
    expect(completeUrl(typed)).toBe(full);
  });

  it('dials only text that is one phone number', () => {
    expect(phoneHref('905-555-0100')).toBe('tel:+19055550100');
    for (const text of ['905-555-0100 ext. 5', '905-555-0100 / 289-555-0100', '', 'Call us']) expect(phoneHref(text)).toBe('');
  });

  it('never completes an unsafe address into a usable one', () => {
    for (const bad of ['javascript:alert(1)', '//evil.example', 'data:text/html,x', '/\\evil.example']) expect(sanitizeUrl(completeUrl(bad))).toBe('');
  });
});

describe('jsonForScript', () => {
  it('cannot close the script tag it is written into, and reads back unchanged', () => {
    const value = { title: 'A </script><script>alert(1)</script> job', n: 1 };
    const out = jsonForScript(value);
    expect(out).not.toContain('</script>');
    expect(out).not.toContain('<');
    expect(JSON.parse(out)).toEqual(value);
  });
});

describe('pictures in formatted text', () => {
  const src = '/media/uploads/0f8fad5b-d9cb-469f-a165-70867728950e-600.jpg';
  it('stay in an article, with only their address, size and description', () => {
    const kept = `<p>One</p><figure><img src="${src}" alt="A boat" width="600" height="400"></figure><p>Two</p>`;
    expect(sanitizeArticle(kept)).toBe(kept);
    expect(sanitizeArticle(`<img src="${src}" onerror="alert(1)" style="x" srcset="//evil.example/x 1w" alt="a&quot; onload=&quot;b" width="9e9">`)).not.toMatch(/onerror|style|srcset|evil|9e9|" onload="/);
  });
  it('must be from this site', () => {
    for (const bad of ['https://evil.example/x.jpg', '//evil.example/x.jpg', '/api/admin/logout.jpg', '/media/private/last-jobs.json', '/media/uploads/../private/x.jpg', '/assets/uploads/x.svg', 'data:image/png;base64,x', 'javascript:alert(1)']) {
      expect(sanitizeArticle(`<p>a</p><figure><img src="${bad}" alt="x"></figure>`), bad).toBe('<p>a</p>');
    }
  });
  it('have no place in a section’s text', () => {
    expect(sanitizeRich(`<p>a</p><figure><img src="${src}"></figure>`)).toBe('<p>a</p>');
  });
});

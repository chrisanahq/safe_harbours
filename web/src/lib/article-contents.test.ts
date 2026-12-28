import { describe, expect, it } from 'vitest';
import { headingId, readingMinutes, withContents, withPictures } from './article-contents';

describe('the contents list', () => {
  it('gives each section heading an id, as WordPress made them, and lists them in order', () => {
    const { body, headings } = withContents(
      '<p>Intro</p><h2>What Is a Foster Agency?</h2><p>x</p><h2 style="text-align:center;"><strong>1. Safe Harbours (that’s us)</strong></h2><h3>Not listed</h3>',
    );
    expect(headings).toEqual([
      { id: 'what-is-a-foster-agency', text: 'What Is a Foster Agency?' },
      { id: '1-safe-harbours-thats-us', text: '1. Safe Harbours (that’s us)' },
    ]);
    expect(body).toBe(
      '<p>Intro</p><h2 id="what-is-a-foster-agency">What Is a Foster Agency?</h2><p>x</p><h2 style="text-align:center;" id="1-safe-harbours-thats-us"><strong>1. Safe Harbours (that’s us)</strong></h2><h3>Not listed</h3>',
    );
  });

  it('keeps ids apart when two headings read the same, and reads entities as text', () => {
    const { headings } = withContents('<h2>Costs &amp; pay</h2><h2>Costs &amp; pay</h2><h2> </h2>');
    expect(headings).toEqual([
      { id: 'costs--pay', text: 'Costs & pay' },
      { id: 'costs--pay-2', text: 'Costs & pay' },
    ]);
  });

  it('keeps the id a heading captured from WordPress already has, and gives it no second one', () => {
    const stored = '<h2 id="6-jewish-family--child-services"><strong>6. Jewish Family &amp; Child Services</strong></h2>';
    const { body, headings } = withContents(stored);
    expect(body).toBe(stored);
    expect(headings).toEqual([{ id: '6-jewish-family--child-services', text: '6. Jewish Family & Child Services' }]);
  });

  it('never takes an id the page already uses, such as the skip link’s target', () => {
    expect(withContents('<h2>Content</h2>').headings).toEqual([{ id: 'content-2', text: 'Content' }]);
  });

  it('reads a heading as its words, whatever the formatting inside it', () => {
    expect(withContents('<h2>The 10<sup>th</sup> year</h2><h2>&#160;</h2><h2>Line<br>break</h2>').headings).toEqual([
      { id: 'the-10th-year', text: 'The 10th year' },
      { id: 'line-break', text: 'Line break' },
    ]);
  });

  it('makes ids as WordPress does', () => {
    expect(headingId('Can You End a Foster Placement? – Yes')).toBe('can-you-end-a-foster-placement--yes');
    expect(headingId('1. Safe Harbours (that’s us)')).toBe('1-safe-harbours-thats-us');
  });
});

describe('the reading time', () => {
  it('counts about 200 words a minute, and at least one minute', () => {
    expect(readingMinutes(`<p>${'word '.repeat(1474)}</p>`)).toBe(7);
    expect(readingMinutes('<p>Short.</p>')).toBe(1);
    expect(readingMinutes('')).toBe(1);
  });
});

describe('pictures in an article', () => {
  it('gives each its other sizes, and leaves the text alone', () => {
    const src = '/media/uploads/0f8fad5b-d9cb-469f-a165-70867728950e-600.jpg';
    const html = withPictures(`<p>One</p><figure><img src="${src}" alt="A &quot;boat&quot;" width="600" height="400"></figure><p>Two</p>`);
    expect(html).toContain(`<source type="image/webp" srcset="${src.replace('-600.jpg', '-480.webp')} 480w, ${src.replace('.jpg', '.webp')} 600w"`);
    expect(html).toContain(`<img src="${src}" alt="A &quot;boat&quot;" width="600" height="400" loading="lazy" decoding="async">`);
    expect(html.startsWith('<p>One</p><figure><picture>') && html.endsWith('</picture></figure><p>Two</p>')).toBe(true);
    expect(withPictures('<p>No pictures</p>')).toBe('<p>No pictures</p>');
  });
});

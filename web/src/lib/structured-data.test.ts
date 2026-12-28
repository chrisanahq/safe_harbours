import { describe, expect, it } from 'vitest';
import {
  articleSchema,
  breadcrumbSchema,
  DEFAULT_OG_IMAGE,
  faqPageSchema,
  ORG_ID,
  organizationSchema,
  resolveAbsoluteImage,
} from './structured-data';

describe('resolveAbsoluteImage', () => {
  it('resolves site-relative paths and https URLs, falling back on unsafe or blank values', () => {
    expect(resolveAbsoluteImage('/assets/uploads/2026/02/photo.jpg')).toBe('https://www.safeharbours.ca/assets/uploads/2026/02/photo.jpg');
    expect(resolveAbsoluteImage('/media/uploads/abc-1024.jpg')).toBe('https://www.safeharbours.ca/media/uploads/abc-1024.jpg');
    expect(resolveAbsoluteImage('https://cdn.example.com/img.jpg')).toBe('https://cdn.example.com/img.jpg');
    expect(resolveAbsoluteImage('')).toBe(DEFAULT_OG_IMAGE);
    expect(resolveAbsoluteImage('//evil.example/a.jpg')).toBe(DEFAULT_OG_IMAGE);
    expect(resolveAbsoluteImage('javascript:alert(1)')).toBe(DEFAULT_OG_IMAGE);
  });
});

describe('organizationSchema', () => {
  it('includes canonical @id, legalName, Ontario areaServed, and address', () => {
    const schema = organizationSchema('Ontario treatment foster care.');
    expect(schema['@type']).toBe('Organization');
    expect(schema['@id']).toBe(ORG_ID);
    expect(schema.areaServed).toEqual({ '@type': 'State', name: 'Ontario, Canada' });
    expect((schema.address as Record<string, unknown>).addressLocality).toBe('Hamilton');
  });
});

describe('faqPageSchema', () => {
  it('builds clean FAQPage JSON-LD without stray spaces around inline tags and skips incomplete items', () => {
    const blocks = [
      { kind: 'hero', body: JSON.stringify({ heading: 'About' }) },
      {
        kind: 'faqs',
        body: JSON.stringify({
          heading: 'Questions',
          items: [
            {
              q: 'Who can foster in Ontario?',
              a: '<p>Read our <a href="/contact-us">contact page</a>, or call <strong>905-555-0100</strong>. On the 10<sup>th</sup>.</p><p>SAFE training &amp; checks apply.</p>',
            },
            { q: 'Blank answer?', a: '<p>   </p>' },
            { q: '', a: '<p>Missing question</p>' },
          ],
        }),
      },
    ];
    const schema = faqPageSchema(blocks);
    expect(schema).toEqual({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: [
        {
          '@type': 'Question',
          name: 'Who can foster in Ontario?',
          acceptedAnswer: {
            '@type': 'Answer',
            text: 'Read our contact page, or call 905-555-0100. On the 10th. SAFE training & checks apply.',
          },
        },
      ],
    });
  });

  it('returns null when there are no valid FAQ pairs', () => {
    expect(faqPageSchema([{ kind: 'heading', body: JSON.stringify({ text: 'Hi' }) }])).toBeNull();
    expect(faqPageSchema([{ kind: 'faqs', body: '{bad json' }])).toBeNull();
  });
});

describe('articleSchema', () => {
  it('uses Organization author for Safe Harbours and Person author for named individuals', () => {
    const orgArticle = articleSchema({
      slug: 'foster-guide',
      title: 'Guide to Fostering in Ontario',
      description: 'How fostering works.',
      author: 'Safe Harbours',
      datePublished: '2026-03-03',
      image: '/assets/uploads/2026/02/best.jpg',
      category: 'Getting Started',
      wordCount: 820,
    });
    expect(orgArticle['@type']).toBe('Article');
    expect(orgArticle.author).toEqual({
      '@type': 'Organization',
      '@id': ORG_ID,
      name: 'Safe Harbours',
      url: 'https://www.safeharbours.ca',
    });
    expect(orgArticle.image).toBe('https://www.safeharbours.ca/assets/uploads/2026/02/best.jpg');
    expect(orgArticle.datePublished).toBe('2026-03-03');
    expect(orgArticle.articleSection).toBe('Getting Started');
    expect(orgArticle.wordCount).toBe(820);

    const personArticle = articleSchema({
      slug: 'personal-story',
      title: 'A Story',
      description: '',
      author: 'Jordan Lee',
      datePublished: 'not-a-date',
    });
    expect(personArticle.author).toEqual({ '@type': 'Person', name: 'Jordan Lee' });
    expect(personArticle.datePublished).toBeUndefined();
    expect(personArticle.image).toBe(DEFAULT_OG_IMAGE);
  });
});

describe('breadcrumbSchema', () => {
  it('requires at least two entries and numbers positions sequentially from 1', () => {
    expect(breadcrumbSchema([{ name: 'Home', path: '/' }])).toBeNull();
    const schema = breadcrumbSchema([
      { name: 'Home', path: '/' },
      { name: 'Resources', path: '/resources' },
      { name: 'My Guide', path: '/resources/my-guide' },
    ]);
    expect(schema).toEqual({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://www.safeharbours.ca/' },
        { '@type': 'ListItem', position: 2, name: 'Resources', item: 'https://www.safeharbours.ca/resources' },
        { '@type': 'ListItem', position: 3, name: 'My Guide', item: 'https://www.safeharbours.ca/resources/my-guide' },
      ],
    });
  });
});

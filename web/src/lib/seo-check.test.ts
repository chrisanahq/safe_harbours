import { describe, expect, it } from 'vitest';
import { seededPages } from './seed-rows';
import { evaluateSeo } from './seo-check';

const GOOD_ARTICLE_BODY = `
<p>Becoming a foster parent in Ontario through Safe Harbours gives you 24/7 on-call support, dedicated case management, and trauma-informed training from our Hamilton team.</p>
<h2>How do you become a foster parent in Ontario?</h2>
<p>Families start with an initial call, complete the SAFE home study and PRIDE training over roughly 4 to 6 months, and welcome a child once approved under Ontario Regulation 155/18.</p>
<ul>
  <li>24/7 crisis and on-call support for every foster family</li>
  <li>Dedicated Child and Youth Workers supporting placements</li>
  <li>Monthly financial reimbursement for daily care costs</li>
</ul>
<h2>What ongoing support does Safe Harbours provide?</h2>
<p>Our team visits regularly, coordinates respite care, and works closely with Children's Aid Societies across Ontario. Learn more on our <a href="/become-a-foster-parent">Become a Foster Parent</a> page or review <a href="https://www.ontario.ca/page/foster-care">Ontario's foster care guide</a>.</p>
<blockquote>"Having someone answer the phone at 2 a.m. changed everything for our family."</blockquote>
<h2>Who can apply to foster?</h2>
<p>Single adults, couples, homeowners, and renters over 21 years old can apply. Every applicant completes background checks, reference checks, and first aid certification so children feel safe and supported from day one.</p>
<p>Many prospective families ask whether they can foster while working full time or raising biological children. Safe Harbours reviews each household's schedule, support network, and child care plan so every placement is sustainable for the whole family.</p>
<p>Training continues after approval with workshops on attachment, emotional regulation, cultural connection, and working alongside birth families. Our Hamilton and Golden Horseshoe staff stay connected every week to celebrate progress and problem-solve early.</p>
<img src="/assets/uploads/2026/02/best_foster1.jpg" alt="Foster family reading together in Ontario" />
`;

describe('evaluateSeo', () => {
  it('scores a well-structured Ontario article as good for both Search and AI citation', () => {
    const report = evaluateSeo({
      kind: 'article',
      item: 'become-a-foster-parent-ontario-guide',
      path: '/resources/become-a-foster-parent-ontario-guide',
      title: 'How to Become a Foster Parent in Ontario | Safe Harbours',
      description: 'Learn the steps, training, and 24/7 support available to become a licensed foster parent in Ontario with Safe Harbours.',
      focusPhrase: 'become a foster parent in Ontario',
      article: {
        title: 'How to Become a Foster Parent in Ontario',
        excerpt: 'Learn the steps, training, and 24/7 support available to become a licensed foster parent in Ontario with Safe Harbours.',
        body: GOOD_ARTICLE_BODY,
        heroImage: '/assets/uploads/2026/02/best_foster1.jpg',
        author: 'Safe Harbours',
        date: '2026-03-03',
        category: 'Getting Started',
        related: ['what-is-it-like-to-be-a-foster-parent-guide-for-ontario'],
        indexOrder: 1,
        featured: false,
      },
    });

    expect(report.search.status).toBe('good');
    expect(report.ai.status).toBe('good');
    expect(report.snippet.truncated).toBe(false);
    expect(report.snippet.usingFallbackDesc).toBe(false);
    expect(report.stats.imagesMissingAlt).toBe(0);
    expect(report.stats.internalLinks).toBeGreaterThanOrEqual(2);
    expect(report.stats.externalLinks).toBe(1);
  });

  it('flags truncated WordPress descriptions ("…") and generic fallback descriptions', () => {
    const truncated = evaluateSeo({
      kind: 'page',
      item: 'about-fostering',
      path: '/about-fostering',
      title: 'About Fostering | Safe Harbours',
      description: 'At Safe Harbours, we believe that every child deserves a safe home…',
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'About Fostering', intro: '<p>Treatment foster care in Ontario.</p>' }) }],
    });
    expect(truncated.search.items.find((i) => i.id === 'description')?.status).toBe('bad');
    expect(truncated.snippet.truncated).toBe(true);

    const fallback = evaluateSeo({
      kind: 'page',
      item: 'our-impact',
      path: '/our-impact',
      title: 'Our Impact | Safe Harbours',
      description: '',
      usingFallbackDesc: true,
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Our Impact', intro: '<p>Our outcomes across Ontario.</p>' }) }],
    });
    expect(fallback.search.items.find((i) => i.id === 'description')?.status).toBe('bad');
    expect(fallback.snippet.usingFallbackDesc).toBe(true);
  });

  it('warns against keyword stuffing and duplicate focus phrases', () => {
    const stuffed = Array.from({ length: 12 }, () => 'Foster care Ontario helps with foster care Ontario every day.').join(' ');
    const report = evaluateSeo({
      kind: 'campaign',
      item: 'foster-ontario',
      path: '/foster-ontario',
      title: 'Foster Care Ontario | Safe Harbours',
      description: 'Explore foster care Ontario programs, training, and ongoing caregiver support from Safe Harbours in Hamilton.',
      focusPhrase: 'foster care Ontario',
      duplicateFocusPeers: ['Home'],
      noindex: false,
      blocks: [
        { kind: 'hero', body: JSON.stringify({ heading: 'Foster Care Ontario', intro: `<p>${stuffed}</p>` }) },
      ],
    });
    expect(report.search.items.find((i) => i.id === 'focus-density')?.status).toBe('bad');
    expect(report.search.items.find((i) => i.id === 'focus-duplicate')?.status).toBe('ok');
  });

  it('recognizes FAQ blocks for FAQPage schema and flags missing alt text on content images', () => {
    const report = evaluateSeo({
      kind: 'campaign',
      item: 'spring-info',
      path: '/spring-info',
      title: 'Spring Fostering Information Session | Safe Harbours',
      description: 'Join Safe Harbours in Hamilton, Ontario to learn how treatment foster care works and meet our support team.',
      noindex: false,
      blocks: [
        { kind: 'hero', body: JSON.stringify({ heading: 'Spring Info Night', intro: '<p>Safe Harbours hosts live Q&amp;A sessions in Hamilton, Ontario with our 24/7 support team and foster parents.</p>' }) },
        { kind: 'imageText', body: JSON.stringify({ heading: 'Meet our team', body: '<p>Learn about <a href="/about-fostering">fostering</a>.</p>', img: { jpg: '/assets/uploads/a.jpg' } }) },
        {
          kind: 'faqs',
          body: JSON.stringify({
            heading: 'Common Questions',
            items: [
              { q: 'How long does training take?', a: '<p>PRIDE training takes 9 sessions over a few weeks.</p>' },
              { q: 'Is support available overnight?', a: '<p>Yes, we provide 24/7 on-call support across Ontario.</p>' },
            ],
          }),
        },
      ],
    });
    expect(report.stats.faqCount).toBe(2);
    expect(report.stats.imagesTotal).toBe(1);
    expect(report.stats.imagesMissingAlt).toBe(1);
    expect(report.search.items.find((i) => i.id === 'images')?.status).toBe('bad');
    expect(report.ai.items.find((i) => i.id === 'ai-questions')?.status).toBe('good');
    expect(report.ai.items.find((i) => i.id === 'ai-schema')?.label).toContain('FAQPage');
  });

  it('treats thank-you noindex as intentional and flags hidden campaign pages', () => {
    const thankYou = evaluateSeo({
      kind: 'page',
      item: 'thank-you-fostering',
      path: '/thank-you-fostering',
      title: 'Thank You | Safe Harbours',
      description: 'Thank you for reaching out to Safe Harbours about fostering in Ontario. Our team will follow up soon.',
      noindex: true,
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Thank you', intro: '<p>We received your enquiry in Ontario and will be in touch soon.</p>' }) }],
    });
    expect(thankYou.search.items.find((i) => i.id === 'visibility')?.status).toBe('good');
    expect(thankYou.ai.items.find((i) => i.id === 'ai-crawlers')?.status).toBe('good');

    const hiddenCampaign = evaluateSeo({
      kind: 'campaign',
      item: 'draft-lp',
      path: '/draft-lp',
      title: 'Draft Campaign | Safe Harbours',
      description: 'Draft landing page for Ontario foster care outreach.',
      noindex: true,
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Draft', intro: '<p>Preview copy.</p>' }) }],
    });
    expect(hiddenCampaign.search.items.find((i) => i.id === 'visibility')?.status).toBe('ok');
    expect(hiddenCampaign.ai.items.find((i) => i.id === 'ai-crawlers')?.status).toBe('bad');
  });

  it('flags a job page with no posting date', () => {
    const report = evaluateSeo({
      kind: 'campaign',
      item: 'cyw-role',
      path: '/careers/cyw-role',
      title: 'Child and Youth Worker | Safe Harbours',
      description: 'Apply for a Child and Youth Worker role supporting foster families in Hamilton, Ontario.',
      noindex: false,
      blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: 'Child and Youth Worker', city: 'Hamilton', posted: '' }) }],
    });
    expect(report.ai.items.find((i) => i.id === 'ai-trust')?.status).toBe('bad');
  });

  it('evaluates every real seeded page without throwing', () => {
    const pages = seededPages();
    for (const [key, blocks] of Object.entries(pages)) {
      const report = evaluateSeo({
        kind: 'page',
        item: key,
        path: key === 'home' ? '/' : `/${key}`,
        title: `${key} | Safe Harbours`,
        description: 'Clear description of Safe Harbours treatment foster care in Ontario for prospective families and partners.',
        blocks,
      });
      expect(report.search.total).toBeGreaterThan(0);
      expect(report.ai.total).toBeGreaterThan(0);
    }
  });
});

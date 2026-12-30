import { describe, expect, it } from 'vitest';
import { BLOCK_KINDS, BLOCK_SPECS, type BlockSpec, type FieldSpec } from './blocks';
import { seededPages } from './seed-rows';
import { evaluateSeo, extractFromBlocks } from './seo-check';

const GOOD_ARTICLE_BODY = `
<p>When you become a foster parent in Ontario through Safe Harbours, you receive 24/7 on-call support and trauma-informed training. Our Hamilton case management team guides every family from initial enquiry through placement.</p>
<h2>How do you become a foster parent in Ontario?</h2>
<p>Families start with a friendly phone call with our recruitment team. Next, applicants complete the SAFE home study and PRIDE pre-service training over 4 to 6 months. Every home meets Ontario Regulation 155/18 safety standards before welcoming a child.</p>
<ul>
  <li>24/7 crisis and on-call support for every foster family</li>
  <li>Dedicated Child and Youth Workers supporting daily placements</li>
  <li>Monthly financial reimbursement covering daily care costs</li>
</ul>
<h2>What ongoing support does Safe Harbours provide?</h2>
<p>Our case workers visit regularly and coordinate planned respite care. We work closely with Children's Aid Societies across Hamilton, Halton, and the Golden Horseshoe. Learn more on our <a href="/become-a-foster-parent">Become a Foster Parent</a> page or review <a href="https://www.ontario.ca/page/foster-care">Ontario's foster care guide</a>.</p>
<blockquote>"Having someone answer the phone at 2 a.m. changed everything for our family."</blockquote>
<h2>Who can apply to foster?</h2>
<p>Single adults, couples, homeowners, and renters over 21 years old can apply. Every household completes police record checks, medical forms, and standard first aid certification. You do not need previous parenting experience to provide a steady, caring home.</p>
<p>Many prospective families ask whether they can foster while working full time. Safe Harbours reviews each household's daily routine, local support network, and child care plan. Together we match children whose needs fit your family's rhythm.</p>
<h2>What happens during training and licensing?</h2>
<p>Pre-service PRIDE training runs over 9 practical sessions led by experienced facilitators. You learn about attachment, trauma-informed responses, cultural identity, and working respectfully alongside birth families. Home study visits happen in your own living room at a comfortable pace.</p>
<p>Once licensed, you choose the age group and placement type that suits your home. Some families start with weekend respite care before moving into full-time treatment foster care. Others welcome sibling groups so brothers and sisters stay together in their community.</p>
<h2>How do placements begin?</h2>
<p>Before any child moves in, our team shares everything known about their strengths, routines, school, and health care. Whenever possible, we arrange short transition visits first so the child can meet you and see their bedroom. During the first month, your resource worker checks in several times a week to answer questions early and celebrate progress.</p>
<p>Ongoing workshops continue throughout the year in Hamilton and online. Foster parents also connect with peer mentors who understand the joys and challenges of treatment foster care firsthand. Reaching out for a conversation never commits you to apply — it simply gives you clear answers.</p>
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
      published: true,
      publishedArticleSlugs: ['what-is-it-like-to-be-a-foster-parent-guide-for-ontario'],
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
    expect(report.snippet.usingFallbackDesc).toBe(false);
    expect(report.stats.imagesMissingAlt).toBe(0);
    expect(report.stats.internalLinks).toBeGreaterThanOrEqual(2);
    expect(report.stats.externalLinks).toBe(1);
  });

  it('keeps list and table text in fullText when paragraphs are also present', () => {
    const report = evaluateSeo({
      kind: 'campaign',
      item: 'mixed-list',
      path: '/mixed-list',
      title: 'Ontario Support Details | Safe Harbours',
      description: 'See what ongoing support Safe Harbours offers to foster families in Ontario.',
      focusPhrase: 'Ontario',
      noindex: false,
      published: true,
      blocks: [
        { kind: 'hero', body: JSON.stringify({ heading: 'Support Details', intro: '<p>Welcome.</p><ul><li>Ontario</li><li>24/7 support</li></ul>' }) },
      ],
    });
    expect(report.stats.wordCount).toBe('Support Details Welcome. Ontario 24/7 support'.split(/[\s/]+/).length);
    expect(report.search.items.find((i) => i.id === 'focus-density')?.status).toBe('good');
    expect(report.ai.items.find((i) => i.id === 'ai-facts')?.status).toBe('good');
  });

  it('extracts visible text from every editable kind in BLOCK_SPECS and skips fields hidden by hiddenWhen', () => {
    const specs: Record<string, BlockSpec> = BLOCK_SPECS;
    const fillFields = (fields: FieldSpec[], prefix: string): { data: Record<string, unknown>; markers: string[] } => {
      const data: Record<string, unknown> = {};
      const markers: string[] = [];
      for (const f of fields) {
        // Leave conditionally hiding fields (e.g. contactHero.description) empty in the all-fields pass,
        // then verify hiddenWhen separately below.
        if (fields.some((other) => other.hiddenWhen === f.n)) continue;
        const tag = `mk${prefix}${f.n}`;
        if (f.t === 'plain' || f.t === 'text') {
          data[f.n] = tag;
          markers.push(tag);
        } else if (f.t === 'rich') {
          data[f.n] = `<p>${tag}</p>`;
          markers.push(tag);
        } else if (f.t === 'repeater') {
          const sub = fillFields(f.item ?? [], `${prefix}${f.n}`);
          data[f.n] = [sub.data];
          markers.push(...sub.markers);
        }
      }
      return { data, markers };
    };

    for (const kind of BLOCK_KINDS) {
      if (kind === 'menu' || specs[kind].locked) continue;
      const { data, markers } = fillFields(specs[kind].fields, kind.replace(/[^a-z0-9]/gi, ''));
      const extracted = extractFromBlocks([{ kind, body: JSON.stringify(data) }], { path: '/test' });
      for (const marker of markers) {
        expect(extracted.fullText, `${kind} missed ${marker}`).toContain(marker);
      }
    }

    // ContactHero with populated description hides phone/email/address from evaluation;
    // an empty rich paragraph `<p></p>` keeps contact details visible (matching ContactHero.astro).
    const hiddenContact = extractFromBlocks([{
      kind: 'contactHero',
      body: JSON.stringify({
        heading: 'Contact',
        description: '<p>Visible intro</p>',
        phone: '555-0100',
        email: 'hidden@example.invalid',
        address: '<p>Hidden Ave</p>',
      }),
    }], { path: '/contact-us' });
    expect(hiddenContact.fullText).toContain('Visible intro');
    expect(hiddenContact.fullText).not.toContain('555-0100');
    expect(hiddenContact.fullText).not.toContain('hidden@example.invalid');
    expect(hiddenContact.fullText).not.toContain('Hidden Ave');

    const emptyIntroContact = extractFromBlocks([{
      kind: 'contactHero',
      body: JSON.stringify({
        heading: 'Contact',
        description: '<p></p>',
        phone: '555-0100',
        email: 'visible@example.invalid',
        address: '<p>Visible Ave</p>',
      }),
    }], { path: '/contact-us' });
    expect(emptyIntroContact.fullText).toContain('555-0100');
    expect(emptyIntroContact.fullText).toContain('visible@example.invalid');
    expect(emptyIntroContact.fullText).toContain('Visible Ave');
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

  it('counts multiple textBlock sections as multiple H1s on non-job pages and ignores label-less CTA links', () => {
    const report = evaluateSeo({
      kind: 'campaign',
      item: 'multi-h1',
      path: '/multi-h1',
      title: 'Multi Heading Test | Safe Harbours',
      description: 'Checking multiple H1 headings and CTA links without a button label on a page.',
      noindex: false,
      blocks: [
        { kind: 'hero', body: JSON.stringify({ heading: 'First H1', intro: '<p>Intro.</p>' }) },
        { kind: 'textBlock', body: JSON.stringify({ heading: 'Second H1', body: '<p>More.</p>' }) },
        { kind: 'textBlock', body: JSON.stringify({ heading: 'Third H1', body: '<p>More.</p>' }) },
        { kind: 'cta', body: JSON.stringify({ heading: 'CTA', body: '<p>No label</p>', label: '', href: '/contact-us' }) },
      ],
    });
    expect(report.search.items.find((i) => i.id === 'headings')?.status).toBe('ok');
    expect(report.search.items.find((i) => i.id === 'headings')?.label).toContain('3 H1s');
    expect(report.stats.internalLinks).toBe(0);
  });

  it('treats a contactHero placed after another H1 as a subheading, matching ContactHero.astro', () => {
    const report = evaluateSeo({
      kind: 'page',
      item: 'book-an-appointment',
      path: '/book-an-appointment',
      title: 'Book an Appointment | Safe Harbours',
      description: 'Schedule a foster care call with Safe Harbours in Ontario to ask questions and learn the next steps.',
      blocks: [
        { kind: 'hero', body: JSON.stringify({ heading: 'Book a call', intro: '<p>Fostering in Ontario.</p>' }) },
        { kind: 'contactHero', body: JSON.stringify({ heading: 'Contact Us today', description: '<p>Reach out.</p>' }) },
      ],
    });
    expect(report.search.items.find((i) => i.id === 'headings')?.status).toBe('good');
    expect(report.search.items.find((i) => i.id === 'headings')?.detail).toContain('1 main heading and 1 section heading');
  });

  it('softens policy-prose checks on legal pages while still flagging truncated descriptions', () => {
    const longSentence = 'This policy describes how Safe Harbours collects, uses, retains, protects, and discloses personal information across all agency operations, inquiries, and website interactions in Ontario.';
    const legal = evaluateSeo({
      kind: 'page',
      item: 'terms-conditions',
      path: '/terms-conditions',
      title: 'Terms & Conditions | Safe Harbours',
      description: 'These Terms describe how Safe Harbours operates its website and services across Ontario and…',
      blocks: [
        { kind: 'textBlock', body: JSON.stringify({ heading: 'Terms & Conditions', body: `<p>${Array(12).fill(longSentence).join(' ')}</p>` }) },
      ],
    });
    expect(legal.stats.wordCount).toBeGreaterThan(250);
    expect(legal.search.items.find((i) => i.id === 'description')?.status).toBe('bad');
    expect(legal.search.items.find((i) => i.id === 'headings')).toMatchObject({ status: 'good', label: 'Heading structure optional on policy pages' });
    expect(legal.search.items.find((i) => i.id === 'readability')).toMatchObject({ status: 'good', label: 'Legal wording kept as written' });
    expect(legal.search.items.find((i) => i.id === 'links')).toMatchObject({ status: 'good', label: 'Internal links optional on policy pages' });
    expect(legal.ai.items.find((i) => i.id === 'ai-lead')).toMatchObject({ status: 'good', label: 'Legal policy opening' });
    expect(legal.ai.items.find((i) => i.id === 'ai-facts')).toMatchObject({ status: 'good', label: 'Legal policy text' });
    expect(legal.ai.items.find((i) => i.id === 'ai-scannable')).toMatchObject({ status: 'good', label: 'Policy layout' });
  });

  it('uses word-boundary matching consistently (care does not match Careers) and matches trailing punctuation', () => {
    const falseSub = evaluateSeo({
      kind: 'page',
      item: 'careers',
      path: '/careers',
      title: 'Careers | Safe Harbours',
      description: 'Career coaching and openings at Safe Harbours in Ontario.',
      focusPhrase: 'care',
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Careers', intro: '<p>Careers help families across Ontario.</p>' }) }],
    });
    expect(falseSub.search.items.find((i) => i.id === 'focus-placement')?.status).toBe('bad');
    expect(falseSub.search.items.find((i) => i.id === 'focus-density')?.status).toBe('bad');

    const withQ = evaluateSeo({
      kind: 'page',
      item: 'about-fostering',
      path: '/about-fostering',
      title: 'What is Fostering? | Safe Harbours',
      description: 'Learn what fostering means in Ontario and how Safe Harbours supports foster families.',
      focusPhrase: 'fostering?',
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'What is fostering?', intro: '<p>Fostering is care in Ontario.</p>' }) }],
    });
    expect(withQ.search.items.find((i) => i.id === 'focus-density')?.status).toBe('good');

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
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Foster Care Ontario', intro: `<p>${stuffed}</p>` }) }],
    });
    expect(report.search.items.find((i) => i.id === 'focus-density')?.status).toBe('bad');
    expect(report.search.items.find((i) => i.id === 'focus-duplicate')?.status).toBe('ok');
  });

  it('treats missing image alt text as advisory (ok) rather than turning decorative defaults red', () => {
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
    expect(report.search.items.find((i) => i.id === 'images')?.status).toBe('ok');
    expect(report.ai.items.find((i) => i.id === 'ai-questions')?.status).toBe('good');
    expect(report.ai.items.find((i) => i.id === 'ai-schema')?.label).toContain('FAQPage');
  });

  it('matches real job eligibility (closed + no FAQPage, blank section title H1 fallback, FileDrop mode) and draft-vs-live noindex', () => {
    const closedJob = evaluateSeo({
      kind: 'campaign',
      item: 'cook',
      path: '/careers/cook',
      title: 'Cook | Safe Harbours',
      description: 'Apply to be a cook supporting Safe Harbours homes in Hamilton, Ontario.',
      noindex: false,
      published: true,
      today: '2026-06-01',
      blocks: [
        { kind: 'jobApplication', body: JSON.stringify({ title: 'Cook', city: 'Hamilton', posted: '2026-01-01', closes: '2026-01-02', intro: '<p>Cook meals</p>' }) },
        { kind: 'faqs', body: JSON.stringify({ heading: 'FAQ', items: [{ q: 'Hidden?', a: '<p>Hidden</p>' }] }) },
      ],
    });
    const closedSchema = closedJob.ai.items.find((i) => i.id === 'ai-schema')?.label ?? '';
    expect(closedSchema).not.toContain('JobPosting');
    expect(closedSchema).not.toContain('FAQPage');
    expect(closedJob.ai.items.find((i) => i.id === 'ai-crawlers')?.label).toContain('Closed');

    // Blank job section title falls back to the campaign page title (matching careers/[slug].astro).
    const fallbackH1Job = evaluateSeo({
      kind: 'campaign',
      item: 'cook',
      path: '/careers/cook',
      title: 'Cook',
      description: 'Apply to be a cook supporting Safe Harbours homes in Hamilton, Ontario.',
      noindex: false,
      published: true,
      today: '2026-06-01',
      blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: '', city: 'Hamilton', posted: '2026-05-01', intro: '<p>Cook meals in Hamilton.</p>' }) }],
    });
    expect(fallbackH1Job.search.items.find((i) => i.id === 'headings')?.status).toBe('good');

    // Published hidden page whose draft unticks noindex must not be reported as already live on Google.
    const pendingPublic = evaluateSeo({
      kind: 'campaign',
      item: 'spring',
      path: '/spring',
      title: 'Spring Campaign | Safe Harbours',
      description: 'Spring foster care information session in Hamilton, Ontario.',
      noindex: false,
      liveNoindex: true,
      published: true,
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Spring', intro: '<p>Ontario fostering.</p>' }) }],
    });
    expect(pendingPublic.search.items.find((i) => i.id === 'visibility')?.status).toBe('ok');
    expect(pendingPublic.search.items.find((i) => i.id === 'visibility')?.label).toContain('live site');
    expect(pendingPublic.ai.items.find((i) => i.id === 'ai-crawlers')?.label).toContain('until published');

    // Value cards bold titles and FAQ summaries do not inflate heading counts; Resources only counts real published articles.
    const cardsOnly = evaluateSeo({
      kind: 'campaign',
      item: 'cards',
      path: '/cards',
      title: 'Cards Page | Safe Harbours',
      description: 'Overview of Safe Harbours values for Ontario foster families.',
      noindex: false,
      blocks: [
        { kind: 'hero', body: JSON.stringify({ heading: 'Main Heading', intro: `<p>${'word '.repeat(260)}</p>` }) },
        { kind: 'valueCards', body: JSON.stringify({ heading: '', cards: [{ title: 'How we help', text: '<p>Care</p>' }] }) },
      ],
    });
    expect(cardsOnly.search.items.find((i) => i.id === 'headings')?.status).toBe('ok');

    const emptyResources = evaluateSeo({
      kind: 'page',
      item: 'resources',
      path: '/resources',
      title: 'Resources | Safe Harbours',
      description: 'Guides and articles on foster care in Ontario from Safe Harbours.',
      publishedArticleSlugs: [],
      blocks: [{ kind: 'resources', body: JSON.stringify({ heading: 'Resources', intro: 'Guides for families.' }) }],
    });
    expect(emptyResources.stats.internalLinks).toBe(0);

    const noDescJob = evaluateSeo({
      kind: 'campaign',
      item: 'cyw',
      path: '/careers/cyw',
      title: 'CYW | Safe Harbours',
      description: 'Apply for a CYW role at Safe Harbours in Hamilton, Ontario.',
      noindex: false,
      published: true,
      today: '2026-06-01',
      blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: 'CYW', city: 'Hamilton', posted: '2026-05-01', intro: '' }) }],
    });
    expect(noDescJob.ai.items.find((i) => i.id === 'ai-schema')?.label).not.toContain('JobPosting');
    expect(noDescJob.ai.items.find((i) => i.id === 'ai-trust')?.status).toBe('bad');

    const feedJob = evaluateSeo({
      kind: 'campaign',
      item: 'cyw',
      path: '/careers/cyw',
      title: 'CYW | Safe Harbours',
      description: 'Apply for a CYW role at Safe Harbours in Hamilton, Ontario.',
      noindex: false,
      published: true,
      jobsFromFeed: true,
      today: '2026-06-01',
      blocks: [{ kind: 'jobApplication', body: JSON.stringify({ title: 'CYW', city: 'Hamilton', posted: '2026-05-01', intro: '<p>Support youth</p>' }) }],
    });
    expect(feedJob.ai.items.find((i) => i.id === 'ai-crawlers')?.label).toContain('FileDrop');

    const draft = evaluateSeo({
      kind: 'campaign',
      item: 'new-lp',
      path: '/new-lp',
      title: 'New Landing Page | Safe Harbours',
      description: 'Draft landing page for Ontario foster care outreach.',
      noindex: false,
      published: false,
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'New LP', intro: '<p>Draft copy in Ontario.</p>' }) }],
    });
    expect(draft.search.items.find((i) => i.id === 'visibility')?.label).toContain('Draft');
    expect(draft.ai.items.find((i) => i.id === 'ai-crawlers')?.label).toContain('Draft');
  });

  it('does not count unpublished related articles as live links or give thank-you page breadcrumbs', () => {
    const art = evaluateSeo({
      kind: 'article',
      item: 'my-post',
      path: '/resources/my-post',
      title: 'My Post | Safe Harbours',
      description: 'Clear summary of Ontario foster care supports for new caregivers.',
      published: true,
      publishedArticleSlugs: ['live-one'],
      article: {
        title: 'My Post',
        excerpt: 'Clear summary of Ontario foster care supports for new caregivers.',
        body: '<p>Plain text without inline links.</p>',
        heroImage: '',
        author: 'Safe Harbours',
        date: '2026-03-03',
        category: 'Guides',
        related: ['draft-one', 'unpublished-two'],
        indexOrder: 1,
        featured: false,
      },
    });
    expect(art.stats.internalLinks).toBe(0);

    const thankYou = evaluateSeo({
      kind: 'page',
      item: 'thank-you-fostering',
      path: '/thank-you-fostering',
      title: 'Thank You | Safe Harbours',
      description: 'Thank you for reaching out to Safe Harbours about fostering in Ontario. Our team will follow up soon.',
      noindex: true,
      blocks: [{ kind: 'hero', body: JSON.stringify({ heading: 'Thank you', intro: '<p>We received your enquiry in Ontario and will be in touch soon.</p>' }) }],
    });
    expect(thankYou.ai.items.find((i) => i.id === 'ai-schema')?.label).not.toContain('BreadcrumbList');
    expect(thankYou.search.items.find((i) => i.id === 'visibility')?.status).toBe('good');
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

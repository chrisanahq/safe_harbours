import { describe, expect, it } from 'vitest';
import {
  findDuplicatePhrases,
  getSeoEntry,
  MAX_FOCUS_PHRASE,
  MAX_SEO_DESCRIPTION,
  MAX_SEO_TITLE,
  moveSeoMeta,
  normalizePhrase,
  safeSeoMeta,
  seoKey,
  updateSeoMeta,
} from './seo-meta';

describe('safeSeoMeta', () => {
  it('returns an empty object for blank or unreadable JSON', () => {
    expect(safeSeoMeta(undefined)).toEqual({});
    expect(safeSeoMeta('')).toEqual({});
    expect(safeSeoMeta('{broken')).toEqual({});
    expect(safeSeoMeta('[]')).toEqual({});
  });

  it('cleans HTML tags, enforces caps, and drops title/description on non-page keys', () => {
    const raw = JSON.stringify({
      'page:about-fostering': {
        title: '<b>About Fostering</b> | Safe Harbours',
        description: 'Plain <i>Ontario</i> description.',
        focusPhrase: 'foster care Ontario',
      },
      'campaign:spring': {
        title: 'Should be ignored',
        description: 'Should be ignored',
        focusPhrase: '  spring foster drive  ',
      },
      'article:my-guide': {
        focusPhrase: 'a'.repeat(MAX_FOCUS_PHRASE + 50),
      },
      'invalid:key': { focusPhrase: 'dropped' },
      'page:home': { title: '   ', description: '' },
      'page:menu': { title: 'dropped because menu' },
    });
    const parsed = safeSeoMeta(raw);
    expect(parsed).toEqual({
      'page:about-fostering': {
        title: 'About Fostering | Safe Harbours',
        description: 'Plain Ontario description.',
        focusPhrase: 'foster care Ontario',
      },
      'campaign:spring': {
        focusPhrase: 'spring foster drive',
      },
      'article:my-guide': {
        focusPhrase: 'a'.repeat(MAX_FOCUS_PHRASE),
      },
    });
  });

  it('caps title and description lengths', () => {
    const parsed = safeSeoMeta(JSON.stringify({
      'page:home': {
        title: 't'.repeat(MAX_SEO_TITLE + 20),
        description: 'd'.repeat(MAX_SEO_DESCRIPTION + 20),
      },
    }));
    expect(parsed['page:home'].title?.length).toBe(MAX_SEO_TITLE);
    expect(parsed['page:home'].description?.length).toBe(MAX_SEO_DESCRIPTION);
  });
});

describe('updateSeoMeta', () => {
  it('saves and clears main-page overrides without mutating the input map', () => {
    const start = { 'page:home': { focusPhrase: 'foster care Ontario' } };
    const r1 = updateSeoMeta(start, 'page', 'about-fostering', {
      title: 'About Fostering in Ontario | Safe Harbours',
      description: 'Learn how treatment foster care works in Ontario.',
      focusPhrase: 'about fostering Ontario',
    });
    expect(r1.ok).toBe(true);
    if (!r1.ok) return;
    expect(start).toEqual({ 'page:home': { focusPhrase: 'foster care Ontario' } });
    expect(getSeoEntry(r1.map, 'page', 'about-fostering')).toEqual({
      title: 'About Fostering in Ontario | Safe Harbours',
      description: 'Learn how treatment foster care works in Ontario.',
      focusPhrase: 'about fostering Ontario',
    });

    // Clearing every field removes the entry completely.
    const r2 = updateSeoMeta(r1.map, 'page', 'about-fostering', { title: '', description: '', focusPhrase: '' });
    expect(r2.ok).toBe(true);
    if (r2.ok) expect(r2.map['page:about-fostering']).toBeUndefined();
  });

  it('refuses unknown pages, the menu, and bad slugs', () => {
    expect(updateSeoMeta({}, 'page', 'menu', { title: 'x' }).ok).toBe(false);
    expect(updateSeoMeta({}, 'page', 'not-a-page', { title: 'x' }).ok).toBe(false);
    expect(updateSeoMeta({}, 'article', '../bad', { focusPhrase: 'x' }).ok).toBe(false);
    expect(updateSeoMeta({}, 'campaign', 'UPPER', { focusPhrase: 'x' }).ok).toBe(false);
  });

  it('stores only focusPhrase for campaign pages and articles', () => {
    const r = updateSeoMeta({}, 'article', 'foster-guide', {
      title: 'ignored',
      description: 'ignored',
      focusPhrase: 'foster parent training',
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.entry).toEqual({ focusPhrase: 'foster parent training' });
  });
});

describe('moveSeoMeta', () => {
  it('carries focus phrase to the new slug and reports whether anything changed', () => {
    const start = { 'article:old-slug': { focusPhrase: 'ontario fostering' } };
    const moved = moveSeoMeta(start, 'article', 'old-slug', 'new-slug');
    expect(moved.changed).toBe(true);
    expect(moved.map).toEqual({ 'article:new-slug': { focusPhrase: 'ontario fostering' } });
    expect(moveSeoMeta(start, 'article', 'missing', 'other').changed).toBe(false);
  });
});

describe('duplicate focus phrases', () => {
  it('normalizes case, spaces, smart quotes, and dashes', () => {
    expect(normalizePhrase('  Foster Care’s  Guide — Ontario ')).toBe("foster care's guide - ontario");
  });

  it('flags peers sharing the same focus phrase and ignores unique or blank ones', () => {
    const dups = findDuplicatePhrases([
      { key: seoKey('page', 'home'), label: 'Home', phrase: 'Foster Care Ontario' },
      { key: seoKey('page', 'about-fostering'), label: 'About Fostering', phrase: 'foster  care ontario' },
      { key: seoKey('article', 'unique'), label: 'Unique', phrase: 'treatment foster care' },
      { key: seoKey('page', 'contact-us'), label: 'Contact', phrase: '' },
    ]);
    expect(dups.get('page:home')).toEqual([{ key: 'page:about-fostering', label: 'About Fostering' }]);
    expect(dups.get('page:about-fostering')).toEqual([{ key: 'page:home', label: 'Home' }]);
    expect(dups.has('article:unique')).toBe(false);
    expect(dups.has('page:contact-us')).toBe(false);
  });
});

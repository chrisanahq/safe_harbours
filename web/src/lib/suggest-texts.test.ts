// @vitest-environment jsdom
//
// The marks, and putting new words back in a stored text without touching the rest of it.
import { describe, expect, it } from 'vitest';
import { findRun, leavesOf, markedUp, ownTexts, replaceTexts, tidy } from './suggest-texts';

const leaves = (html: string) => { const d = document.createElement('div'); d.innerHTML = html; return leavesOf(d).map((el) => el.innerHTML); };

describe('the marks', () => {
  it('shows what was taken out and put in, word by word', () => {
    expect(markedUp('At Safe Harbours, we believe that every child deserves a safe home.', 'At Safe Harbours, every child deserves a safe home in Ontario.'))
      .toBe('At Safe Harbours, <del>we believe that</del> every child deserves a safe home <ins>in Ontario</ins>.');
    expect(markedUp('About Fostering', 'About Fostering in Ontario')).toBe('About Fostering <ins>in Ontario</ins>');
    expect(markedUp('', 'New words')).toBe('<ins>New words</ins>');
  });

  it('shows a sentence that has little left of it as a whole, not in scraps', () => {
    const out = markedUp('There are many ways to make a difference in a child’s life today.', 'Foster parents give a safe place to children across Ontario.');
    expect(out.match(/<del>/g)).toHaveLength(1);
    expect(out.match(/<ins>/g)).toHaveLength(1);
  });

  it('gives back exactly the old and the new wording when one half is left out', () => {
    const before = 'We <strong>train you</strong> and <a href="/x">support you</a>,<br>every step of the way &amp; more.';
    const after = 'We <strong>train and support</strong> you. <a href="/x">Support</a> stays,<br>every step of the way &amp; longer.';
    const out = markedUp(before, after);
    const without = (tag: string) => tidy(out.replace(new RegExp(`<${tag}>.*?</${tag}>`, 'g'), '').replace(/<\/?(?:ins|del)>/g, ''));
    const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, '');
    expect(words(without('ins'))).toBe(words(tidy(before)));
    expect(words(without('del'))).toBe(words(tidy(after)));
  });

  it('never lets text become markup', () => {
    expect(markedUp('a &lt;b&gt; c', 'a &lt;img src=x onerror=1&gt; c')).not.toContain('<img');
  });

  it('tells a screen reader what each mark is', () => {
    expect(markedUp('one two three four', 'one two three five', true)).toContain('<del><span class="vh">removed: </span>four</del>');
  });
});

describe('the texts of a formatted box', () => {
  const body = '<h2>Who?</h2><p style="text-align:center;">First <b>one</b>.</p><ul><li>Item</li><li>Outer<ul><li>Inner</li></ul></li></ul><table><tbody><tr><td><p>Cell</p></td></tr></tbody></table><blockquote><p>Said.</p></blockquote><p>Last.</p>';

  it('are its paragraphs, headings and list items; tables and quotes are left alone', () => {
    expect(leaves(body)).toEqual(['Who?', 'First <b>one</b>.', 'Item', 'Inner', 'Last.']);
  });

  it('are found again wherever they are now, but never guessed', () => {
    const div = document.createElement('div');
    div.innerHTML = '<p>Same</p><p>Other</p><p>Same</p>';
    expect(findRun(leavesOf(div), 2, ['Same'], 3)).toBe(2);
    expect(findRun(leavesOf(div), 0, ['Same'], 3)).toBe(0);
    expect(findRun(leavesOf(div), 1, ['Same'], 3)).toBe(-1); // it could be either
    expect(findRun(leavesOf(div), 0, ['Other'], 2)).toBe(1); // a paragraph was added above it
    expect(findRun(leavesOf(div), 2, ['Other'], 4)).toBe(1); // or one was taken away
    expect(findRun(leavesOf(div), 0, ['Other'], 3)).toBe(-1); // nothing came or went, so this is another one
    expect(findRun(leavesOf(div), 0, ['Gone'], 3)).toBe(-1);
  });

  it('leave a paragraph with a picture in it alone', () => {
    expect(leaves('<p>Our team <img src="/media/uploads/team.jpg" alt="Team"> welcomes you.</p><p>Hello.</p>')).toEqual(['Hello.']);
  });

  it('change one at a time: everything else stays exactly as it was', () => {
    const changed = replaceTexts(body, { leaf: 1, count: 9 }, ['First <strong>one</strong>.'], ['A <strong>new</strong> one.']);
    expect(changed).toBe(body.replace('First <b>one</b>.', 'A <strong>new</strong> one.'));
    expect(replaceTexts(changed ?? '', { leaf: 1, count: 9 }, ['A <strong>new</strong> one.'], ['First <b>one</b>.'])).toBe(body);
    expect(replaceTexts(body, { leaf: 1, count: 9 }, ['Not there'], ['x'])).toBeNull();
  });

  it('may become several paragraphs, and go back to one', () => {
    const two = replaceTexts('<p>A</p><p>B</p>', { leaf: 0, count: 9 }, ['A'], ['One', 'Two']);
    expect(two).toBe('<p>One</p><p>Two</p><p>B</p>');
    expect(replaceTexts(two ?? '', { leaf: 0, count: 9 }, ['One', 'Two'], ['A'])).toBe('<p>A</p><p>B</p>');
  });

  it('keep a link opening in a new tab', () => {
    expect(replaceTexts('<p>See <a href="/x" target="_blank" rel="noopener">this</a></p>', { leaf: 0, count: 9 }, ['See <a href="/x">this</a>'], ['Read <a href="/x">this one</a>']))
      .toBe('<p>Read <a href="/x" target="_blank" rel="noopener">this one</a></p>');
  });

  it('read the same however the box writes its tags', () => {
    expect(tidy('<span style="white-space: pre-wrap;">One </span><b><strong style="white-space: pre-wrap;">two</strong></b>')).toBe('One <strong>two</strong>');
    expect(tidy('One<br>\n two')).toBe('One<br>two');
    expect(tidy('<a href="/x"><strong>a</strong> b</a>')).toBe('<a href="/x"><strong>a</strong> b</a>');
  });

  it('in someone’s own words are one text for a heading, any number for a paragraph', () => {
    expect(ownTexts('<p>One</p><p><br></p><p>Two</p>', false)).toEqual(['One', 'Two']);
    expect(ownTexts('<p>One</p><p>Two</p>', true)).toEqual(['One Two']);
    expect(ownTexts('<p><br></p>', false)).toEqual([]);
    expect(ownTexts('<p>Thanks.</p><blockquote>We have evening <b>times</b>.</blockquote>', false)).toEqual(['Thanks.', 'We have evening <strong>times</strong>.']);
  });
});

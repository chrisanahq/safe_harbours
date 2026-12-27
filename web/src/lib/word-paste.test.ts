// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { convertWordLists, hasWordList } from './word-paste';

// The shape desktop Word puts on the clipboard for a list.
const item = (marker: string, text: string, level = 1) =>
  `<p class=MsoListParagraphCxSpMiddle style='text-indent:-.25in;mso-list:l0 level${level} lfo1'><![if !supportLists]><span style='font-family:Symbol'><span style='mso-list:Ignore'>${marker}<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp;&nbsp; </span></span></span><![endif]>${text}</p>`;

function convert(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  convertWordLists(doc);
  return [...doc.body.children].map((el) => `${el.localName}:${el.localName === 'p' ? el.textContent : [...el.children].map((li) => li.textContent.trim()).join('|')}`).join(' ');
}

describe('lists pasted from Word', () => {
  it('become real lists, bulleted or numbered, with the typed marker gone', () => {
    expect(convert(`<p>Before</p>${item('·', 'One')}${item('·', 'Two')}<p>Between</p>${item('1.', 'First')}${item('2.', 'Second')}`)).toBe('p:Before ul:One|Two p:Between ol:First|Second');
  });

  it('keep bold text and links inside an item', () => {
    const doc = new DOMParser().parseFromString(item('·', '<b>Bold</b> and <a href="/x">link</a>'), 'text/html');
    convertWordLists(doc);
    expect(doc.querySelector('ul > li > b')?.textContent).toBe('Bold');
    expect(doc.querySelector('ul > li > a')?.getAttribute('href')).toBe('/x');
  });

  it('leave everything that is not a Word list alone', () => {
    expect(hasWordList('<ul><li>One</li></ul><p style="mso-margin-top-alt:auto">x</p>')).toBe(false);
    expect(convert('<ul><li>One</li></ul><p>Two</p>')).toBe('ul:One p:Two');
  });
});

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

  const body = (html: string) => {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    convertWordLists(doc);
    return doc.body.innerHTML.replace(/<!--.*?-->/g, ''); // Word's conditional comments, which the text box skips
  };

  it('keep their numbers when other text comes between the steps', () => {
    expect(body(`${item('1.', 'Call')}<p>We answer.</p>${item('2.', 'Meet')}<p>Here.</p>${item('3.', 'Apply')}`))
      .toBe('<ol><li>Call</li></ol><p>We answer.</p><ol start="2"><li>Meet</li></ol><p>Here.</p><ol start="3"><li>Apply</li></ol>');
  });

  it('put sub-items inside their step, so the steps still count on', () => {
    expect(body(`${item('1.', 'Apply')}${item('·', 'Form', 2)}${item('(a)', 'References', 3)}${item('2.', 'Meet us')}`))
      .toBe('<ol><li>Apply<ul><li>Form<ol><li>References</li></ol></li></ul></li><li>Meet us</li></ol>');
  });

  it('count sub-steps numbered 2.1, 2.2 from one', () => {
    expect(body(`${item('1.', 'Apply')}${item('2.', 'Meet')}${item('2.1.', 'At home', 2)}${item('2.2', 'At the office', 2)}<p>Then</p>${item('2.3', 'By phone', 2)}`))
      .toBe('<ol><li>Apply</li><li>Meet<ol><li>At home</li><li>At the office</li></ol></li></ol><p>Then</p><ol start="3"><li>By phone</li></ol>');
  });

  it('leave a numbered heading a heading, with its number', () => {
    expect(body(item('1.', 'Purpose').replace(/^<p/, '<h1').replace(/<\/p>$/, '</h1>')).replace(/ style="[^"]*"| class="[^"]*"/g, '')).toBe('<h1>1. Purpose</h1>');
  });

  it('leave a paragraph whose numbering was switched off alone', () => {
    expect(hasWordList('<p style="mso-list:none">x</p>')).toBe(false);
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

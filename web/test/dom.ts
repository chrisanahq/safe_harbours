// Shared jsdom HTML reader for Node-environment SSR integration tests.
// @ts-expect-error -- jsdom comes without types
import { JSDOM } from 'jsdom';

/** Parse rendered HTML into a DOM Document in Node tests. */
export const readHtml = (html: string): Document =>
  new (JSDOM as new (html: string) => { window: { document: Document } })(html).window.document;

/** Open rendered HTML as a page whose own inline scripts run. `setUp` gets the window before they do. */
export const openPage = (html: string, setUp: (window: Window & typeof globalThis) => void): Window & typeof globalThis =>
  new (JSDOM as new (html: string, options: object) => { window: Window & typeof globalThis })(html, {
    runScripts: 'dangerously', pretendToBeVisual: true, url: 'https://x.example/', beforeParse: setUp,
  }).window;

// Shared jsdom HTML reader for Node-environment SSR integration tests.
// @ts-expect-error -- jsdom comes without types
import { JSDOM } from 'jsdom';

/** Parse rendered HTML into a DOM Document in Node tests. */
export const readHtml = (html: string): Document =>
  new (JSDOM as new (html: string) => { window: { document: Document } })(html).window.document;

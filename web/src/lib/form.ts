// Reading and validating what the site's public forms send (api/contact, api/subscribe).
import { phoneDigits } from './sanitize';

/**
 * One text field from a submitted form: trimmed and cut to `max` characters.
 * Anything that is not text (a number, a list, null) reads as empty, so a
 * hand-built request cannot crash the handler or send an unbounded value on.
 */
export function textField(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/** The same, kept to one line: for a value that goes into an email subject. */
export function oneLine(value: unknown, max: number): string {
  return typeof value === 'string' ? textField(value.replace(/[\r\n\t]+/g, ' '), max) : '';
}

/**
 * True if the value contains a complete 10-digit number, in ANY formatting.
 * Validate by digit count, not by a specific separator layout: the client
 * (public/assets/forms.js) formats phones as "(416) 555-1234", and a
 * layout-specific check here once rejected every real submission. Digit count
 * matches what forms.js itself validates.
 */
export function isValidPhone(value: string): boolean {
  return phoneDigits(value).length === 10;
}

/**
 * Email validation pattern. This is the WHATWG / HTML5 `<input type="email">`
 * spec pattern - strict enough to catch real typos (missing @, bad domain,
 * spaces) without rejecting valid-but-unusual addresses.
 */
export const EMAIL_PATTERN =
  /^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

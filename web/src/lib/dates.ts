// Dates as the organisation sees them. The Worker's clock is UTC; the office is
// in Ontario, so "today" is worked out in its time zone.
export const ORG_TZ = 'America/Toronto';

/** The office's offset from UTC on a day (YYYY-MM-DD), late in the day: "-05:00", or "-04:00" in summer. */
export function orgUtcOffset(day: string): string {
  const name = new Intl.DateTimeFormat('en-US', { timeZone: ORG_TZ, timeZoneName: 'longOffset' })
    .formatToParts(new Date(`${day}T23:00:00Z`))
    .find((p) => p.type === 'timeZoneName')?.value;
  // "GMT-05:00"; Ontario is never on UTC itself.
  const m = /^GMT([+-]\d{2}:\d{2})$/.exec(name ?? '');
  return m ? m[1] : '+00:00';
}

// Swedish writes a date and time as YYYY-MM-DD HH:MM, which is what is wanted here.
const orgClock = new Intl.DateTimeFormat('sv-SE', { timeZone: ORG_TZ, dateStyle: 'short', timeStyle: 'short' });

/** The moment it is `time` (HH:MM) at the office on `day` (YYYY-MM-DD), or null when that is no day or time. */
export function orgMoment(day: string, time: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return null;
  const [summer, winter] = ['-04:00', '-05:00'].map((offset) => new Date(`${day}T${time}:00${offset}`));
  if (Number.isNaN(winter.getTime())) return null;
  if (orgClock.format(summer) === `${day} ${time}`) return summer;
  // In winter; or in the hour the clocks skip in March, when it is an hour later on the clock.
  return orgClock.format(winter).startsWith(day) ? winter : null;
}

/** A moment as the office's clock and calendar show it: day YYYY-MM-DD, time HH:MM. */
export function orgDayAndTime(at: Date): { day: string; time: string } {
  const [day, time] = orgClock.format(at).split(' ');
  return { day, time };
}

/** A moment in words, in Ontario time: "Tuesday, January 5 at 9:00 a.m.", or without the weekday. */
export const orgWords = (at: Date, { weekday = true } = {}): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: ORG_TZ, ...(weekday && { weekday: 'long' }), month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(at);

/** A date's UTC day as YYYY-MM-DD (how articles store their dates), or '' for an invalid date. */
export function isoDate(d: Date): string {
  return Number.isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

/** Today's date there, as YYYY-MM-DD. */
export function todayInOrg(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: ORG_TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

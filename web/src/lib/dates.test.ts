import { describe, expect, it } from 'vitest';
import { isoDate, orgDayAndTime, orgMoment, orgUtcOffset, orgWords, todayInOrg } from './dates';

describe('dates as the organisation sees them', () => {
  it('writes a date as its UTC day, and an invalid date as nothing', () => {
    expect(isoDate(new Date('2026-03-03T23:30:00Z'))).toBe('2026-03-03');
    expect(isoDate(new Date('not a date'))).toBe('');
  });

  it('takes today in Ontario, not in UTC', () => {
    // 9:30 in the evening in Ontario on 1 July is already 2 July in UTC.
    expect(todayInOrg(new Date('2026-07-02T01:30:00Z'))).toBe('2026-07-01');
    expect(todayInOrg(new Date('2026-01-15T16:00:00Z'))).toBe('2026-01-15');
  });

  it('knows the office’s offset from UTC, summer and winter', () => {
    expect(orgUtcOffset('2026-12-31')).toBe('-05:00');
    expect(orgUtcOffset('2026-07-01')).toBe('-04:00');
  });

  it.each([
    ['2027-01-05', '09:00', '2027-01-05T14:00:00.000Z'],
    ['2027-07-05', '09:00', '2027-07-05T13:00:00.000Z'],
    ['2027-01-05', '00:00', '2027-01-05T05:00:00.000Z'],
    ['2027-12-31', '23:30', '2028-01-01T04:30:00.000Z'],
    // The clocks go forward at 2:00 on 14 March 2027, and back at 2:00 on 7 November.
    ['2027-03-14', '01:30', '2027-03-14T06:30:00.000Z'],
    ['2027-03-14', '03:00', '2027-03-14T07:00:00.000Z'],
    ['2027-11-07', '00:30', '2027-11-07T04:30:00.000Z'],
    ['2027-11-07', '02:00', '2027-11-07T07:00:00.000Z'],
  ])('knows the moment it is %s %s at the office', (day, time, moment) => {
    expect(orgMoment(day, time)?.toISOString()).toBe(moment);
    expect(orgDayAndTime(new Date(moment))).toEqual({ day, time });
  });

  it('takes the first of an hour that comes twice, and an hour later for one that is skipped', () => {
    expect(orgMoment('2027-11-07', '01:30')?.toISOString()).toBe('2027-11-07T05:30:00.000Z');
    expect(orgWords(orgMoment('2027-03-14', '02:30') ?? new Date(0))).toBe('Sunday, March 14 at 3:30 a.m.');
  });

  it('refuses what is no day or time', () => {
    for (const [day, time] of [['', ''], ['2027-02-30', '09:00'], ['2027-13-01', '09:00'], ['2027-01-05', '24:00'], ['2027-01-05', '9:00'], ['5 January', '09:00']]) expect(orgMoment(day, time)).toBeNull();
  });
});

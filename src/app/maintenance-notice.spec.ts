import { describe, expect, it } from 'vitest';
import { noticeTitle } from './maintenance-notice';

const FROM = Date.parse('2026-12-22T13:00:00Z');
const UNTIL = Date.parse('2026-12-22T14:00:00Z');
const n = (over: object) => ({ message: 'm', from: FROM, until: UNTIL, block: false, active: false, ...over });
const time = (t: number) => new Date(t).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });

describe('noticeTitle', () => {
  it('announces a planned window with its range, or its start alone', () => {
    expect(noticeTitle(n({}), time)).toBe('Maintenance planned: 22 Dec 2026, 13:00 – 22 Dec 2026, 14:00.');
    expect(noticeTitle(n({ until: null }), time)).toBe('Maintenance planned: 22 Dec 2026, 13:00.');
  });
  it('says maintenance is running, until when if known', () => {
    expect(noticeTitle(n({ active: true }), time)).toBe('Maintenance in progress until 22 Dec 2026, 14:00.');
    expect(noticeTitle(n({ active: true, until: null }), time)).toBe('Maintenance in progress.');
  });
});

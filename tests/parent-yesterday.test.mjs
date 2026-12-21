// Tests for the Parent tab's "Yesterday" summary (school.js, data from 0039's day_summary).
// Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { yesterdayParts, yesterdayTotal } from '../school.js';

test('closed and open questions with right answers, grade and minutes', () => {
  assert.deepEqual(
    yesterdayParts({ day: '2026-12-20', closed: 25, closed_right: 20, open: 2, open_grade: 85, seconds: 656 }),
    ['25 closed questions (20 right)', '2 open questions (avg 85)', '11 min']);
});

test('singular, nothing right to show, under a minute', () => {
  assert.deepEqual(
    yesterdayParts({ day: '2026-12-20', closed: 1, closed_right: 0, open: 0, open_grade: null, seconds: 40 }),
    ['1 closed question (0 right)', '0 open questions', 'under 1 min']);
  assert.deepEqual(
    yesterdayParts({ day: '2026-12-20', closed: 0, closed_right: 0, open: 1, open_grade: null, seconds: 0 }),
    ['0 closed questions', '1 open question', '0 min']);
});

test('no yesterday from an older database: no line', () => {
  assert.equal(yesterdayParts(undefined), null);
  assert.equal(yesterdayTotal([{ name: 'x' }]), null);
});

test('the total adds up every path', () => {
  assert.deepEqual(yesterdayTotal([
    { yesterday: { day: '2026-12-20', closed: 25, closed_right: 20, open: 0, seconds: 656 } },
    { yesterday: { day: '2026-12-20', closed: 7, closed_right: 5, open: 1, seconds: 87 } },
  ]), { day: '2026-12-20', closed: 32, closed_right: 25, open: 1, seconds: 743 });
});

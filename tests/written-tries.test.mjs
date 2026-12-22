// Tests for the Parent tab's written answers that ran out of tries (school.js, data from 0048's
// learn_written_stuck). Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stuckText } from '../school.js';

test('out of tries with a grade: how many tries and the last grade', () => {
  assert.equal(stuckText({ checks: 3, grade: 60, verdict: 'partial' }), '3 of 3 tries used \u00b7 last grade 60/100');
});

test('out of tries with no grade says why, never "null"', () => {
  assert.equal(stuckText({ checks: 3, grade: null, verdict: 'unreadable' }), '3 of 3 tries used \u00b7 photo not readable');
  assert.equal(stuckText({ checks: 6, grade: null, verdict: 'needs_review' }), '6 of 6 tries used \u00b7 not checked for sure');
  assert.equal(stuckText({ checks: 3, grade: null, verdict: null }), '3 of 3 tries used \u00b7 no grade');
});

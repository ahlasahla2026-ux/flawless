import test from 'node:test';
import assert from 'node:assert/strict';

// school.js imports ui.js, which needs a page; give it the little it touches.
globalThis.document = globalThis.document || { getElementById: () => null, createElement: () => ({}) };
const { archiveLines, gradeCompare, testOver } = await import('../school.js');

test('a path leaves the cards once its test day comes', () => {
  assert.equal(testOver({ test: { days_left: 1 } }), false);
  assert.equal(testOver({ test: { days_left: 0 } }), true);
  assert.equal(testOver({ test: { days_left: -3 } }), true);
  assert.equal(testOver({ test: null }), false);
  assert.equal(testOver({}), false);
});

const row = {
  id: 1, name: 'History: World War I', test_date: '2026-12-22', today: false,
  snapshot: {
    test: { readiness: { number: 70 }, past_days: 4, skipped: [{ kind: 'daily', answers: 5, need: 10 }] },
    seconds: 5400, days: 3,
    attempts: [{ kind: 'practice', grade: 96 }, { kind: 'practice', grade: 88 }, { kind: 'simulation', grade: 81 },
      { kind: 'practice', grade: null }],
    written: { checked: 2, avg: 91 }, answers: 120, chat: { messages: 14 },
  },
  real_grade: null,
};

test('past test lines: readiness, effort, time, practice tests, written, chat', () => {
  const lines = archiveLines(row);
  assert.equal(lines[0], 'Readiness 70 · Effort 88 · 1 h 30 min on 3 days');
  assert.equal(lines[1], 'Practice tests: 96, 88 · Simulations: 81');
  assert.equal(lines[2], '2 written answers checked, avg 91 · 120 practice questions · \uD83D\uDCAC 14 chat messages');
});

test('past test lines with nothing done', () => {
  const lines = archiveLines({ snapshot: { test: { readiness: { number: 10 } } } });
  assert.deepEqual(lines, ['Readiness 10 · Effort – · no time logged', 'No practice test or simulation handed in']);
});

test('real grade against readiness', () => {
  assert.equal(gradeCompare(row), '');
  assert.equal(gradeCompare({ ...row, real_grade: 92 }), 'Real grade 92 · readiness was 70 (+22)');
  assert.equal(gradeCompare({ ...row, real_grade: 60 }), 'Real grade 60 · readiness was 70 (-10)');
  assert.equal(gradeCompare({ real_grade: 80, snapshot: {} }), 'Real grade 80');
});

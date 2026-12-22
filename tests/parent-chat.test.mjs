import test from 'node:test';
import assert from 'node:assert/strict';

// school.js imports ui.js, which needs a page; give it the little it touches.
globalThis.document = globalThis.document || { getElementById: () => null, createElement: () => ({}) };
const { chatLines } = await import('../school.js');

test('parent tab chat lines: today, last 7 days, last time and topics', () => {
  const st = {
    path_id: 'p', path: 'History', last_at: '2026-12-22T19:40:00Z', topics: ['חוקי נירנברג', 'ליל הבדולח'],
    today: { messages: 14, questions: 2, answers: 11, right: 7, partly: 3, wrong: 1, minutes: 25 },
    week: { messages: 30, questions: 5, answers: 24, right: 15, partly: 6, wrong: 3, minutes: 70, days: 3 },
  };
  const lines = chatLines(st);
  assert.equal(lines.length, 3);
  assert.match(lines[0], /Chat today: 11 practice answers \(7 ✓ · 3 partly · 1 ✗\) · 2 questions asked · 25 min/);
  assert.match(lines[1], /Last 7 days: 24 practice answers .* 70 min on 3 days/);
  assert.match(lines[2], /topics: חוקי נירנברג, ליל הבדולח/);
});

test('parent tab chat lines: nothing this week, nothing shown; questions only', () => {
  assert.deepEqual(chatLines(null), []);
  assert.deepEqual(chatLines({ week: { messages: 0 } }), []);
  const lines = chatLines({ today: { messages: 0 }, week: { messages: 1, questions: 1, answers: 0, minutes: 1, days: 1 }, topics: [] });
  assert.deepEqual(lines, ['\uD83D\uDCAC Last 7 days: 1 question asked · 1 min']);
});

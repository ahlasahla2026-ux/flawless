// Tests for the parents' notification when an open question is checked (0040,
// supabase/functions/check-written/alert.ts). Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alertText, studentFirstName } from '../supabase/functions/check-written/alert.ts';

const RLM = '\u200F';
const base = { work_id: 12, checks: 1, grade: 85, student: { name: 'Alex Example', email: 'a@example.com' },
  path: 'History: Nazi Germany 1933–1938', lesson: 'היחס ליהודים 1933–1939', parents: ['p1'] };

test('first check: name, path, grade and lesson; opens the Parent tab', () => {
  const t = alertText(base);
  assert.equal(t.title, '\uD83D\uDCDD שאלה פתוחה של Alex נבדקה');
  assert.deepEqual(t.body.split('\n'), [`${RLM}History: Nazi Germany 1933–1938 · ציון 85/100`, `${RLM}היחס ליהודים 1933–1939`]);
  assert.equal(t.tag, 'written-12');
  assert.equal(t.url, '/?go=parent');
});

test('a later check says which try, and keeps the same tag', () => {
  const t = alertText({ ...base, checks: 2, grade: 92 });
  assert.match(t.body, /ציון 92\/100 · ניסיון 2/);
  assert.equal(t.tag, 'written-12');
});

test('no lesson, no name: still a clear message', () => {
  const t = alertText({ ...base, lesson: null, student: { name: '', email: 'kid@example.com' } });
  assert.equal(t.body.split('\n').length, 1);
  assert.equal(studentFirstName({ ...base, student: { name: '', email: 'kid@example.com' } }), 'kid');
  assert.equal(studentFirstName({ ...base, student: null }), 'התלמיד');
});

test('the last try: says the tries ran out and that more can be given on the Parent tab', () => {
  const t = alertText({ ...base, checks: 3, grade: 60, limit_reached: true, tries: 3, path: 'Math', lesson: 'מקבילית' });
  assert.equal(t.title, '\uD83D\uDCDD לAlex נגמרו הניסיונות בשאלה פתוחה');
  assert.deepEqual(t.body.split('\n'), [`${RLM}Math · ציון 60/100 · 3 מתוך 3 ניסיונות`, `${RLM}מקבילית`,
    `${RLM}אפשר לתת עוד 3 ניסיונות בלשונית ההורים`]);
  assert.equal(t.tag, 'written-12');
  assert.equal(t.url, '/?go=parent');
});

test('the last try with no grade says why', () => {
  const t = alertText({ ...base, checks: 6, grade: null, verdict: 'needs_review', limit_reached: true, tries: 6, lesson: null });
  assert.match(t.body, /לא נבדקה בוודאות · 6 מתוך 6 ניסיונות/);
  assert.doesNotMatch(t.body, /null/);
});

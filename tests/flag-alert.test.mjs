import test from 'node:test';
import assert from 'node:assert/strict';
import { flagAlertText, plain } from '../supabase/functions/flag-alert/text.ts';

const base = { flag_id: 12, path: 'Math: 9th grade', question: 'מהי נקודת החיתוך של $f(x) = 3(x − 2)² − 7$ עם ציר $y$?',
  student: { name: 'Yoav W', email: 'y@x.com' }, parents: ['a'] };

test('flag alert: who marked it, the path and the question, opening the Parent tab', () => {
  const t = flagAlertText(base);
  assert.equal(t.title, '\uD83D\uDEA9 Yoav סימן/ה שאלה שלא במבחן');
  assert.match(t.body, /Math: 9th grade · מהי נקודת החיתוך של f\(x\) = 3\(x − 2\)² − 7/);
  assert.match(t.body, /אפשר להחזיר אותה בלשונית ההורים/);
  assert.equal(t.url, '/?go=parent');
  assert.equal(t.tag, 'flag-12');
});

test('flag alert: a long question is cut; a name from the email when there is none', () => {
  assert.equal(plain('א'.repeat(100), 10).length, 10);
  assert.ok(plain('א'.repeat(100), 10).endsWith('\u2026'));
  const t = flagAlertText({ ...base, student: { name: '', email: 'yoav@x.com' }, question: null });
  assert.equal(t.title, '\uD83D\uDEA9 yoav סימן/ה שאלה שלא במבחן');
});

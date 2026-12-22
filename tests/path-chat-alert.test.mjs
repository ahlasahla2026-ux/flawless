import test from 'node:test';
import assert from 'node:assert/strict';
import { chatAlertText, timeIn } from '../supabase/functions/path-ask/alert.ts';

const base = { usage_id: 7, path_id: 'p1', asked_at: '2026-12-22T20:05:00Z', path: 'History: Nazi Germany 1933–1938',
  student: { name: 'Jordan W', email: 'j@x.com' }, parents: ['a'] };

test('chat alert: a practice conversation, in Hebrew, opening the Parent tab', () => {
  const t = chatAlertText({ ...base, mode: 'tutor' });
  assert.equal(t.title, '\uD83D\uDCAC נפתח תרגול בשיחה של Jordan');
  assert.match(t.body, /History: Nazi Germany 1933–1938 · 22:05/);
  assert.match(t.body, /הסיכום בלשונית ההורים/);
  assert.equal(t.url, '/?go=parent');
  assert.equal(t.tag, 'path-chat-p1-Jordan');
});

test('chat alert: a plain question; a name from the email when there is none', () => {
  const t = chatAlertText({ ...base, mode: 'ask', student: { name: '', email: 'yoav@x.com' } });
  assert.equal(t.title, '\uD83D\uDCAC נפתחה שיחה בצ\'אט של yoav');
  assert.equal(timeIn('2026-12-22T21:59:00Z'), '23:59');
});

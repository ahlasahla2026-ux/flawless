import test from 'node:test';
import assert from 'node:assert/strict';

// errors.js imports ui.js, which needs a page; give it the little it touches.
globalThis.document = globalThis.document || { getElementById: () => null, createElement: () => ({}) };
const { clean, callName, watchedCall, busyText } = await import('../errors.js');
const { errorAlertText } = await import('../supabase/functions/notify-error/text.ts');

test('error text loses keys, tokens and query strings', () => {
  assert.equal(clean('GET https://x.supabase.co/storage/v1/object/sign/path-files/a.pdf?token=abc.def failed'),
    'GET https://x.supabase.co/storage/v1/object/sign/path-files/a.pdf failed');
  assert.equal(clean('Authorization: Bearer abcdefghijklmnopqrstuvwxyz'), 'Authorization: Bearer …');
  assert.equal(clean('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop expired'), 'jwt … expired');
  assert.equal(clean(new TypeError('x is undefined')), 'TypeError: x is undefined');
  assert.equal(clean({ message: 'from an object' }), 'from an object');
  assert.equal(clean('a\u0000b'), 'a b');
  assert.equal(clean('y'.repeat(900)).length, 500);
  assert.equal(clean(null), '');
});

test('failed calls are named by what they called', () => {
  const base = 'https://p.supabase.co';
  assert.equal(callName(`${base}/rest/v1/rpc/school_dashboard`), 'rpc school_dashboard');
  assert.equal(callName(`${base}/functions/v1/check-written`), 'function check-written');
  assert.equal(callName(`${base}/rest/v1/members?select=*`), 'table members');
  assert.equal(callName(`${base}/storage/v1/object/sign/path-files/x`), 'storage path-files');
  assert.equal(watchedCall(`${base}/rest/v1/rpc/school_dashboard`, base), true);
  assert.equal(watchedCall(`${base}/functions/v1/path-ask`, base), true);
  assert.equal(watchedCall(`${base}/rest/v1/rpc/report_app_error`, base), false);
  assert.equal(watchedCall(`${base}/functions/v1/notify-error`, base), false);
  assert.equal(watchedCall(`${base}/auth/v1/token`, base), false);
  assert.equal(watchedCall('https://tiles.example/1/2/3.png', base), false);
});

test('busy lines: loading and checking, not waiting for a person or a phone', () => {
  assert.equal(busyText('Loading\u2026'), true);
  assert.equal(busyText('בודקים את הפתרון\u2026'), true);
  assert.equal(busyText('שולח\u2026'), true);
  assert.equal(busyText('Waiting for someone to speak\u2026'), false);
  assert.equal(busyText('ממתינים לטלפון\u2026'), false);
  assert.equal(busyText('Done'), false);
  assert.equal(busyText(`${'a'.repeat(70)}\u2026`), false);
});

test('the watchers\u2019 notification', () => {
  const n = errorAlertText({ id: 9, kind: 'error', message: 'rpc school_dashboard failed (500): boom', count: 3,
    place: '/ · History: WWI', at: '2026-12-22T20:05:00Z', who: { name: 'Yoav W', email: 'y@x' } });
  assert.equal(n.title, '\u274C שגיאה אצל Yoav');
  assert.equal(n.body, 'rpc school_dashboard failed (500): boom · ×3\n\u200F/ · History: WWI · 22:05');
  assert.equal(n.tag, 'app-error-9');
  assert.equal(n.url, '/?go=errors');
  const w = errorAlertText({ id: 1, kind: 'warning', message: 'Stuck', who: null });
  assert.equal(w.title, '\u26A0\uFE0F אזהרה אצל מישהו');
  assert.equal(w.body, 'Stuck');
});

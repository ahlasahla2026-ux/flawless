// Tests for the student's snapshot screen (student-snapshot.js, migration 0038).
// Run: node --test tests/*.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

// A small stand-in DOM: enough for el() and the screen to render, then read back as text.
class Node {
  constructor() { this.kids = []; this.attrs = {}; }
  append(...n) { this.kids.push(...n.flat()); }
  replaceChildren(...n) { this.kids = n.flat().filter((x) => x !== null && x !== undefined && x !== false); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(k, f) { this['on' + k] = f; }
  get text() { return this.kids.map((k) => (typeof k === 'string' ? k : k.text)).join(' '); }
}
class Text extends Node { constructor(t) { super(); this.t = t; } get text() { return this.t; } }
globalThis.Node = Node;
globalThis.document = { createElement: (tag) => Object.assign(new Node(), { tag }), createTextNode: (t) => new Text(t) };

const m = await import('../student-snapshot.js');

const yoav = {
  today: '2026-12-21', name: 'Yoav Example', subjects: [
    { id: 'm', name: 'Math 9th grade', yesterday_seconds: 900, yesterday_answers: 10, today_seconds: 0, today_answers: 0,
      test: { date: '2026-12-28', days_left: 7,
        yesterday: null,
        today: { day: '2026-12-21', kind: 'daily', title: 'סבב אחד', need: 10, answers: 0, rounds_ok: false, done: false } } },
    { id: 'h', name: 'History: World War I', yesterday_seconds: 1500, yesterday_answers: 18, today_seconds: 300, today_answers: 6,
      test: { date: '2026-12-22', days_left: 1,
        yesterday: { day: '2026-12-20', kind: 'daily', title: '2 סבבים', need: 20, answers: 22, rounds_ok: true, done: true,
          written_needed: true, written: { state: 'checked', grade: 90 } },
        today: { day: '2026-12-21', kind: 'daily', title: '2 סבבים', need: 20, answers: 6, rounds_ok: false, done: false,
          written_needed: true, written: null } } },
  ],
};

test('plan steps: done, part done, not yet, and the written question', () => {
  assert.deepEqual(m.stepLines({ kind: 'daily', title: 'סבב אחד', need: 10, answers: 4 }, 'yesterday'),
    ['סבב אחד: 4 מתוך 10 שאלות, אפשר להשלים']);
  assert.deepEqual(m.stepLines({ kind: 'daily', title: 'סבב אחד', need: 10, answers: 4 }, 'today'),
    ['סבב אחד (עד עכשיו 4 מתוך 10 שאלות)']);
  assert.deepEqual(m.stepLines({ kind: 'practice', title: 'מבחן תרגול', test_done: true, written_needed: true, written: { state: 'sent' } }, 'yesterday'),
    ['מבחן תרגול \u2713', 'שאלה כתובה: נשלחה, מחכה לבדיקה']);
  assert.deepEqual(m.stepLines({ kind: 'simulation', title: 'מבחן סימולציה' }, 'today'), ['מבחן סימולציה']);
  assert.deepEqual(m.stepLines(null, 'today'), []);
});

test('helpers: effort, test line, headline, order', () => {
  assert.equal(m.effortText(1500, 18), '25 דק׳ \u00B7 18 שאלות');
  assert.equal(m.effortText(0, 0), '');
  assert.equal(m.testText({ date: '2026-12-22', days_left: 0 }), 'המבחן היום! בהצלחה \uD83C\uDF40');
  assert.equal(m.testText({ date: '2026-12-28', days_left: 7 }), 'המבחן בעוד 7 ימים (28.12)');
  assert.equal(m.testText({ date: '2026-12-19', days_left: -2 }), '');
  assert.equal(m.headline(yoav.subjects), 'כל הכבוד על 40 דק׳ \u00B7 28 שאלות אתמול, והתוכנית הושלמה \u2713');
  assert.equal(m.headline([{ yesterday_seconds: 0 }]), 'יום חדש, התחלה חדשה \u2728');
  assert.deepEqual(m.orderSubjects(yoav.subjects).map((s) => s.id), ['h', 'm']);
});

test('the screen: header, then each path nearest test first, with yesterday and today', async () => {
  const view = new Node();
  let back = 0;
  await m.openStudentSnapshot(view, { rpc: async (n) => { assert.equal(n, 'my_snapshot'); return { data: yoav, error: null }; } }, () => back++);
  const text = view.text;
  assert.match(text, /תמונת מצב · Yoav/);
  assert.ok(text.indexOf('History: World War I') < text.indexOf('Math 9th grade'));
  for (const s of ['המבחן מחר (22.12)', '2 סבבים \u2713', 'שאלה כתובה \u2713 (ציון 90)', '2 סבבים (עד עכשיו 6 מתוך 20 שאלות)',
    'עד עכשיו: 5 דק׳ \u00B7 6 שאלות', 'סבב אחד (עד עכשיו 0 מתוך 10 שאלות)']) assert.ok(text.includes(s), s);
  assert.ok(!/מוכנות/.test(text));
  view.kids[0].onclick();
  assert.equal(back, 1);
});

test('the screen when it cannot load', async () => {
  const toastEl = Object.assign(new Node(), { classList: { add() {}, remove() {}, toggle() {} } });
  globalThis.document.getElementById = () => toastEl;
  const view = new Node();
  await m.openStudentSnapshot(view, { rpc: async () => ({ data: null, error: { message: 'x' } }) }, () => {});
  assert.match(view.text, /לא הצלחנו לטעון/);
});

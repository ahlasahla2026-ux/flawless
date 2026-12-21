// Tests for the parents' morning snapshot text (supabase/functions/send-reminders/snapshot.ts).
// Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snapshotText, minutesText, testWhen, shortNames, firstName } from '../supabase/functions/send-reminders/snapshot.ts';

const RLM = '\u200F';
const lines = (t) => t.body.split('\n').map((l) => l.replace(RLM, ''));

const days = (y, t = 0) => [{ day: '2026-12-20', seconds: y }, { day: '2026-12-21', seconds: t }];

const snap = {
  today: '2026-12-21',
  kids: [
    {
      name: 'Alex Example', email: 'a@example.com', subjects: [
        { id: 'm', name: 'Math 9th grade', days: days(1500),
          test: { date: '2026-12-28', days_left: 7, readiness: { number: 9 },
            today: { day: '2026-12-21', kind: 'daily', title: '3 סבבים', done: false, written_needed: true, written: null } },
          yesterday: { day: '2026-12-20', kind: 'daily', done: true } },
        { id: 'h', name: 'History: World War I', days: days(900),
          test: { date: '2026-12-22', days_left: 1, readiness: { number: 62 },
            today: { day: '2026-12-21', kind: 'daily', title: 'סבב אחד', done: false } },
          yesterday: { day: '2026-12-20', kind: 'daily', done: true } },
      ],
    },
    {
      name: 'Sam', subjects: [
        { id: 'l', name: 'Literature: Antigone', days: days(0),
          test: { date: '2026-12-22', days_left: 1, readiness: { number: 40 }, today: null },
          yesterday: { day: '2026-12-20', kind: 'daily', done: false } },
        { id: 'n', name: 'History: Nazi Germany', days: days(0),
          test: { date: '2026-12-23', days_left: 2, readiness: { number: 55 }, today: { day: '2026-12-21', kind: 'practice', title: 'מבחן תרגול', done: true } },
          yesterday: { day: '2026-12-20', kind: 'daily', done: true } },
      ],
    },
  ],
};

test('one line per child, then one per path, nearest test first', () => {
  const t = snapshotText(snap);
  assert.equal(t.title, '\u2600\uFE0F בוקר טוב \u00B7 תמונת מצב');
  assert.deepEqual(lines(t), [
    'Alex: אתמול 40 דק׳ \u00B7 התוכנית בוצעה \u2713',
    '\u2022 History: מבחן מחר \u00B7 מוכנות 62 \u00B7 היום: סבב אחד',
    '\u2022 Math 9th grade: מבחן בעוד 7 ימים (28.12) \u00B7 מוכנות 9 \u00B7 היום: 3 סבבים + שאלה כתובה',
    'Sam: אתמול בלי תרגול \u00B7 לא הושלם: Literature',
    '\u2022 Literature: מבחן מחר \u00B7 מוכנות 40',
    '\u2022 History: מבחן מחרתיים \u00B7 מוכנות 55 \u00B7 היום: הושלם \u2713',
  ]);
  assert.ok(t.body.split('\n').every((l) => l.startsWith(RLM)));
});

test('no child to report on: nothing to send', () => {
  assert.equal(snapshotText({ today: '2026-12-21', kids: [] }), null);
  assert.equal(snapshotText({ today: '2026-12-21', kids: [{ name: 'X', subjects: [] }] }), null);
});

test('a path whose test passed, and a day with no plan, add nothing', () => {
  const t = snapshotText({ today: '2026-12-21', kids: [{ name: 'X', subjects: [
    { id: 'a', name: 'Math', days: days(30), test: { date: '2026-12-19', days_left: -2, readiness: { number: 80 } }, yesterday: null },
  ] }] });
  assert.deepEqual(lines(t), ['X: אתמול פחות מדקה']);
});

test('the plan not done on any path', () => {
  const t = snapshotText({ today: '2026-12-21', kids: [{ name: 'X', subjects: [
    { id: 'a', name: 'Math', days: days(0), yesterday: { day: '2026-12-20', done: false } },
  ] }] });
  assert.deepEqual(lines(t), ['X: אתמול בלי תרגול \u00B7 התוכנית לא בוצעה']);
});

test('yesterday across a month boundary', () => {
  const t = snapshotText({ today: '2027-01-01', kids: [{ name: 'X', subjects: [
    { id: 'a', name: 'Math', days: [{ day: '2026-12-31', seconds: 3720 }] },
  ] }] });
  assert.deepEqual(lines(t), ['X: אתמול 1 ש׳ 2 דק׳']);
});

test('what the Parent tab says after "send me one now"', async () => {
  globalThis.document ??= undefined;
  const { testResultText } = await import('../snapshot-card.js');
  assert.equal(testResultText({ text: { title: 't', body: 'b' }, phones: 2, delivered: 2 }), 'נשלח ל-2 טלפונים. זה מה שנשלח:');
  assert.match(testResultText({ text: { title: 't', body: 'b' }, phones: 0, delivered: 0 }), /אין טלפון/);
  assert.equal(testResultText({ text: null, phones: 0 }), 'עוד אין ילד לדווח עליו.');
  assert.equal(testResultText({ error: 'wait' }), 'אפשר לשלוח שוב בעוד דקה.');
});

test('helpers', () => {
  assert.equal(minutesText(0), 'בלי תרגול');
  assert.equal(minutesText(3600), '1 ש׳');
  assert.equal(testWhen(0, '2026-12-21'), 'היום');
  assert.equal(testWhen(10, '2027-01-05'), 'בעוד 10 ימים (5.1)');
  assert.equal(firstName({ name: '', email: 'kid@example.com' }), 'kid');
  const n = shortNames([{ id: 'a', name: 'History: A' }, { id: 'b', name: 'History: B' }, { id: 'c', name: 'Math' }]);
  assert.deepEqual([...n.values()], ['History: A', 'History: B', 'Math']);
  const m = shortNames([{ id: 'a', name: 'Math 9th grade', subject: 'מתמטיקה' }, { id: 'b', name: 'History: B', subject: '' }]);
  assert.deepEqual([...m.values()], ['מתמטיקה', 'History']);
});

test('a very long snapshot is cut to fit a notification', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ id: String(i), name: `Subject number ${i}: x`, days: [],
    test: { date: '2027-01-30', days_left: 40, readiness: { number: 1 } } }));
  const t = snapshotText({ today: '2026-12-21', kids: [{ name: 'X', subjects: many }] });
  assert.equal(t.body.length, 1000);
  assert.ok(t.body.endsWith('\u2026'));
});

// ---- Students (0037) ----
const { studentSnapshotText } = await import('../supabase/functions/send-reminders/snapshot.ts');

test('student: praise, then today as a small goal, nearest test first, no readiness', () => {
  const t = studentSnapshotText({ today: '2026-12-21', name: 'Alex Example', subjects: [
    { id: 'm', name: 'Math 9th grade', subject: 'Math', yesterday_seconds: 1500, yesterday_answers: 20,
      test: { date: '2026-12-28', days_left: 7, today: { day: '2026-12-21', kind: 'daily', title: '3 סבבים', done: false },
        yesterday: { day: '2026-12-20', done: true } } },
    { id: 'h', name: 'History: World War I', yesterday_seconds: 900, yesterday_answers: 12,
      test: { date: '2026-12-22', days_left: 1, today: { day: '2026-12-21', kind: 'daily', title: 'סבב אחד', done: false },
        yesterday: { day: '2026-12-20', done: true } } },
  ] });
  assert.equal(t.title, '\u2600\uFE0F בוקר טוב Alex!');
  assert.deepEqual(lines(t), [
    'כל הכבוד על 40 דק׳ תרגול אתמול, והתוכנית הושלמה \u2713',
    '\u2022 History: מבחן מחר. סבב אחד היום ונכנסים מוכנים \uD83D\uDCAA',
    '\u2022 Math: היום 3 סבבים, עוד צעד לקראת המבחן ב-28.12',
  ]);
  assert.ok(!/מוכנות/.test(t.body));
});

test('student: a day without practice is a fresh start, and test day wishes luck', () => {
  const t = studentSnapshotText({ today: '2026-12-22', name: 'Sam', subjects: [
    { id: 'l', name: 'Literature: Antigone', yesterday_seconds: 0, yesterday_answers: 0,
      test: { date: '2026-12-22', days_left: 0, today: null, yesterday: { day: '2026-12-21', done: false } } },
    { id: 'n', name: 'History: Nazi Germany', yesterday_seconds: 20, yesterday_answers: 0,
      test: { date: '2026-12-23', days_left: 1, today: { day: '2026-12-22', kind: 'practice', title: 'מבחן תרגול', done: true } } },
    { id: 'x', name: 'Art', yesterday_seconds: 0, test: null },
  ] });
  assert.deepEqual(lines(t), [
    'יום חדש, התחלה חדשה \u2728',
    '\u2022 Literature: היום המבחן! כל התרגול שלך איתך. בהצלחה \uD83C\uDF40',
    '\u2022 History: מבחן מחר. עוד חזרה קלה ונכנסים בביטחון \uD83D\uDCAA',
  ]);
});

test('student: answers without minutes, plan not done, nothing to send without paths', () => {
  const t = studentSnapshotText({ today: '2026-12-21', email: 'kid@example.com', subjects: [
    { id: 'a', name: 'Math', yesterday_seconds: 30, yesterday_answers: 1,
      test: { date: '2027-01-10', days_left: 20, today: null, yesterday: { day: '2026-12-20', done: false } } },
  ] });
  assert.equal(t.title, '\u2600\uFE0F בוקר טוב kid!');
  assert.deepEqual(lines(t), ['כל הכבוד על שאלה אחת אתמול!', '\u2022 Math: המבחן ב-10.1, ממשיכים ככה \uD83D\uDC4F']);
  assert.equal(studentSnapshotText({ today: '2026-12-21', name: 'X', subjects: [] }), null);
});

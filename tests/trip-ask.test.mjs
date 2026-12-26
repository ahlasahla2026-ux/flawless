import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContext, buildMessages, cleanHistory, readAnswer, todayIn, ASK_SCHEMA, MAX_ALL_TEXT, MAX_FILE_TEXT, MAX_QUESTION, clip,
} from '../supabase/functions/trip-ask/ask.ts';

const ctx = {
  trip: { name: 'Japan', starts_on: '2027-04-08', ends_on: '2027-04-28', destination: 'Tokyo and Kyoto', notes: null, languages: ['ja'] },
  plan: [
    { id: 'p1', day: '2027-04-25', at: '15:00', title: 'Hotel: MIMARU SUITES Kyoto Central', place: 'Kyoto', notes: null },
    { id: 'p2', day: null, at: null, title: 'Ghibli museum', place: null, notes: 'maybe' },
  ],
  files: [
    { id: 'f1', plan_id: 'p1', path: 't/f1.pdf', name: 'Booking.pdf', mime: 'application/pdf', label: null, show_as: 'doc', source: 'email',
      mail: { subject: 'Booking #1', kind: 'hotel', dates: ['2027-04-25', '2027-04-27'], note: null }, text: 'Check-in 15:00', has_text: true },
    { id: 'f2', plan_id: null, path: 't/f2.png', name: 'qr.png', mime: 'image/png', label: 'Dad', show_as: 'pass', source: 'upload', mail: null, text: null, has_text: false },
    { id: 'f3', plan_id: null, path: 't/f3.pdf', name: 'new.pdf', mime: 'application/pdf', label: null, show_as: 'doc', source: 'upload', mail: null, text: null, has_text: false },
  ],
};

test('context: plan, confirmation texts, pictures only named', () => {
  const c = JSON.parse(buildContext(ctx, '2027-04-24'));
  assert.equal(c.today, '2027-04-24');
  assert.equal(c.trip.name, 'Japan');
  assert.deepEqual(c.plan.map((p) => p.id), ['p1', 'p2']);
  assert.equal(c.plan[1].day, 'idea, no day');
  assert.equal(c.confirmations.length, 1);
  assert.equal(c.confirmations[0].text, 'Check-in 15:00');
  assert.equal(c.confirmations[0].plan_item_id, 'p1');
  assert.equal(c.confirmations[0].from_email.kind, 'hotel');
  assert.equal(c.other_files.length, 2);
  assert.equal(c.other_files[0].kind, 'ticket or QR picture');
  assert.equal(c.other_files[0].file, 'Dad');
  assert.ok(!JSON.stringify(c).includes('t/f1.pdf'), 'storage paths stay out');
});

test('context: file texts are capped', () => {
  const big = { ...ctx, files: Array.from({ length: 12 }, (_, k) => ({ ...ctx.files[0], id: `x${k}`, text: 'a'.repeat(20000) })) };
  const c = JSON.parse(buildContext(big, '2027-04-01'));
  assert.ok(c.confirmations.every((f) => f.text.length <= MAX_FILE_TEXT));
  assert.ok(c.confirmations.reduce((n, f) => n + f.text.length, 0) <= MAX_ALL_TEXT);
});

test('history: alternates, starts with a question, ends with an answer', () => {
  assert.deepEqual(cleanHistory(null), []);
  const h = cleanHistory([
    { role: 'assistant', text: 'stray' },
    { role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' },
    { role: 'user', text: 'q2' }, { role: 'user', text: 'q2 again' },
    { role: 'assistant', text: 'a2' }, { role: 'user', text: 'unanswered' },
  ]);
  assert.deepEqual(h.map((t) => t.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(h[0].text, 'q1');
});

test('messages: the trip first (cached), the question last', () => {
  const m1 = buildMessages('{}', [], 'when?');
  assert.equal(m1.length, 1);
  assert.equal(m1[0].content[0].cache_control.type, 'ephemeral');
  assert.equal(m1[0].content[1].text, 'when?');
  const m2 = buildMessages('{}', [{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }], 'q2');
  assert.deepEqual(m2.map((m) => m.role), ['user', 'assistant', 'user']);
  assert.equal(m2[0].content[1].text, 'q1');
  assert.equal(m2[2].content, 'q2');
});

test('answer: only this trip\'s item ids', () => {
  const out = readAnswer({ answer: ' 15:00 ', item_ids: ['p1', 'other-trip', 'p1', 5] }, new Set(['p1', 'p2']));
  assert.deepEqual(out, { answer: '15:00', item_ids: ['p1'], add_todos: [], changes: [] });
  assert.throws(() => readAnswer({ answer: '' }, new Set()));
  assert.throws(() => readAnswer(null, new Set()));
  assert.deepEqual(ASK_SCHEMA.required, ['answer', 'item_ids', 'add_todos', 'changes']);
});

test('answer: to-dos to add are cleaned and capped', () => {
  const out = readAnswer({ answer: 'Added.', item_ids: [], add_todos: [
    { title: ' Buy JR pass ', due_on: '2027-03-20', item_id: 'p1' },
    { title: 'Pack', due_on: 'soon', item_id: 'other-trip' },
    { title: '', due_on: '', item_id: '' },
    ...Array.from({ length: 6 }, (_, k) => ({ title: `t${k}`, due_on: '', item_id: '' })),
  ] }, new Set(['p1']));
  assert.equal(out.add_todos.length, 5);
  assert.deepEqual(out.add_todos[0], { title: 'Buy JR pass', due_on: '2027-03-20', plan_id: 'p1' });
  assert.deepEqual(out.add_todos[1], { title: 'Pack', due_on: '', plan_id: '' });
});

test('changes: only this trip\'s items, real dates and times, one per item, capped', () => {
  const ids = new Set(['p1', 'p2', 'p3']);
  const blank = { item_id: '', day: '', at: '', title: '', place: '', notes: '' };
  const out = readAnswer({ answer: 'I suggest swapping it. Approve below.', item_ids: [], add_todos: [], changes: [
    { ...blank, action: 'update', item_id: 'p1', title: ' Universal Studios Japan ', place: 'Universal Studios Japan, Osaka', notes: '-', at: '09:00' },
    { ...blank, action: 'remove', item_id: 'p2', title: 'ignored' },
    { ...blank, action: 'add', day: '2027-04-13', at: '25:00', title: 'Dinner in Dotonbori', notes: '-' },
    { ...blank, action: 'update', item_id: 'other-trip', title: 'x' },
    { ...blank, action: 'remove', item_id: 'p2' },
    { ...blank, action: 'update', item_id: 'p3' },
    { ...blank, action: 'add', title: '' },
    { ...blank, action: 'delete-all', item_id: 'p3' },
    { ...blank, action: 'update', item_id: 'p3', day: '2027-02-30' },
    { ...blank, action: 'update', item_id: 'p3', day: '2027-13-40' },
  ] }, ids);
  assert.deepEqual(out.changes, [
    { action: 'update', item_id: 'p1', day: '', at: '09:00', title: 'Universal Studios Japan', place: 'Universal Studios Japan, Osaka', notes: '-' },
    { action: 'remove', item_id: 'p2', day: '', at: '', title: '', place: '', notes: '' },
    { action: 'add', item_id: '', day: '2027-04-13', at: '', title: 'Dinner in Dotonbori', place: '', notes: '' },
  ]);
  const many = readAnswer({ answer: 'ok', item_ids: [], add_todos: [], changes: Array.from({ length: 12 }, (_, k) => ({ ...blank, action: 'add', title: `t${k}` })) }, ids);
  assert.equal(many.changes.length, 8);
  assert.ok(ASK_SCHEMA.properties.changes.items.properties.action.enum.includes('remove'));
});

test('a question can be 1500 characters, and earlier ones keep their length', () => {
  assert.equal(MAX_QUESTION, 1500);
  const long = 'א'.repeat(1400);
  assert.equal(clip(long, MAX_QUESTION).length, 1400);
  assert.equal(clip('a'.repeat(2000), MAX_QUESTION).length, 1500);
  const h = cleanHistory([{ role: 'user', text: long }, { role: 'assistant', text: 'ok' }]);
  assert.equal(h[0].text.length, 1400);
});

test('context: the to-do list goes along', () => {
  const c = JSON.parse(buildContext({ ...ctx, todos: [{ title: 'Buy SIM', due_on: '2027-04-01', plan_id: 'p1', done: false }] }, '2027-03-01'));
  assert.deepEqual(c.todos, [{ title: 'Buy SIM', due_on: '2027-04-01', item_id: 'p1', done: false }]);
});

test('today in the person\'s time zone', () => {
  const now = new Date('2027-04-24T22:30:00Z');
  assert.equal(todayIn('Asia/Tokyo', now), '2027-04-25');
  assert.equal(todayIn('Asia/Jerusalem', now), '2027-04-25');
  assert.equal(todayIn('America/New_York', now), '2027-04-24');
  assert.equal(todayIn('Not/AZone', now), '2027-04-24');
  assert.equal(todayIn(undefined, now), '2027-04-24');
});

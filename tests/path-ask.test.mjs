import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildContext, buildMessages, cleanHistory, readAnswer, readable, todayIn, topicIds, ASK_SCHEMA, MAX_ALL_TEXT,
  MAX_FILE_TEXT, MAX_NOTES,
} from '../supabase/functions/path-ask/ask.ts';
import { materialName } from '../path-files.js';

const ctx = {
  path: { name: 'History: World War I', subject: 'history', bank_title: 'היסטוריה: מלחמת העולם הראשונה' },
  test: { date: '2026-12-22', plan: [{ day: '2026-12-20', kind: 'practice' }, { day: '2026-12-21', kind: 'practice' }, { day: '2026-12-22', kind: 'rest' }] },
  lessons: [
    { name: 'הגורמים למלחמה', when: 'ראשון 20.12', topics: [
      { id: 'u1_imp', name: 'האימפריאליזם', short: 'סעיף 1', state: 'mastered',
        notes: { summary: ['המהפכה התעשייתית הגדילה את הצורך בחומרי גלם.'], terms: [{ term: 'מושבה', meaning: 'שטח בשליטת מעצמה' }], dates: [] } },
      { id: 'u1_nat', name: 'הלאומיות', short: null, state: 'not_started', notes: null },
    ] },
  ],
  files: [
    { id: 'f1', path: 'p/f1.jpg', name: 'עמוד 12', mime: 'image/jpeg', size: 300000, text: 'אימפריאליזם הוא...', has_text: true },
    { id: 'f2', path: 'p/f2.pdf', name: 'summary.pdf', mime: 'application/pdf', size: 90000, text: null, has_text: false },
  ],
};

test('context: path, topics with progress and notes, material texts; no storage paths', () => {
  const c = JSON.parse(buildContext(ctx, '2026-12-21'));
  assert.equal(c.today, '2026-12-21');
  assert.equal(c.path.name, 'History: World War I');
  assert.equal(c.test.date, '2026-12-22');
  assert.deepEqual(c.test.plan_from_today.map((d) => d.day), ['2026-12-21', '2026-12-22']);
  assert.equal(c.lessons[0].topics[0].id, 'u1_imp');
  assert.equal(c.lessons[0].topics[0].progress, 'mastered');
  assert.equal(c.lessons[0].topics[1].progress, 'not_started');
  assert.ok(c.lessons[0].topics[0].notes.summary.length === 1);
  assert.equal(c.lessons[0].topics[0].notes.dates, undefined, 'empty lists are left out');
  assert.equal(c.lessons[0].topics[1].notes, undefined);
  assert.equal(c.materials.length, 1);
  assert.equal(c.materials[0].material, 'עמוד 12');
  assert.equal(c.materials_not_read_yet[0].material, 'summary.pdf');
  assert.ok(!JSON.stringify(c).includes('p/f1.jpg'), 'storage paths stay out');
});

test('context: a plain path with no bank or test', () => {
  const c = JSON.parse(buildContext({ path: { name: 'Piano', subject: 'Piano' }, test: null, lessons: [], files: [] }, '2026-12-21'));
  assert.equal(c.test, undefined);
  assert.deepEqual(c.lessons, []);
  assert.deepEqual(c.materials, []);
});

test('context: material texts and notes are capped', () => {
  const big = {
    ...ctx,
    files: Array.from({ length: 12 }, (_, k) => ({ ...ctx.files[0], id: `x${k}`, text: 'a'.repeat(20000) })),
    lessons: [{ name: 'L', topics: Array.from({ length: 40 }, (_, k) => ({ id: `t${k}`, name: `T${k}`, notes: { summary: ['b'.repeat(5000)] } })) }],
  };
  const c = JSON.parse(buildContext(big, '2026-12-21'));
  assert.ok(c.materials.every((f) => f.text.length <= MAX_FILE_TEXT));
  assert.ok(c.materials.reduce((n, f) => n + f.text.length, 0) <= MAX_ALL_TEXT);
  assert.ok(c.materials_not_read_yet.length > 0, 'what doesn\u2019t fit is named');
  const notes = c.lessons[0].topics.map((t) => JSON.stringify(t.notes || '')).join('').length;
  assert.ok(notes <= MAX_NOTES + 40 * 20, 'notes stay near their budget');
  assert.equal(c.lessons[0].topics.length, 40, 'every topic is still named');
});

test('readable: text, PDFs and the pictures Claude can read', () => {
  assert.ok(readable({ mime: 'application/pdf' }));
  assert.ok(readable({ mime: 'text/plain' }));
  assert.ok(readable({ mime: 'image/jpeg' }));
  assert.ok(!readable({ mime: 'image/heic' }));
});

test('history: alternating, starts with a question, ends with an answer', () => {
  const h = cleanHistory([
    { role: 'assistant', text: 'stray' },
    { role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }, { role: 'user', text: 'q2' },
  ]);
  assert.deepEqual(h, [{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }]);
  assert.deepEqual(cleanHistory('nope'), []);
});

test('messages: the path is cached in the first message', () => {
  const m = buildMessages('{}', [{ role: 'user', text: 'q1' }, { role: 'assistant', text: 'a1' }], 'q2');
  assert.equal(m.length, 3);
  assert.equal(m[0].content[0].cache_control.type, 'ephemeral');
  assert.equal(m[2].content, 'q2');
  assert.equal(buildMessages('{}', [], 'q').length, 1);
});

test('answer: only topics of this path', () => {
  const out = readAnswer({ answer: 'תשובה', topic_ids: ['u1_imp', 'other', 'u1_imp'] }, topicIds(ctx));
  assert.equal(out.answer, 'תשובה');
  assert.deepEqual(out.topic_ids, ['u1_imp']);
  assert.throws(() => readAnswer({ answer: ' ', topic_ids: [] }, new Set()));
  assert.deepEqual(ASK_SCHEMA.required, ['answer', 'topic_ids']);
});

test('today in the person\u2019s time zone', () => {
  const now = new Date('2026-12-21T23:30:00Z');
  assert.equal(todayIn('Asia/Jerusalem', now), '2026-12-22');
  assert.equal(todayIn('Not/AZone', now), '2026-12-21');
});

test('material name: the file\u2019s own, or a dated name for a camera shot', () => {
  assert.equal(materialName({ name: 'summary.pdf' }), 'summary.pdf');
  assert.equal(materialName({ name: 'image.jpg' }, new Date(2026, 11, 22, 9, 5)), 'צילום 22.12 09:05');
  assert.equal(materialName({ name: '' }, new Date(2026, 0, 3, 14, 30)), 'צילום 3.1 14:30');
});

test('tutor mode: written questions with model answers, only in tutor mode, capped', async () => {
  const { MAX_WRITTEN, TUTOR_PROMPT, MAX_TUTOR_HISTORY } = await import('../supabase/functions/path-ask/ask.ts');
  const withWritten = { ...ctx, written: [
    { lesson: 'הגורמים למלחמה', question: 'הסבירו מהו אימפריאליזם', answer: '1. מרוץ למושבות', source: null },
  ] };
  assert.equal(JSON.parse(buildContext(withWritten, '2026-12-21')).written_questions, undefined, 'plain questions don\u2019t get them');
  const t = JSON.parse(buildContext(withWritten, '2026-12-21', true));
  assert.equal(t.written_questions.length, 1);
  assert.equal(t.written_questions[0].model_answer, '1. מרוץ למושבות');
  const many = { ...ctx, written: Array.from({ length: 200 }, (_, k) => ({ lesson: 'L', question: `q${k} ${'x'.repeat(500)}`, answer: 'y'.repeat(1500) })) };
  const tm = JSON.parse(buildContext(many, '2026-12-21', true));
  assert.ok(JSON.stringify(tm.written_questions).length <= MAX_WRITTEN + 10);
  assert.ok(tm.written_questions.length > 0 && tm.written_questions.length < 200);
  assert.match(TUTOR_PROMPT, /ONE question/);
  const long = Array.from({ length: 40 }, (_, k) => ({ role: k % 2 ? 'assistant' : 'user', text: `t${k}` }));
  assert.equal(cleanHistory(long).length, 6);
  assert.equal(cleanHistory(long, MAX_TUTOR_HISTORY).length, MAX_TUTOR_HISTORY);
});

test('tutor mode: teach first, one story, the hour for late-night advice', async () => {
  const { TUTOR_PROMPT, hourIn } = await import('../supabase/functions/path-ask/ask.ts');
  assert.match(TUTOR_PROMPT, /Teach first, then ask/);
  assert.match(TUTOR_PROMPT, /one story/);
  assert.match(TUTOR_PROMPT, /local_hour is 22 or later/);
  assert.equal(hourIn('Asia/Jerusalem', new Date('2026-12-22T21:30:00Z')), 23);
  assert.equal(JSON.parse(buildContext(ctx, '2026-12-22', true, 23)).local_hour, 23);
  assert.equal(JSON.parse(buildContext(ctx, '2026-12-22', false, 23)).local_hour, undefined);
});

test('tutor verdict: kept when known, dropped otherwise', async () => {
  const { TUTOR_SCHEMA } = await import('../supabase/functions/path-ask/ask.ts');
  assert.deepEqual(TUTOR_SCHEMA.properties.verdict.enum, ['right', 'partly', 'wrong', 'none']);
  assert.equal(readAnswer({ answer: 'נכון!', topic_ids: [], verdict: 'right' }, new Set()).verdict, 'right');
  assert.equal(readAnswer({ answer: 'בוא נתחיל', topic_ids: [], verdict: 'none' }, new Set()).verdict, null);
  assert.equal(readAnswer({ answer: 'x', topic_ids: [] }, new Set()).verdict, null);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  floatTo16, resample, bytesToBase64, pcmToBase64, Chunker, level, SegmentStore, readSegment, cleanText,
  wantsProvisional, Stats, DEMO_SCRIPT, demoSteps, topicFor, CHUNK_SAMPLES, LANGUAGES, sourceChoices, languageName,
} from '../translator-core.js';
import fs from 'node:fs';

test('floatTo16 clips and scales', () => {
  assert.deepEqual([...floatTo16(new Float32Array([0, 1, -1, 2, -2, 0.5]))], [0, 32767, -32768, 32767, -32768, 16384]);
});

test('resample keeps length ratio and values', () => {
  const src = new Float32Array(48000).fill(0.25);
  const out = resample(src, 48000, 16000);
  assert.equal(out.length, 16000);
  assert.ok(out.every((v) => Math.abs(v - 0.25) < 1e-6));
  assert.equal(resample(src, 16000, 16000), src);
});

test('base64 matches Buffer', () => {
  const bytes = new Uint8Array(70000).map((_, i) => (i * 7) % 256);
  assert.equal(bytesToBase64(bytes), Buffer.from(bytes).toString('base64'));
  const pcm = new Int16Array([1, -2, 300]);
  assert.equal(pcmToBase64(pcm), Buffer.from(pcm.buffer).toString('base64'));
  // a view into a larger buffer sends only its own bytes
  const big = new Int16Array([9, 9, 1, -2, 300, 9]);
  assert.equal(pcmToBase64(big.subarray(2, 5)), Buffer.from(pcm.buffer).toString('base64'));
});

test('Chunker hands out equal chunks in order', () => {
  const c = new Chunker(4);
  assert.equal(c.push(new Int16Array([1, 2, 3])).length, 0);
  const out = c.push(new Int16Array([4, 5, 6, 7, 8, 9]));
  assert.deepEqual(out.map((x) => [...x]), [[1, 2, 3, 4], [5, 6, 7, 8]]);
  assert.deepEqual([...c.push(new Int16Array([10, 11, 12]))[0]], [9, 10, 11, 12]);
  assert.equal(CHUNK_SAMPLES, 1600);
});

test('level is the RMS', () => {
  assert.equal(level(new Float32Array([])), 0);
  assert.ok(Math.abs(level(new Float32Array([0.5, -0.5])) - 0.5) < 1e-9);
});

test('SegmentStore keeps the newest revision, in order, and drops the oldest', () => {
  const s = new SegmentStore(3);
  assert.ok(s.upsert({ seq: 1, rev: 2, ja: 'b' }));
  assert.ok(s.upsert({ seq: 0, rev: 1, ja: 'a' }));
  assert.equal(s.upsert({ seq: 1, rev: 2, ja: 'dup' }), false);
  assert.equal(s.upsert({ seq: 1, rev: 1, ja: 'old' }), false);
  assert.ok(s.upsert({ seq: 1, rev: 5, he: 'ב' }));
  assert.deepEqual(s.get(1), { seq: 1, rev: 5, ja: 'b', he: 'ב' });
  s.upsert({ seq: 2, rev: 6 });
  s.upsert({ seq: 3, rev: 7 });
  assert.deepEqual(s.list().map((x) => x.seq), [1, 2, 3]);
  assert.equal(s.upsert({ seq: -1, rev: 1 }), false);
  assert.equal(s.upsert(null), false);
});

test('readSegment accepts only well-formed segments', () => {
  assert.equal(readSegment(null), null);
  assert.equal(readSegment({ seq: 'x', rev: 1 }), null);
  assert.equal(readSegment({ seq: 1, rev: -1 }), null);
  const seg = readSegment({ sid: 'abc', seq: 2, rev: 3, lang: 'ko', src: ' こんにちは\u0007 ', he: 'שלום', en: 7, final: true, done: 'yes', at: 5 });
  assert.deepEqual(seg, { sid: 'abc', seq: 2, rev: 3, lang: 'ko', src: 'こんにちは', he: 'שלום', en: '', final: true, done: false, at: 5 });
  assert.equal(readSegment({ seq: 1, rev: 1, lang: 'xx' }).lang, 'ja');
  assert.equal(cleanText('x'.repeat(3000)).length, 2000);
});

test('wantsProvisional waits for enough new words and a gap', () => {
  assert.equal(wantsProvisional('短い', null, 0), false);
  const text = 'この模型は原子炉の実物大の模型で';
  assert.equal(wantsProvisional(text, null, 0), true);
  assert.equal(wantsProvisional(text + 'す', { text, at: 0 }, 2000), false); // too few new characters
  assert.equal(wantsProvisional(text + '高さは約二十', { text, at: 1000 }, 2000), false); // too soon
  assert.equal(wantsProvisional(text + '高さは約二十', { text, at: 0 }, 2000), true);
  assert.equal(wantsProvisional('違う文章がここから始まります', { text, at: 0 }, 2000), true); // a different line
});

test('Stats gives median and p95', () => {
  const s = new Stats();
  assert.equal(s.summary('x'), null);
  for (let i = 1; i <= 100; i += 1) s.add('x', i);
  s.add('x', -5);
  s.add('x', NaN);
  assert.deepEqual(s.summary('x'), { count: 100, median: 50, p95: 95 });
});

test('the demo plays growing Japanese, an early guess, then the settled line', () => {
  for (const line of DEMO_SCRIPT) {
    assert.ok(line.ja && line.he && line.en);
    const steps = demoSteps(line);
    const partials = steps.filter((s) => !s.final);
    assert.ok(partials.length > 3);
    partials.forEach((s, i) => { if (i) assert.ok(s.src.length > partials[i - 1].src.length); assert.ok(line.ja.startsWith(s.src)); });
    assert.equal(partials.filter((s) => s.he).length, 1);
    assert.ok(partials.find((s) => s.he).he.endsWith('\u2026'));
    const last = steps[steps.length - 1];
    assert.deepEqual(last, { src: line.ja, final: true, done: true, he: line.he, en: line.en });
    assert.equal(steps[steps.length - 2].done, undefined);
  }
});

test('topicFor names the trip channel the database checks', () => {
  assert.equal(topicFor('f7b86085-f1f2-4db1-92b6-ec078b29561a'), 'trip-tr:f7b86085-f1f2-4db1-92b6-ec078b29561a');
});

test('the trip languages come first, and the first is the default', () => {
  const c = sourceChoices(['ko', 'xx', 'ja']);
  assert.deepEqual(c.trip.map((l) => l.code), ['ko', 'ja']);
  assert.equal(c.default, 'ko');
  assert.ok(!c.other.some((l) => l.code === 'ko' || l.code === 'ja'));
  assert.equal(c.trip.length + c.other.length, LANGUAGES.length);
  assert.equal(sourceChoices().default, 'ja');
  assert.equal(sourceChoices(null).default, 'ja');
  assert.equal(languageName('ja'), 'Japanese');
});

test('the language list is the same in the page, the database and the server', async () => {
  const page = LANGUAGES.map((l) => l.code);
  assert.equal(new Set(page).size, page.length);
  const sql = fs.readFileSync(new URL('../supabase/migrations/0026_trip_languages.sql', import.meta.url), 'utf8');
  const listed = sql.match(/array\[([^\]]+)\]::text\[\]/)[1].match(/'([a-z]{2})'/g).map((x) => x.slice(1, 3));
  assert.deepEqual(listed, page);
  const server = await import('../supabase/functions/translator/translate.ts');
  assert.deepEqual(Object.keys(server.LANGUAGES), page);
  for (const l of LANGUAGES) assert.equal(server.LANGUAGES[l.code], l.name);
});

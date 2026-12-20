// The edge function's prompt helpers (supabase/functions/translator/translate.ts).
// Node runs the TypeScript file directly by stripping its types.
import test from 'node:test';
import assert from 'node:assert/strict';

const mod = await import('../supabase/functions/translator/translate.ts');

test('buildRequest names the language, then the context, and the words last', () => {
  const body = JSON.parse(mod.buildRequest('こんにちは', 'ja', true, {
    trip: 'Japan', destination: 'Japan', title: 'Hamaoka Nuclear Power Museum', place: null, notes: 'Until 10:30',
  }, [{ src: 'a', he: 'b', en: 'c' }]));
  assert.deepEqual(Object.keys(body), ['speaker_language', 'context', 'partial', 'text']);
  assert.equal(body.speaker_language, 'Japanese');
  assert.equal(body.text, 'こんにちは');
  assert.equal(JSON.parse(mod.buildRequest('x', 'fr', false, {}, [])).speaker_language, 'French');
  assert.equal(body.partial, true);
  assert.equal(body.context.current_stop, 'Hamaoka Nuclear Power Museum');
  assert.equal(body.context.address_or_place, undefined);
  assert.equal(body.context.said_just_before.length, 1);
});

test('cleanRecent keeps the last few lines and clips them', () => {
  const recent = mod.cleanRecent(Array.from({ length: 9 }, (_, i) => ({ src: `j${i}\n`, he: 'x'.repeat(900) })));
  assert.equal(recent.length, mod.MAX_RECENT);
  assert.equal(recent[0].src, 'j5');
  assert.equal(recent[0].he.length, 400);
  assert.deepEqual(mod.cleanRecent('nope'), []);
  assert.deepEqual(mod.cleanRecent([{ he: 'no original' }]), []);
  assert.equal(mod.readLanguage('ko'), 'ko');
  assert.equal(mod.readLanguage('he'), 'ja');
  assert.equal(mod.readLanguage(5), 'ja');
});

test('readTranslation checks the shape', () => {
  assert.deepEqual(mod.readTranslation({ he: ' שלום ', en: 'Hello' }), { he: 'שלום', en: 'Hello' });
  assert.throws(() => mod.readTranslation({ he: 'x' }));
  assert.throws(() => mod.readTranslation(null));
});

test('the schema asks for exactly he and en', () => {
  assert.deepEqual(mod.TRANSLATE_SCHEMA.required, ['he', 'en']);
  assert.equal(mod.TRANSLATE_SCHEMA.additionalProperties, false);
});

import test from 'node:test';
import assert from 'node:assert/strict';

test('phrasebook: every phrase has Japanese, romaji, Hebrew and English, with no repeats', async () => {
  const { JA } = await import('../phrases-ja.js');
  const { allPhrases } = await import('../phrasebook.js');
  const all = allPhrases(JA);
  assert.ok(all.length >= 60, `${all.length} phrases`);
  const seen = new Set();
  for (const p of all) {
    assert.match(p.text, /[\u3040-\u30ff\u4e00-\u9fff]/, `Japanese: ${p.text}`);
    assert.match(p.say, /^[a-zA-Zāēīōū ,!?'-]+$/, `romaji: ${p.say}`);
    assert.match(p.he, /[\u0590-\u05ff]/, `Hebrew: ${p.he}`);
    assert.ok(p.en.length > 1, `English: ${p.en}`);
    assert.ok(!seen.has(p.text), `repeated: ${p.text}`);
    seen.add(p.text);
  }
  assert.ok(JA.groups.some((g) => g.id === 'help' && /110/.test(g.note) && /119/.test(g.note)), 'emergency numbers');
});

test('phrasebook: search in Hebrew, English, Japanese and romaji without long marks', async () => {
  const { JA } = await import('../phrases-ja.js');
  const { allPhrases, search, phrasebooksFor } = await import('../phrasebook.js');
  const all = allPhrases(JA);
  assert.equal(search(all, '').length, all.length);
  assert.ok(search(all, 'שירותים').some((p) => p.text === 'トイレはどこですか？'));
  assert.ok(search(all, 'toilet').some((p) => p.say === 'toire wa doko desu ka?'));
  assert.ok(search(all, 'arigato').some((p) => p.say === 'arigatō gozaimasu'), 'ō found by o');
  assert.ok(search(all, '駅').length >= 2);
  assert.equal(search(all, 'zzzz').length, 0);
  assert.deepEqual(phrasebooksFor(['ja']).map((b) => b.lang), ['ja']);
  assert.deepEqual(phrasebooksFor(['ko', null]), []);
  assert.deepEqual(phrasebooksFor(undefined), []);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { estimate, money, PRICES } from '../trip-costs.js';

test('estimate: chat, listening and translations at list prices', () => {
  const e = estimate({ chat_in: 8229, chat_out: 69, listen_seconds: 3600, tr_in: 1_000_000, tr_out: 0, tr_untracked: 0 });
  assert.ok(Math.abs(e.chat - (8229 * 0.1 + 69 * 0.5) / 1e6) < 1e-12);
  assert.ok(Math.abs(e.listen - 0.22) < 1e-12);
  assert.ok(Math.abs(e.tr - 0.10) < 1e-12);
  assert.ok(Math.abs(e.total - (e.chat + e.listen + e.tr)) < 1e-12);
});

test('estimate: older translations without tokens are guessed', () => {
  const e = estimate({ tr_untracked: 10 });
  assert.ok(Math.abs(e.tr - 10 * (PRICES.trInGuess * 0.1 + PRICES.trOutGuess * 0.5) / 1e6) < 1e-12);
  assert.deepEqual(estimate(undefined), { chat: 0, listen: 0, tr: 0, total: 0 });
});

test('money', () => {
  assert.equal(money(0), '$0');
  assert.equal(money(0.0009), 'under $0.01');
  assert.equal(money(1.234), '$1.23');
});

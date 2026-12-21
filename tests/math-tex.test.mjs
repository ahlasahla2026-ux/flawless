// The written questions write fractions in TeX ($\frac{5}{x − 4}$); math-tex.js draws them as TeX,
// and the bank's plain math ($1/(2x)$, $x² − 9$) as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../math-tex.js';

const { toTex, rawTex } = globalThis.MathlyTex;

test('TeX fractions from the written questions become TeX MathJax can read', () => {
  assert.equal(rawTex('\\frac{5}{x − 4}'), '\\frac{5}{x - 4}');
  assert.equal(rawTex('\\frac{x}{x² − 9}'), '\\frac{x}{x^{2} - 9}');
  assert.equal(rawTex('\\frac{x² − 4}{x + 1} · \\frac{x² + x}{x + 2}'), '\\frac{x^{2} - 4}{x + 1} \\cdot \\frac{x^{2} + x}{x + 2}');
  assert.equal(rawTex('y = \\frac{1}{2}x² − 8'), 'y = \\frac{1}{2}x^{2} - 8');
});

test('plain bank math is read as before', () => {
  assert.equal(toTex('1/(2x) + 3'), '\\frac{1}{2x} + 3');
  assert.equal(toTex('x² − 2x − 15'), 'x^{2} - 2x - 15');
});

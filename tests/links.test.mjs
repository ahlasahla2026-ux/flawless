import test from 'node:test';
import assert from 'node:assert/strict';
import { normalUrl, safeUrl, hostOf } from '../places.js';

test('links: web addresses only, https added when missing', () => {
  assert.equal(normalUrl('www.osakacastle.net/english/'), 'https://www.osakacastle.net/english/');
  assert.equal(normalUrl('  https://www.jreast.co.jp/e/  '), 'https://www.jreast.co.jp/e/');
  assert.equal(normalUrl('http://example.jp'), 'http://example.jp/');
  assert.equal(normalUrl(null), null, 'cancelled');
  assert.equal(normalUrl('https://'), '', 'left as the hint');
  for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'mailto:a@b.com', 'ftp://x.jp', 'osaka castle', 'https://user:pw@evil.jp', 'file:///etc/passwd']) {
    assert.equal(normalUrl(bad), '', bad);
  }
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl(`https://a.jp/${'x'.repeat(600)}`), '');
  assert.equal(hostOf('https://www.osakacastle.net/english/'), 'osakacastle.net');
  assert.equal(hostOf('nonsense'), '');
});

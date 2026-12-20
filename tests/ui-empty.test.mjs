import test from 'node:test';
import assert from 'node:assert/strict';

// A stand-in for the browser's DOM methods, which write null as the text "null".
class Element {
  constructor() { this.kids = []; }
  append(...n) { this.kids.push(...n.map(String)); }
  prepend(...n) { this.kids.unshift(...n.map(String)); }
  replaceChildren(...n) { this.kids = n.map(String); }
  before(...n) { this.prev = n.map(String); }
  after(...n) { this.next = n.map(String); }
  replaceWith(...n) { this.with = n.map(String); }
}
class DocumentFragment extends Element {}
// DocumentFragment inherits, so give it its own copies as browsers do.
for (const k of ['append', 'prepend', 'replaceChildren']) DocumentFragment.prototype[k] = Element.prototype[k];

test('append, prepend, replaceChildren, before, after, replaceWith skip null, undefined and false', async () => {
  globalThis.Element = Element;
  globalThis.DocumentFragment = DocumentFragment;
  const { skipEmptyChildren } = await import('../ui.js');
  skipEmptyChildren(); // a second call changes nothing
  const e = new Element();
  e.append('a', null, undefined, false, 0, '', ['b', [null, 'c']]);
  assert.deepEqual(e.kids, ['a', '0', '', 'b', 'c']);
  e.prepend(null, 'z');
  assert.equal(e.kids[0], 'z');
  e.replaceChildren(null, 'only', undefined);
  assert.deepEqual(e.kids, ['only']);
  e.before(false, 'p'); e.after(null, 'n'); e.replaceWith(undefined, 'w');
  assert.deepEqual([e.prev, e.next, e.with], [['p'], ['n'], ['w']]);
  const f = new DocumentFragment();
  f.append(null, 'x');
  assert.deepEqual(f.kids, ['x']);
});

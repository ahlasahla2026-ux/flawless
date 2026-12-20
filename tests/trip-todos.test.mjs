import test from 'node:test';
import assert from 'node:assert/strict';

test('to-dos: open first by due date (none last), then done', async () => {
  globalThis.document ??= undefined;
  const { sortTodos, openCount } = await import('../trip-todos.js');
  const t = [
    { id: 'a', done: true, due_on: '2027-01-01', created_at: '1' },
    { id: 'b', done: false, due_on: null, created_at: '2' },
    { id: 'c', done: false, due_on: '2027-04-01', created_at: '3' },
    { id: 'd', done: false, due_on: '2027-03-01', created_at: '4' },
    { id: 'e', done: false, due_on: null, created_at: '1' },
  ];
  assert.deepEqual(sortTodos(t).map((x) => x.id), ['d', 'c', 'e', 'b', 'a']);
  assert.equal(openCount(t), 4);
});

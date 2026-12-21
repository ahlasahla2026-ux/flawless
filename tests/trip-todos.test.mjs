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

test('to-dos: grouped by place in plan order, the whole trip first, ideas last', async () => {
  globalThis.document ??= undefined;
  const { groupByPlace } = await import('../trip-todos.js');
  const items = [
    { id: 'idea', day: null, at: null, title: 'Ghibli' },
    { id: 'd2', day: '2027-04-09', at: '10:00:00', title: 'Osaka Castle' },
    { id: 'd1b', day: '2027-04-08', at: '19:45:00', title: 'Landing' },
    { id: 'd1a', day: '2027-04-08', at: '09:00:00', title: 'Packing' },
    { id: 'none', day: '2027-04-10', at: null, title: 'Nothing to do here' },
  ];
  const todos = [
    { id: 1, plan_id: 'd2' }, { id: 2, plan_id: null }, { id: 3, plan_id: 'idea' },
    { id: 4, plan_id: 'd1b' }, { id: 5, plan_id: 'gone' }, { id: 6, plan_id: 'd1a' }, { id: 7, plan_id: 'd2' },
  ];
  const g = groupByPlace(todos, items);
  assert.deepEqual(g.map((x) => x.item?.id ?? 'trip'), ['trip', 'd1a', 'd1b', 'd2', 'idea']);
  assert.deepEqual(g[0].todos.map((t) => t.id), [2, 5], 'no place, or a place that is gone: the whole trip');
  assert.deepEqual(g[3].todos.map((t) => t.id), [1, 7]);
  assert.deepEqual(groupByPlace([], items), []);
});

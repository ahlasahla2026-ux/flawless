import test from 'node:test';
import assert from 'node:assert/strict';

const load = () => import('../trip-people.js');

test('people: send the first spot, then at most once a minute when moved, or every 5 minutes', async () => {
  const { shouldSend } = await load();
  const here = { lat: 35.0116, lng: 135.7681 };
  const near = { lat: 35.0117, lng: 135.7681 };   // about 11 m
  const far = { lat: 35.0130, lng: 135.7681 };    // about 155 m
  assert.equal(shouldSend(null, here, 0), true);
  const last = { ...here, t: 0 };
  assert.equal(shouldSend(last, far, 30_000), false, 'not twice in a minute');
  assert.equal(shouldSend(last, far, 61_000), true, 'moved, a minute on');
  assert.equal(shouldSend(last, near, 61_000), false, 'barely moved');
  assert.equal(shouldSend(last, near, 5 * 60_000), true, 'every 5 minutes anyway');
});

test('people: distance, time ago, initials', async () => {
  const { metres, ago, initials } = await load();
  assert.ok(Math.abs(metres({ lat: 0, lng: 0 }, { lat: 0, lng: 1 }) - 111195) < 50);
  const now = Date.parse('2027-04-10T10:00:00Z');
  assert.equal(ago('2027-04-10T09:59:40Z', now), 'just now');
  assert.equal(ago('2027-04-10T09:56:00Z', now), '4 min ago');
  assert.equal(ago('2027-04-10T07:30:00Z', now), '2 h ago');
  assert.equal(ago('2027-04-09T07:30:00Z', now), 'over a day ago');
  assert.equal(initials('Eyal Shwartzman'), 'ES');
  assert.equal(initials('yoav'), 'YO');
  assert.equal(initials('  '), '?');
  assert.equal(initials('<b>x</b> y'), '<Y', 'only letters taken, shown as text');
});

test('people: sharing ends a day after the trip', async () => {
  const { tripOver } = await load();
  const trip = { starts_on: '2027-04-08', ends_on: '2027-04-28' };
  assert.equal(tripOver(trip, '2026-12-20'), false, 'before the trip: can try it out');
  assert.equal(tripOver(trip, '2027-04-29'), false, 'the day after');
  assert.equal(tripOver(trip, '2027-04-30'), true);
  assert.equal(tripOver({ starts_on: '2027-04-08', ends_on: null }, '2027-04-09'), false);
  assert.equal(tripOver({}, '2027-04-09'), false);
});

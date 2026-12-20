// Tests for places.js (the trip map's helpers). Run: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCoords, searchTerms, findPlace, mapStops, dayColor, IDEA_COLOR, directionsLink, hasSpot } from '../places.js';

test('parseCoords reads typed coordinates and Google Maps links', () => {
  assert.deepEqual(parseCoords('35.6812, 139.7671'), { lat: 35.6812, lng: 139.7671 });
  assert.deepEqual(parseCoords('-33.86 151.21'), { lat: -33.86, lng: 151.21 });
  assert.deepEqual(parseCoords('https://www.google.com/maps/place/Tokyo+Tower/@35.6585805,139.7454329,17z/data=x'),
    { lat: 35.6585805, lng: 139.7454329 });
  assert.deepEqual(parseCoords('https://maps.google.com/?q=34.9671,135.7727'), { lat: 34.9671, lng: 135.7727 });
  assert.equal(parseCoords('Ghibli Museum, Mitaka'), null);
  assert.equal(parseCoords('120.5, 10'), null); // latitude out of range
  assert.equal(parseCoords(''), null);
  assert.equal(parseCoords(null), null);
});

test('searchTerms adds the destination only when the place lacks it', () => {
  assert.deepEqual(searchTerms('Ghibli Museum', 'Tokyo'), ['Ghibli Museum', 'Ghibli Museum, Tokyo']);
  assert.deepEqual(searchTerms('Senso-ji, Tokyo', 'tokyo'), ['Senso-ji, Tokyo']);
  assert.deepEqual(searchTerms('Fushimi Inari', ''), ['Fushimi Inari']);
  assert.deepEqual(searchTerms('  ', 'Tokyo'), []);
});

const reply = (rows, ok = true, status = 200) => ({ ok, status, json: async () => rows });

test('findPlace takes typed coordinates without asking the map search', async () => {
  let calls = 0;
  const spot = await findPlace('35.1, 135.2', 'Kyoto', { fetchFn: async () => { calls += 1; return reply([]); } });
  assert.deepEqual(spot, { lat: 35.1, lng: 135.2, label: 'Coordinates as typed' });
  assert.equal(calls, 0);
});

test('findPlace tries the place, then the place with the destination', async () => {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    return reply(urls.length === 1 ? [] : [{ lat: '35.696', lon: '139.570', display_name: 'Ghibli Museum, Mitaka, Tokyo, Japan' }]);
  };
  const spot = await findPlace('Ghibli Museum', 'Tokyo', { fetchFn });
  assert.deepEqual(spot, { lat: 35.696, lng: 139.57, label: 'Ghibli Museum, Mitaka, Tokyo, Japan' });
  assert.equal(urls.length, 2);
  assert.match(urls[0], /^https:\/\/nominatim\.openstreetmap\.org\/search\?q=Ghibli\+Museum&format=jsonv2&limit=1/);
  assert.match(urls[1], /q=Ghibli\+Museum%2C\+Tokyo/);
});

test('findPlace keeps requests at least a second apart', async () => {
  const times = [];
  const fetchFn = async () => { times.push(Date.now()); return reply([]); };
  await findPlace('Nowhere one', '', { fetchFn });
  await findPlace('Nowhere two', '', { fetchFn });
  assert.equal(times.length, 2);
  assert.ok(times[1] - times[0] >= 1050, `only ${times[1] - times[0]} ms apart`);
});

test('findPlace says null when nothing matched and throws when the search failed', async () => {
  assert.equal(await findPlace('Zzzzqqq', '', { fetchFn: async () => reply([]) }), null);
  await assert.rejects(findPlace('Somewhere', '', { fetchFn: async () => reply(null, false, 429) }), /429/);
});

test('mapStops numbers each day in plan order, colours by day, and lists places with no spot', () => {
  const days = ['2027-04-01', '2027-04-02'];
  const items = [
    { id: 'a', day: '2027-04-01', title: 'Hotel', place: 'Shinjuku', lat: 35.69, lng: 139.70 },
    { id: 'b', day: '2027-04-01', title: 'Lunch', place: 'Somewhere odd', lat: null, lng: null },
    { id: 'c', day: '2027-04-01', title: 'Tower', place: 'Tokyo Tower', lat: 35.66, lng: 139.75 },
    { id: 'd', day: '2027-04-02', title: 'Train', place: null, lat: null, lng: null },
    { id: 'e', day: '2027-04-02', title: 'Temple', place: 'Senso-ji', lat: 35.71, lng: 139.80 },
    { id: 'f', day: null, title: 'Idea', place: 'Ghibli Museum', lat: 35.70, lng: 139.57 },
  ];
  const { stops, missing } = mapStops(items, days);
  assert.deepEqual(stops.map((s) => [s.item.id, s.number, s.color]), [
    ['a', 1, dayColor(0)], ['c', 2, dayColor(0)], ['e', 1, dayColor(1)], ['f', null, IDEA_COLOR],
  ]);
  assert.deepEqual(missing.map((i) => i.id), ['b']); // 'd' has no place, so nothing to find
});

test('hasSpot needs both coordinates', () => {
  assert.equal(hasSpot({ lat: 0, lng: 0 }), true);
  assert.equal(hasSpot({ lat: null, lng: 1 }), false);
  assert.equal(hasSpot({}), false);
});

test('dayColor repeats after the palette and ideas are grey', () => {
  assert.equal(dayColor(8), dayColor(0));
  assert.equal(dayColor(-1), IDEA_COLOR);
});

test('directionsLink uses coordinates', () => {
  assert.equal(directionsLink(35.1, 135.2), 'https://www.google.com/maps/dir/?api=1&destination=35.1,135.2');
});

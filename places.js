// Places on a trip's map: where a plan item is, found once and kept on the item
// (trip_plan.lat, lng, geo_label; supabase/migrations/0023_trip_plan_places.sql).
//
// Finding a place uses OpenStreetMap's free Nominatim service, which asks for
// at most one request a second, results kept (not asked again), and no search
// as you type. So a place is looked up only when the admin saves it (or taps
// "Find the places"), one at a time, and the answer is stored with the item.
// A place typed as coordinates ("35.68, 139.76") or pasted as a Google Maps link
// needs no lookup at all.
//
// Nothing here touches the page, so it can be tested with plain Node (tests/).

export const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const GAP_MS = 1100; // a little over Nominatim's one request a second

const inRange = (lat, lng) =>
  Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180;

// "35.6812, 139.7671", or a Google Maps link with "@35.68,139.76,15z" or
// "?q=35.68,139.76" in it. Returns { lat, lng } or null.
export function parseCoords(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const patterns = [
    /^(-?\d{1,2}(?:\.\d+)?)\s*[,\s]\s*(-?\d{1,3}(?:\.\d+)?)$/, // the whole text is two numbers
    /@(-?\d{1,2}\.\d+),(-?\d{1,3}\.\d+)/, // google.com/maps/place/.../@lat,lng,zoom
    /[?&](?:q|query|ll|destination)=(-?\d{1,2}\.\d+)(?:,|%2C)\s*(-?\d{1,3}\.\d+)/i,
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (inRange(lat, lng)) return { lat, lng };
    }
  }
  return null;
}

// The searches to try for a place, best first: the place as typed, then with
// the trip's destination added (a museum name alone can match another city).
export function searchTerms(place, destination) {
  const p = String(place || '').trim();
  const d = String(destination || '').trim();
  if (!p) return [];
  const terms = [p];
  if (d && !p.toLowerCase().includes(d.toLowerCase())) terms.push(`${p}, ${d}`);
  return terms;
}

// One request at a time, at least GAP_MS apart, for this whole page.
let lastAt = 0;
let chain = Promise.resolve();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function spaced(fn) {
  const run = chain.then(async () => {
    const gap = lastAt + GAP_MS - Date.now();
    if (gap > 0) await wait(gap);
    try { return await fn(); } finally { lastAt = Date.now(); }
  });
  chain = run.catch(() => {});
  return run;
}

// Where is this place? Returns { lat, lng, label } or null when nothing matched.
// Throws when the lookup itself failed (offline, the service said no), so the
// caller can tell "not found" from "try again later".
export async function findPlace(place, destination, { fetchFn = globalThis.fetch, lang = 'en' } = {}) {
  const direct = parseCoords(place);
  if (direct) return { ...direct, label: 'Coordinates as typed' };
  for (const term of searchTerms(place, destination)) {
    const url = `${NOMINATIM}?${new URLSearchParams({ q: term, format: 'jsonv2', limit: '1', 'accept-language': lang })}`;
    const res = await spaced(() => fetchFn(url, { headers: { Accept: 'application/json' } }));
    if (!res.ok) throw new Error(`The map search answered ${res.status}`);
    const rows = await res.json();
    const hit = Array.isArray(rows) ? rows[0] : null;
    const lat = Number(hit?.lat);
    const lng = Number(hit?.lon);
    if (hit && inRange(lat, lng)) {
      return { lat, lng, label: String(hit.display_name || term).slice(0, 300) };
    }
  }
  return null;
}

// A colour per trip day, the same on the map and in the list.
export const DAY_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#65a30d'];
export const IDEA_COLOR = '#64748b';
export function dayColor(index) {
  return index < 0 ? IDEA_COLOR : DAY_COLORS[index % DAY_COLORS.length];
}

export const hasSpot = (i) => i.lat != null && i.lng != null && inRange(Number(i.lat), Number(i.lng));

// The plan's items as map stops: per day in plan order (time, then as added),
// numbered 1, 2, 3 within the day; ideas (no day) after, with no number.
// days: the trip's days ("YYYY-MM-DD") in order, so a day's colour matches its card.
export function mapStops(items, days) {
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const stops = [];
  const missing = [];
  for (const day of [...days, null]) {
    const ofDay = items.filter((i) => (i.day || null) === day);
    let n = 0;
    for (const item of ofDay) {
      if (!hasSpot(item)) {
        if (item.place) missing.push(item);
        continue;
      }
      n += 1;
      const index = day ? dayIndex.get(day) : -1;
      stops.push({ item, day, number: day ? n : null, color: dayColor(index ?? -1), lat: Number(item.lat), lng: Number(item.lng) });
    }
  }
  return { stops, missing };
}

// Directions to a spot in Google Maps (opens the app on a phone), by coordinates.
export function directionsLink(lat, lng) {
  return `https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`;
}

// A web address typed or pasted for a link: http(s) only, "www.x.jp" gets https://.
// Returns '' when it isn't a web address, null when cancelled.
export function normalUrl(text) {
  if (text === null || text === undefined) return null;
  let t = String(text).trim();
  if (!t || t === 'https://') return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(t)) t = `https://${t}`;
  return safeUrl(t) || '';
}
// The address when it's a plain http(s) web address, else ''.
export function safeUrl(url) {
  try {
    const u = new URL(String(url || ''));
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !u.hostname.includes('.') || u.username || u.password
      || String(url).length > 500) return '';
    return u.href;
  } catch {
    return '';
  }
}
export const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };

// "People" on a trip: one map of where everyone on the trip is (0034).
//
// Sharing is opt-in, person by person, on each phone: "Share my location with the
// trip" asks the browser for this phone's location and sends it while flawless is
// open (from when the app opens, on later days too); "Stop sharing" stops and removes
// it from the map at once. A web app can't send its location when it's closed, so a
// spot shows when it was last sent. Only the latest spot is kept, nothing older than a day is shown, and sharing
// ends with the trip. Only the people on the trip see it; the database enforces that.
import { el, toast, todayIso, daysBetween } from './ui.js';
import { makeTripMap } from './tripmap.js';

const REFRESH_MS = 30_000;          // the People tab looks again this often
const SEND_EVERY_MS = 60_000;       // a spot is sent at most once a minute...
const SEND_ANYWAY_MS = 5 * 60_000;  // ...or after 5 minutes even when nobody moved
const MOVED_M = 30;                 // ...when this phone moved at least this far
const STALE_MS = 30 * 60_000;       // older than this: the pin is greyed

const KEY = (tripId) => `flawless.shareLocation.${tripId}`;
const COLORS = ['#e4572e', '#17bebb', '#76b041', '#a259ff', '#ff9f1c', '#2e86ab', '#d81159', '#6c757d'];

function wishGet(tripId) {
  try { return localStorage.getItem(KEY(tripId)) === '1'; } catch { return false; }
}
function wishSet(tripId, on) {
  try {
    if (on) localStorage.setItem(KEY(tripId), '1');
    else localStorage.removeItem(KEY(tripId));
  } catch { /* private mode: sharing lasts until the page closes */ }
}

// Metres between two spots (haversine).
export function metres(a, b) {
  const r = 6371000;
  const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Whether a new spot should be sent, given the last one sent ({ lat, lng, t }).
export function shouldSend(last, spot, now) {
  if (!last) return true;
  const since = now - last.t;
  if (since < SEND_EVERY_MS) return false;
  return since >= SEND_ANYWAY_MS || metres(last, spot) >= MOVED_M;
}

// "just now", "4 min ago", "2 h ago", "yesterday"
export function ago(iso, now = Date.now()) {
  const ms = now - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const min = Math.floor(ms / 60000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return 'over a day ago';
}

export function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/).filter(Boolean);
  const letters = parts.length > 1 ? parts[0][0] + parts[parts.length - 1][0] : (parts[0] || '?').slice(0, 2);
  return letters.toUpperCase();
}

function colorOf(id) {
  let h = 0;
  for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

// Whether sharing can still start: until a day after the trip's last day.
export function tripOver(trip, today = todayIso()) {
  const end = trip.ends_on || trip.starts_on;
  return !!end && daysBetween(end, today) > 1;
}

// One sharer for the whole app: sends this phone's spot for one trip while it runs.
let sharer = null; // { supabase, tripId, watchId, last, state, error, listeners }

function emit() {
  for (const f of sharer?.listeners || []) f();
}

async function send(spot) {
  const s = sharer;
  if (!s || s.sending) return;
  s.sending = true;
  const { error } = await s.supabase.rpc('trip_share_location', {
    p_trip: s.tripId, p_lat: spot.lat, p_lng: spot.lng, p_accuracy: spot.accuracy,
  });
  s.sending = false;
  if (sharer !== s) return;
  if (error) {
    if (/ended/i.test(error.message || '')) {
      wishSet(s.tripId, false);
      s.error = 'This trip has ended, so sharing is off.';
      stopWatching();
      return;
    }
    s.error = 'Couldn\u2019t send your location. Trying again soon.';
  } else {
    s.last = { lat: spot.lat, lng: spot.lng, t: Date.now() };
    s.sentAt = new Date().toISOString();
    s.error = null;
  }
  emit();
}

// Start (or keep) sending this phone's spot for this trip.
export function startSharing(supabase, tripId) {
  if (sharer && sharer.tripId === tripId && sharer.watchId != null) return true;
  stopWatching();
  if (!navigator.geolocation) return false;
  const listeners = sharer?.tripId === tripId ? sharer.listeners : new Set();
  sharer = { supabase, tripId, watchId: null, last: null, sentAt: null, error: null, listeners, sending: false };
  const s = sharer;
  s.watchId = navigator.geolocation.watchPosition((pos) => {
    if (sharer !== s) return;
    const spot = { lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy };
    if (shouldSend(s.last, spot, Date.now())) send(spot);
  }, (err) => {
    if (sharer !== s) return;
    if (err.code === 1) { // PERMISSION_DENIED
      wishSet(tripId, false);
      s.error = 'Location is off for this site. Turn it on in your browser\u2019s settings, then try again.';
      stopWatching();
    } else {
      s.error = 'Can\u2019t find this phone\u2019s location right now.';
      emit();
    }
  }, { enableHighAccuracy: true, maximumAge: 30_000, timeout: 60_000 });
  emit();
  return true;
}

// Stop the GPS. The wish stays, so it starts again when the app next opens.
export function stopWatching() {
  if (!sharer) return;
  if (sharer.watchId != null) navigator.geolocation?.clearWatch(sharer.watchId);
  sharer.watchId = null;
  emit();
}

// On opening a trip: carry on sharing if this phone was sharing it.
export function resumeSharing(supabase, trip) {
  if (!wishGet(trip.id)) return;
  if (sharer?.watchId != null && sharer.tripId !== trip.id) return; // one trip at a time
  if (tripOver(trip)) { wishSet(trip.id, false); return; }
  startSharing(supabase, trip.id);
}

// Turn sharing off for this trip: stop, and take this person off the map now.
export async function turnOff(supabase, tripId) {
  wishSet(tripId, false);
  if (sharer?.tripId === tripId) {
    stopWatching();
    sharer.last = null;
    sharer.sentAt = null;
    sharer.error = null;
  }
  const { error } = await supabase.rpc('trip_stop_sharing', { p_trip: tripId });
  if (error) toast('Couldn\u2019t take your location off the map. Try again.', true);
  emit();
}

export const isSharing = (tripId) => wishGet(tripId) && sharer?.tripId === tripId && sharer.watchId != null;

// The People tab. Returns { node, stop } — stop() ends its refreshing and its map.
export function peopleTab({ supabase, trip }) {
  let ctl = null;
  let timer = null;
  let stopped = false;
  let fitted = false;
  let people = [];
  const listener = () => drawShare();
  if (!sharer || sharer.tripId !== trip.id) {
    // Keep a place for listeners even before sharing starts on this trip.
    if (!sharer || sharer.watchId == null) {
      sharer = { supabase, tripId: trip.id, watchId: null, last: null, sentAt: null, error: null, listeners: new Set(), sending: false };
    }
  }
  sharer.listeners.add(listener);

  const shareBox = el('section', { class: 'panel tshare' });
  const box = el('div', { class: 'tmap-box', role: 'region', 'aria-label': 'Map of where everyone on the trip is' });
  const status = el('p', { class: 'tmap-status', role: 'status' });
  const list = el('ul', { class: 'plist' });
  const node = el('div', { class: 'tpeople' },
    shareBox,
    el('section', { class: 'panel tmap' }, box, status),
    el('section', { class: 'panel tday' },
      el('div', { class: 'tday-head' }, el('div', {}, el('div', { class: 'tday-num' }, '\uD83D\uDC65 On this trip'),
        el('div', { class: 'tday-date' }, 'Only the people on this trip see this'))),
      list));

  function drawShare() {
    if (stopped) return;
    const on = isSharing(trip.id);
    const err = sharer?.tripId === trip.id ? sharer.error : null;
    const over = tripOver(trip);
    shareBox.replaceChildren(
      el('div', { class: 'tshare-head' }, on ? '\uD83D\uDCCD You\u2019re sharing your location' : '\uD83D\uDCCD Your location isn\u2019t shared'),
      on ? el('p', { class: 'tshare-sub' },
        sharer.sentAt ? `Last sent ${ago(sharer.sentAt)}. ` : 'Finding this phone\u2026 ',
        'It updates while flawless is open on this phone.')
        : el('p', { class: 'tshare-sub' }, over
          ? 'This trip has ended, so sharing is off.'
          : 'Everyone on this trip will see where this phone is while flawless is open. You can stop at any time.'),
      err ? el('p', { class: 'tshare-err', role: 'alert' }, err) : null,
      on
        ? el('button', { type: 'button', class: 'secondary', onclick: async (e) => {
          e.currentTarget.disabled = true;
          await turnOff(supabase, trip.id);
          refresh();
        } }, 'Stop sharing')
        : over ? null : el('button', { type: 'button', onclick: () => {
          if (!startSharing(supabase, trip.id)) {
            toast('This browser can\u2019t share its location', true);
            return;
          }
          wishSet(trip.id, true);
          if (sharer) sharer.error = null;
          drawShare();
          setTimeout(refresh, 4000);
        } }, '\uD83D\uDCCD Share my location with the trip'));
  }

  function row(p) {
    const sharing = p.lat != null;
    return el('li', {},
      el('button', {
        type: 'button', class: 'prow', disabled: !sharing,
        onclick: () => ctl?.focusPerson(p.user_id),
      },
      el('span', { class: 'pdot' + (p.stale ? ' stale' : ''), style: `--c:${p.color}`, 'aria-hidden': 'true' }, p.initials),
      el('span', { class: 'ptext' },
        el('span', { class: 'pname' }, p.me ? `${p.name} (you)` : p.name,
          p.role === 'planner' ? el('span', { class: 'prole' }, 'Planner') : null),
        el('span', { class: 'psub' }, sharing ? `\uD83D\uDCCD ${p.when}` : 'Not sharing'))));
  }

  async function refresh() {
    if (stopped) return;
    const { data, error } = await supabase.rpc('trip_people', { p_trip: trip.id });
    if (stopped) return;
    if (error) {
      status.textContent = error.code === 'PGRST202' || /does not exist|Could not find/i.test(error.message || '')
        ? 'Sharing locations isn\u2019t switched on yet.'
        : 'Couldn\u2019t load where everyone is. Trying again soon.';
      return;
    }
    const now = Date.now();
    people = (Array.isArray(data) ? data : []).map((p) => ({
      ...p,
      name: p.name || 'Someone',
      initials: initials(p.name),
      color: p.me ? '#2563eb' : colorOf(p.user_id),
      stale: p.updated_at ? now - new Date(p.updated_at).getTime() > STALE_MS : false,
      when: p.updated_at
        ? [`Updated ${ago(p.updated_at, now)}`, p.accuracy_m ? `within about ${p.accuracy_m} m` : null].filter(Boolean).join(' \u00b7 ')
        : '',
    }));
    list.replaceChildren(...people.map(row));
    drawPins();
    drawShare();
  }

  // The people who share, on the map (once the map has loaded).
  function drawPins() {
    const onMap = people.filter((p) => p.lat != null);
    if (mapFailed) return;
    status.textContent = !ctl ? 'Loading the map\u2026'
      : onMap.length ? '' : 'Nobody is sharing their location yet.';
    if (!ctl) return;
    ctl.people(onMap, { fit: !fitted && onMap.length > 0 });
    if (onMap.length) fitted = true;
  }

  let mapFailed = false;
  drawShare();
  refresh();
  makeTripMap(box, {}).then((c) => {
    if (stopped) { c.remove(); return; }
    ctl = c;
    drawPins();
  }).catch(() => {
    mapFailed = true;
    status.textContent = 'The map couldn\u2019t load. The list below still works.';
  });
  timer = setInterval(() => { if (!document.hidden) refresh(); }, REFRESH_MS);

  return {
    node,
    stop() {
      stopped = true;
      clearInterval(timer);
      sharer?.listeners.delete(listener);
      if (ctl) { ctl.remove(); ctl = null; }
    },
  };
}

// The map on a trip's screen (trip.js): every plan item that has a spot, as a
// numbered pin in its day's colour, with a dashed line through each day's stops
// in plan order. Tapping a pin shows the item and a directions link.
//
// Maps come from OpenStreetMap: free, no key. Leaflet (the map library) is kept
// in this repository (vendor/leaflet, BSD-2-Clause) and loaded only when a trip
// is opened.
//
// The base map is drawn with English labels where OpenStreetMap has an English
// name, and the local name otherwise (Japanese in Japan): vector tiles from
// VersaTiles (free, no key), drawn by MapLibre (vendor/maplibre) under Leaflet's
// pins, with mapstyle.js turning the labels to English. When that can't run (no
// WebGL, an old phone, the style didn't load), the map falls back to OpenStreetMap's
// own picture tiles, whose labels are in the local language.
//
// Map tiles are never saved for offline use (the tile services' rules don't allow
// it), so the map needs a connection; the list doesn't.
import { el } from './ui.js';
import { directionsLink } from './places.js';
import { STYLE_URL, englishLabels } from './mapstyle.js';

const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';
const VERSATILES = '<a href="https://versatiles.org" target="_blank" rel="noopener">VersaTiles</a>';
const VECTOR_WAIT_MS = 8000; // past this, show the picture tiles instead

// Adds a script once and resolves when it has run.
const scripts = new Map();
function loadScript(src) {
  if (!scripts.has(src)) {
    scripts.set(src, new Promise((resolve, reject) => {
      const script = el('script', { src });
      script.addEventListener('load', resolve);
      script.addEventListener('error', () => { scripts.delete(src); script.remove(); reject(new Error('The map couldn\u2019t load')); });
      document.head.append(script);
    }));
  }
  return scripts.get(src);
}
function loadCss(href) {
  if (!document.querySelector(`link[href="${href}"]`)) document.head.append(el('link', { rel: 'stylesheet', href }));
}

export async function loadLeaflet() {
  if (window.L) return window.L;
  loadCss('/vendor/leaflet/leaflet.css');
  await loadScript('/vendor/leaflet/leaflet.js');
  if (!window.L) throw new Error('no map library');
  return window.L;
}

function hasWebGL() {
  try {
    const canvas = document.createElement('canvas');
    return !!(canvas.getContext('webgl2') || canvas.getContext('webgl'));
  } catch {
    return false;
  }
}

// The English base map as a Leaflet layer, or null when it can't be drawn here.
let englishStyle = null;
async function englishBaseLayer(L) {
  if (!hasWebGL()) return null;
  loadCss('/vendor/maplibre/maplibre-gl.css');
  await loadScript('/vendor/maplibre/maplibre-gl.js');
  await loadScript('/vendor/maplibre/leaflet-maplibre-gl.js');
  if (!window.maplibregl || !L.maplibreGL) return null;
  if (!englishStyle) {
    const res = await fetch(STYLE_URL);
    if (!res.ok) return null;
    englishStyle = englishLabels(await res.json());
  }
  return L.maplibreGL({ style: englishStyle, attributionControl: false, interactive: false });
}

const timeout = (ms) => new Promise((resolve) => setTimeout(() => resolve(null), ms));

const hhmm = (t) => (t ? t.slice(0, 5) : '');

// box: an empty element for the map. Returns a controller:
//   show(stops)   draw these stops (from places.mapStops) and fit them in view
//   focus(id)     pan to one item's pin (never zooming), mark it and open it
//   select(id)    mark one item's pin (or none)
//   pick(onPick)  planners: the next tap on the map is a spot, onPick({ lat, lng }); returns cancel()
//   locate()      show where this phone is (asks for permission on first use)
//   people(list)  the people sharing where they are (trip-people.js), over the plan's pins
//   focusPerson(id) centre on one person and open them
//   highlight(id) light up one pin (or none), for the list beside the map
//   remove()      take the map down
// filesOf(id) -> { count, passes } for a plan item's files (trip-files.js); onOpenFiles(item)
// opens them. A pin with files carries a small 📎 (or 🎫 for a ticket). onOpenItem(item) opens the
// item's own page (trip.js), from "Open" in its popup.
// Zoom is the person's: the map sets it once, when it first shows (or from view, the
// zoom and spot they left it at), and after that only pans. onView({ lat, lng, zoom })
// hears every move, so the next map can open where they left this one.
export async function makeTripMap(box, { onMovePin, filesOf = () => null, onOpenFiles = null, onOpenItem = null, onSelect = null, onDay = null,
  view = null, onView = null, wheelZoom = true } = {}) {
  const L = await loadLeaflet();
  // wheelZoom false: a small map inside a page that scrolls, where the mouse wheel should
  // scroll the page past it (zoom with + and −, or by pinching).
  const map = L.map(box, { zoomControl: true, attributionControl: true, maxZoom: 19, scrollWheelZoom: wheelZoom });
  map.setView([20, 0], 2);
  // English labels when this phone can draw them; otherwise OpenStreetMap's picture tiles.
  let base = null;
  try {
    base = await Promise.race([englishBaseLayer(L), timeout(VECTOR_WAIT_MS)]);
  } catch {
    base = null;
  }
  if (base) {
    base.addTo(map);
    map.attributionControl.addAttribution(`${VERSATILES} | ${OSM}`);
  } else {
    L.tileLayer(TILES, { maxZoom: 19, attribution: OSM }).addTo(map);
  }
  const layer = L.layerGroup().addTo(map);
  const pins = new Map(); // item id -> marker
  const people = L.layerGroup().addTo(map);
  const arrows = L.layerGroup().addTo(map); // the dashed flight paths from day to day
  const folks = new Map(); // user id -> marker
  let me = null;
  let placed = false;   // the map has its first view; from now on only the person zooms
  let selected = null;  // the item whose pin is marked
  if (view && Number.isFinite(view.lat) && Number.isFinite(view.lng) && Number.isFinite(view.zoom)) {
    map.setView([view.lat, view.lng], view.zoom);
    placed = true;
  }
  map.on('moveend', () => {
    if (!placed || !onView) return;
    const c = map.getCenter();
    onView({ lat: c.lat, lng: c.lng, zoom: map.getZoom() });
  });
  const mark = () => {
    for (const [pid, m] of pins) {
      const el2 = m.getElement?.();
      el2?.classList.toggle('mpin-sel', pid === selected);
      if (pid === selected) m.setZIndexOffset?.(1500);
    }
  };
  // Leaflet measures its box when it starts; the box may not have had its size yet.
  setTimeout(() => map.invalidateSize(), 0);

  function popup(stop) {
    const i = stop.item;
    return el('div', { class: 'mpop' },
      el('div', { class: 'mpop-title' }, i.title),
      i.at || stop.day ? el('div', { class: 'mpop-when' }, [hhmm(i.at), stop.number ? `Stop ${stop.number}` : 'Idea'].filter(Boolean).join(' \u00b7 ')) : null,
      i.place ? el('div', { class: 'mpop-place' }, i.place) : null,
      i.notes ? el('div', { class: 'mpop-notes' }, i.notes.length > 160 ? `${i.notes.slice(0, 157)}\u2026` : i.notes) : null,
      filesButton(i),
      el('div', { class: 'mpop-actions' },
        onOpenItem ? el('button', { type: 'button', class: 'linkish', onclick: () => { map.closePopup(); onOpenItem(i); } }, 'Open') : null,
        el('a', { href: directionsLink(stop.lat, stop.lng), target: '_blank', rel: 'noopener noreferrer' }, 'Directions'),
        onMovePin ? el('button', { type: 'button', class: 'linkish', onclick: () => { map.closePopup(); onMovePin(i); } }, 'Move pin') : null));
  }

  // The item's files in its popup: "🎫 2 tickets · 📎 3 files", opening them.
  function filesButton(item) {
    const f = filesOf(item.id);
    if (!f || !f.count || !onOpenFiles) return null;
    const text = [f.passes ? `\uD83C\uDFAB ${f.passes === 1 ? '1 ticket' : `${f.passes} tickets`}` : null,
      f.count - f.passes ? `\uD83D\uDCCE ${f.count - f.passes === 1 ? '1 file' : `${f.count - f.passes} files`}` : null]
      .filter(Boolean).join(' \u00b7 ');
    return el('button', { type: 'button', class: 'mpop-files', onclick: () => { map.closePopup(); onOpenFiles(item); } }, text);
  }

  function icon(stop) {
    const label = stop.number ? String(stop.number) : '\u2605';
    const f = filesOf(stop.item.id);
    const badge = f && f.count ? `<i class="mpin-file">${f.passes ? '\uD83C\uDFAB' : '\uD83D\uDCCE'}</i>` : '';
    // a number or a star, and a fixed emoji: nothing typed by people
    const html = `<span class="mpin${badge ? ' has-files' : ''}" style="--c:${stop.color}"><b>${label}</b></span>${badge}`;
    return L.divIcon({ html, className: 'mpin-wrap', iconSize: [30, 30], iconAnchor: [15, 36], popupAnchor: [0, -32] });
  }

  // A day's pin (the whole trip at a glance): its number in a rounded square of the day's
  // colour, with how many places it has. Numbers only: nothing typed by people.
  // dx: moved sideways by that many pixels, so days at the same spot sit side by side.
  // dim: another day is chosen; this one stays in view, faded.
  function dayIcon(d, dx = 0, dim = false) {
    const html = `<span class="mday${dim ? ' dim' : ''}" style="--c:${d.color}"><b>${Number(d.number) || '\u2022'}</b>${d.count > 1 ? `<i>${Number(d.count)}</i>` : ''}</span>`;
    return L.divIcon({ html, className: 'mday-wrap', iconSize: [34, 34], iconAnchor: [17 - dx, 17], popupAnchor: [dx, -18] });
  }

  // Days whose pins would cover each other at this zoom (the first and last days in the
  // same city) are spread out in a row, centred on their spot. Again after every zoom.
  let dayPins = [];   // [{ d, m }] while the days are on the map
  const DAY_GAP = 38; // px between pins in a row; closer than this counts as covering
  function layoutDays() {
    if (!dayPins.length) return;
    const at = (d) => (map.latLngToContainerPoint ? map.latLngToContainerPoint([d.lat, d.lng]) : null);
    const groups = [];
    for (const pin of dayPins) {
      const pt = at(pin.d);
      const near = (g) => (pt && g.pt ? Math.hypot(pt.x - g.pt.x, pt.y - g.pt.y) < DAY_GAP
        : Math.abs(pin.d.lat - g.d.lat) < 0.01 && Math.abs(pin.d.lng - g.d.lng) < 0.01);
      const group = groups.find(near);
      if (group) group.pins.push(pin); else groups.push({ pt, d: pin.d, pins: [pin] });
    }
    for (const g of groups) {
      g.pins.forEach((pin, i) => {
        const dx = Math.round((i - (g.pins.length - 1) / 2) * DAY_GAP);
        if (pin.dx !== dx) { pin.dx = dx; pin.m.setIcon(dayIcon(pin.d, dx, pin.dim)); }
      });
    }
    drawArrows();
  }
  map.on('zoomend', () => { layoutDays(); if (!dayPins.length) drawArrows(); });

  // Day to day, in trip order: gray dashed arcs like a flight route, each ending in an
  // open arrowhead just short of the next day's pin. Drawn on the screen, again after
  // every zoom, so the curve and the gap at the pins keep their size.
  let dayOrder = [];   // every day's pin spot, in order (also the chosen day's)
  let dayFocus = null; // the chosen day, or null
  const ARC_TRIM = 22; // px left clear at each pin
  function arc(a, b) {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < ARC_TRIM * 2 + 12) return null; // the pins touch: no room for an arrow
    const bend = Math.min(len * 0.22, 140);
    const c = { x: (a.x + b.x) / 2 + (dy / len) * bend, y: (a.y + b.y) / 2 - (dx / len) * bend };
    const at = (t) => ({
      x: (1 - t) * (1 - t) * a.x + 2 * (1 - t) * t * c.x + t * t * b.x,
      y: (1 - t) * (1 - t) * a.y + 2 * (1 - t) * t * c.y + t * t * b.y,
    });
    const all = [];
    let run = 0;
    for (let k = 0; k <= 48; k++) {
      const p = at(k / 48);
      if (all.length) run += Math.hypot(p.x - all[all.length - 1].x, p.y - all[all.length - 1].y);
      all.push({ ...p, run });
    }
    const line = all.filter((p) => p.run >= ARC_TRIM && p.run <= run - ARC_TRIM);
    if (line.length < 2) return null;
    const tip = line[line.length - 1];
    const prev = line[line.length - 2];
    const ul = Math.hypot(tip.x - prev.x, tip.y - prev.y) || 1;
    const ux = (tip.x - prev.x) / ul;
    const uy = (tip.y - prev.y) / ul;
    const wing = (sign) => {
      const an = sign * 0.5; // about 28 degrees
      const rx = ux * Math.cos(an) - uy * Math.sin(an);
      const ry = ux * Math.sin(an) + uy * Math.cos(an);
      return { x: tip.x - rx * 10, y: tip.y - ry * 10 };
    };
    return { line, head: [wing(1), tip, wing(-1)] };
  }
  function drawArrows() {
    arrows.clearLayers();
    if (dayOrder.length < 2 || !map.latLngToLayerPoint || !map.layerPointToLatLng) return;
    const dxOf = new Map(dayPins.map((p) => [p.d.key, p.dx || 0]));
    const spot = (d) => { const p = map.latLngToLayerPoint([d.lat, d.lng]); return { x: p.x + (dxOf.get(d.key) || 0), y: p.y }; };
    const ll = (pts) => pts.map((p) => map.layerPointToLatLng([p.x, p.y]));
    const dim = !!dayFocus;
    const halo = { color: '#ffffff', weight: 5.5, opacity: dim ? 0.3 : 0.65, interactive: false, lineCap: 'round', lineJoin: 'round' };
    const ink = { color: '#475569', weight: 2.5, opacity: dim ? 0.4 : 0.9, interactive: false, lineCap: 'round', lineJoin: 'round' };
    for (let i = 0; i < dayOrder.length - 1; i++) {
      const path = arc(spot(dayOrder[i]), spot(dayOrder[i + 1]));
      if (!path) continue;
      const line = ll(path.line);
      const head = ll(path.head);
      L.polyline(line, halo).addTo(arrows);
      L.polyline(head, halo).addTo(arrows);
      L.polyline(line, { ...ink, dashArray: '8 7', className: 'mday-arc' }).addTo(arrows);
      L.polyline(head, { ...ink, className: 'mday-head' }).addTo(arrows);
    }
  }

  // The places themselves: a numbered pin each, a day's places joined by a dashed line.
  function addStops(stops) {
    const byDay = new Map();
    for (const s of stops) {
      const m = L.marker([s.lat, s.lng], { icon: icon(s), title: s.item.title, keyboard: true });
      m.bindPopup(() => popup(s), { maxWidth: 260 });
      if (onSelect) m.on('click', () => onSelect(s.item.id));
      m.addTo(layer);
      pins.set(s.item.id, m);
      if (s.day) {
        if (!byDay.has(s.day)) byDay.set(s.day, []);
        byDay.get(s.day).push(s);
      }
    }
    for (const dayStops of byDay.values()) {
      if (dayStops.length < 2) continue;
      L.polyline(dayStops.map((s) => [s.lat, s.lng]), {
        color: dayStops[0].color, weight: 3, opacity: 0.6, dashArray: '6 8', interactive: false,
      }).addTo(layer);
    }
  }

  // The first view picks a zoom to show these points; after that only a pan, if asked.
  function frame(points, pan) {
    if (!points.length) return;
    const bounds = L.latLngBounds(points.map((s) => [s.lat, s.lng]));
    if (!placed) {
      // The one time the map picks a zoom: its first view, to show these stops.
      if (points.length === 1) map.setView([points[0].lat, points[0].lng], 14);
      else map.fitBounds(bounds, { padding: [36, 36], maxZoom: 15 });
      placed = true;
    } else if (pan) {
      map.panTo(bounds.getCenter());
    }
  }

  // A person's pin: their initials in a circle of their colour. The initials are put in as
  // text (not HTML), since names are typed by people.
  function personIcon(p) {
    const dot = el('span', { class: 'mperson' + (p.stale ? ' stale' : '') + (p.me ? ' me' : ''), style: `--c:${p.color}` },
      el('b', {}, p.initials));
    return L.divIcon({ html: dot, className: 'mperson-wrap', iconSize: [34, 34], iconAnchor: [17, 17], popupAnchor: [0, -16] });
  }
  function personPopup(p) {
    return el('div', { class: 'mpop' },
      el('div', { class: 'mpop-title' }, p.me ? `${p.name} (you)` : p.name),
      el('div', { class: 'mpop-when' }, p.when),
      p.me ? null : el('div', { class: 'mpop-actions' },
        el('a', { href: directionsLink(p.lat, p.lng), target: '_blank', rel: 'noopener noreferrer' }, 'Directions')));
  }

  return {
    // pan: centre on these stops, at the zoom the person has (a day chosen on the map).
    show(stops, { pan = false } = {}) {
      layer.clearLayers();
      pins.clear();
      dayPins = [];
      dayOrder = [];
      dayFocus = null;
      arrows.clearLayers();
      addStops(stops);
      mark();
      frame(stops, pan);
    },
    // The days, one pin each, at one of its places, in trip order, joined by dashed arcs.
    // Tapping one calls onDay(key). focus: a chosen day: its places (stops) in place of its
    // pin, and the other days still shown, faded.
    showDays(list, { pan = false, focus = null, stops = [] } = {}) {
      layer.clearLayers();
      pins.clear();
      dayPins = [];
      dayOrder = list;
      dayFocus = focus;
      if (stops.length) addStops(stops);
      for (const d of list) {
        if (d.key === focus) continue;
        const dim = !!focus;
        const m = L.marker([d.lat, d.lng], { icon: dayIcon(d, 0, dim), title: d.title, keyboard: true, riseOnHover: true, zIndexOffset: dim ? -500 : 0 });
        if (onDay) m.on('click', () => onDay(d.key));
        m.addTo(layer);
        dayPins.push({ d, m, dx: 0, dim });
      }
      mark();
      frame(focus && stops.length ? stops : list, pan);
      layoutDays();
      if (!dayPins.length) drawArrows();
    },
    // Marks one item's pin (the place that's open, or the one tapped), or none.
    select(id) {
      selected = id || null;
      mark();
    },
    // Lights up one pin (a row pointed at in the list beside the map), or none.
    highlight(id) {
      for (const [pid, m] of pins) {
        const hot = pid === id;
        m.getElement()?.classList.toggle('mpin-hot', hot);
        m.setZIndexOffset(hot ? 2000 : pid === selected ? 1500 : 0);
      }
    },
    // popup false: just mark and pan (the place's details are already open beside the map).
    focus(id, { popup = true } = {}) {
      const m = pins.get(id);
      if (!m) return false;
      selected = id;
      mark();
      map.panTo(m.getLatLng());
      if (popup) m.openPopup();
      return true;
    },
    pick(onPick) {
      box.classList.add('picking');
      const handler = (e) => { cancel(); onPick({ lat: e.latlng.lat, lng: e.latlng.lng }); };
      function cancel() { box.classList.remove('picking'); map.off('click', handler); }
      map.on('click', handler);
      return cancel;
    },
    locate() {
      return new Promise((resolve, reject) => {
        if (!navigator.geolocation) { reject(new Error('This phone can\u2019t share its location')); return; }
        navigator.geolocation.getCurrentPosition((pos) => {
          const at = [pos.coords.latitude, pos.coords.longitude];
          if (me) me.remove();
          me = L.circleMarker(at, { radius: 8, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1 })
            .bindTooltip('You are here').addTo(map);
          map.panTo(at);
          resolve();
        }, () => reject(new Error('Location is off for this site')), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
      });
    },
    // People on the trip who share where they are (trip-people.js): a round pin with
    // their initials, greyed when the spot is old. fit: show them all, on the map's first view.
    people(list, { fit = false } = {}) {
      people.clearLayers();
      folks.clear();
      for (const p of list) {
        const m = L.marker([p.lat, p.lng], { icon: personIcon(p), title: p.name, keyboard: true, zIndexOffset: p.me ? 1000 : 500 });
        m.bindPopup(() => personPopup(p), { maxWidth: 240 });
        m.addTo(people);
        folks.set(p.user_id, m);
        if (p.accuracy_m && p.accuracy_m > 30 && p.accuracy_m < 5000) {
          L.circle([p.lat, p.lng], { radius: p.accuracy_m, color: p.color, weight: 1, opacity: 0.5, fillOpacity: 0.08, interactive: false }).addTo(people);
        }
      }
      // fit: only for the map's first view; after that the zoom is the person's.
      if (!fit || !list.length || placed) return;
      if (list.length === 1) map.setView([list[0].lat, list[0].lng], 15);
      else map.fitBounds(L.latLngBounds(list.map((p) => [p.lat, p.lng])), { padding: [40, 40], maxZoom: 16 });
      placed = true;
    },
    focusPerson(id) {
      const m = folks.get(id);
      if (!m) return false;
      map.panTo(m.getLatLng());
      m.openPopup();
      return true;
    },
    // The box changed size (the phone's pinned map shrinking or growing): keep the centre.
    resize() { map.invalidateSize(); },
    remove() { map.remove(); },
  };
}

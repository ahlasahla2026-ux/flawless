// The map on a trip's screen (trip.js): every plan item that has a spot, as a
// numbered pin in its day's colour, with a dashed line through each day's stops
// in plan order. Tapping a pin shows the item and a directions link.
//
// Maps come from OpenStreetMap: free, no key. Leaflet (the map library) is kept
// in this repository (vendor/leaflet, BSD-2-Clause) and loaded only when a trip
// is opened. Map tiles are never saved for offline use: OpenStreetMap's tile
// policy doesn't allow it, so the map needs a connection; the list doesn't.
import { el } from './ui.js';
import { directionsLink } from './places.js';

const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION = '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors';

let loading = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      if (!document.querySelector('link[data-leaflet]')) {
        document.head.append(el('link', { rel: 'stylesheet', href: '/vendor/leaflet/leaflet.css', 'data-leaflet': '' }));
      }
      const script = el('script', { src: '/vendor/leaflet/leaflet.js' });
      script.addEventListener('load', () => (window.L ? resolve(window.L) : reject(new Error('no map library'))));
      script.addEventListener('error', () => { loading = null; script.remove(); reject(new Error('The map couldn\u2019t load')); });
      document.head.append(script);
    });
  }
  return loading;
}

const hhmm = (t) => (t ? t.slice(0, 5) : '');

// box: an empty element for the map. Returns a controller:
//   show(stops)   draw these stops (from places.mapStops) and fit them in view
//   focus(id)     centre on one item's pin and open it
//   pick(onPick)  admins: the next tap on the map is a spot, onPick({ lat, lng }); returns cancel()
//   locate()      show where this phone is (asks for permission on first use)
//   remove()      take the map down
export async function makeTripMap(box, { onMovePin } = {}) {
  const L = await loadLeaflet();
  const map = L.map(box, { zoomControl: true, attributionControl: true });
  L.tileLayer(TILES, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(map);
  map.setView([20, 0], 2);
  const layer = L.layerGroup().addTo(map);
  const pins = new Map(); // item id -> marker
  let me = null;
  // Leaflet measures its box when it starts; the box may not have had its size yet.
  setTimeout(() => map.invalidateSize(), 0);

  function popup(stop) {
    const i = stop.item;
    return el('div', { class: 'mpop' },
      el('div', { class: 'mpop-title' }, i.title),
      i.at || stop.day ? el('div', { class: 'mpop-when' }, [hhmm(i.at), stop.number ? `Stop ${stop.number}` : 'Idea'].filter(Boolean).join(' \u00b7 ')) : null,
      i.place ? el('div', { class: 'mpop-place' }, i.place) : null,
      i.notes ? el('div', { class: 'mpop-notes' }, i.notes.length > 160 ? `${i.notes.slice(0, 157)}\u2026` : i.notes) : null,
      el('div', { class: 'mpop-actions' },
        el('a', { href: directionsLink(stop.lat, stop.lng), target: '_blank', rel: 'noopener noreferrer' }, 'Directions'),
        onMovePin ? el('button', { type: 'button', class: 'linkish', onclick: () => { map.closePopup(); onMovePin(i); } }, 'Move pin') : null));
  }

  function icon(stop) {
    const label = stop.number ? String(stop.number) : '\u2605';
    const html = `<span class="mpin" style="--c:${stop.color}"><b>${label}</b></span>`; // a number or a star: nothing typed by people
    return L.divIcon({ html, className: 'mpin-wrap', iconSize: [30, 30], iconAnchor: [15, 36], popupAnchor: [0, -32] });
  }

  return {
    show(stops) {
      layer.clearLayers();
      pins.clear();
      const byDay = new Map();
      for (const s of stops) {
        const m = L.marker([s.lat, s.lng], { icon: icon(s), title: s.item.title, keyboard: true });
        m.bindPopup(() => popup(s), { maxWidth: 260 });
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
      if (stops.length === 1) map.setView([stops[0].lat, stops[0].lng], 14);
      else if (stops.length > 1) map.fitBounds(L.latLngBounds(stops.map((s) => [s.lat, s.lng])), { padding: [36, 36], maxZoom: 15 });
    },
    focus(id) {
      const m = pins.get(id);
      if (!m) return false;
      map.setView(m.getLatLng(), Math.max(map.getZoom(), 15));
      m.openPopup();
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
          map.setView(at, Math.max(map.getZoom(), 15));
          resolve();
        }, () => reject(new Error('Location is off for this site')), { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
      });
    },
    remove() { map.remove(); },
  };
}

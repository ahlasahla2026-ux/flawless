// Share into flawless from another app on the phone (Android, the installed app):
// a booking PDF from Gmail, a ticket or QR picture, some text. The manifest names
// flawless as a place to share to (share_target); the service worker (sw.js) takes
// what was shared, keeps it in the cache "share-inbox" and opens the app. Here the
// app asks which trip it's for, and sends it to the trip-mail edge function, which
// reads it like an emailed confirmation: its kind, booking number and dates, and the
// plan item it fits. What it can't place waits under "Not placed yet".
//
// Only a trip's planners (and the admin) can add to a trip this way; the edge function
// checks that again.
import { el, toast, openSheet } from './ui.js';
import { loadActivities } from './activities.js';

export const INBOX = 'share-inbox';
const MAX_TOTAL = 20 * 1024 * 1024; // what one share may carry
const MAX_AGE = 24 * 3600 * 1000;   // a share left this long is dropped

// The newest thing shared and not yet added: { id, title, text, url, files: [File] }, or null.
// Older ones are dropped.
export async function takeShared() {
  if (typeof caches === 'undefined') return null;
  const cache = await caches.open(INBOX);
  const keys = await cache.keys();
  const metas = [];
  for (const req of keys) {
    const m = /\/__share\/([a-z0-9]+)\/meta$/.exec(new URL(req.url).pathname);
    if (!m) continue;
    const res = await cache.match(req);
    const meta = res ? await res.json().catch(() => null) : null;
    if (meta) metas.push({ id: m[1], ...meta });
  }
  metas.sort((a, b) => (b.at || 0) - (a.at || 0));
  const newest = metas.find((m) => Date.now() - (m.at || 0) < MAX_AGE) || null;
  let shared = null;
  if (newest) {
    const files = [];
    for (let i = 0; i < (newest.count || 0); i += 1) {
      const res = await cache.match(`/__share/${newest.id}/${i}`);
      if (!res) continue;
      const blob = await res.blob();
      const name = decodeURIComponent(res.headers.get('x-name') || '') || `shared-${i + 1}`;
      files.push(new File([blob], name, { type: blob.type || res.headers.get('content-type') || '' }));
    }
    shared = { id: newest.id, title: clean(newest.title, 300), text: clean(newest.text, 20000), url: clean(newest.url, 2000), files };
  }
  // Each share is offered once: everything in the inbox goes now.
  await Promise.all(keys.map((k) => cache.delete(k)));
  return shared && (shared.files.length || shared.text || shared.url) ? shared : null;
}

const clean = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// What goes to trip-mail: Postmark's shape, as an email would.
export async function shareBody(tripId, shared) {
  const attachments = [];
  for (const f of shared.files) {
    attachments.push({ Name: f.name, ContentType: f.type || '', Content: toBase64(await f.arrayBuffer()) });
  }
  const first = shared.files[0]?.name || '';
  return {
    action: 'share',
    trip_id: tripId,
    Subject: shared.title || first || (shared.text ? shared.text.split('\n')[0].slice(0, 120) : '') || 'Shared to the trip',
    TextBody: [shared.text, shared.url].filter(Boolean).join('\n\n'),
    Attachments: attachments,
  };
}

// Ask which trip, add it there, and say where it went.
// me: whoami ({ is_admin }); openTrip(a): opens a trip on screen.
export async function offerShared(supabase, shared, { me, openTrip }) {
  const { body, close } = openSheet('\uD83D\uDCE5 Add to a trip', null, 'Cancel');
  const total = shared.files.reduce((n, f) => n + f.size, 0);
  body.append(el('ul', { class: 'share-what' },
    ...shared.files.map((f) => el('li', {}, f.type === 'application/pdf' || /\.pdf$/i.test(f.name) ? '\uD83D\uDCC4 ' : f.type.startsWith('image/') ? '\uD83D\uDDBC\uFE0F ' : '\uD83D\uDCCE ', f.name)),
    shared.text || shared.url ? el('li', { class: 'share-text', dir: 'auto' }, '\uD83D\uDCDD ', (shared.text || shared.url).slice(0, 160)) : null));
  if (total > MAX_TOTAL) {
    body.append(el('p', { class: 'msg error' }, 'That\u2019s too big to add at once (over 20 MB). Share fewer files.'));
    return;
  }
  const status = el('p', { class: 'muted', role: 'status' }, 'Loading your trips\u2026');
  body.append(status);
  const all = await loadActivities(supabase);
  const trips = (all || []).filter((a) => a.type === 'trip' && (me?.is_admin || a.my_role === 'planner'));
  if (!trips.length) {
    status.textContent = 'Only a trip\u2019s planners can add to it, and you aren\u2019t a planner on any trip.';
    return;
  }
  status.textContent = 'It\u2019s read like an emailed confirmation and put on the plan item it fits.';
  const buttons = trips.map((a) => el('button', {
    type: 'button', class: 'share-trip',
    onclick: async () => {
      buttons.forEach((b) => { b.disabled = true; });
      status.textContent = `Adding to ${a.name}\u2026`;
      const { data, error } = await supabase.functions.invoke('trip-mail', { body: await shareBody(a.id, shared) });
      if (error || !data?.ok) {
        status.textContent = '';
        buttons.forEach((b) => { b.disabled = false; });
        toast(error?.context?.status === 403 ? 'Only the trip\u2019s planners can add to it' : 'It couldn\u2019t be added. Try again.', true);
        return;
      }
      close();
      toast(data.placed_on ? `Added to ${a.name}, on \u201c${data.placed_on}\u201d` : `Added to ${a.name}, under \u201cNot placed yet\u201d`);
      openTrip?.(a);
    },
  }, `Add to ${a.name}`));
  body.append(...buttons);
}

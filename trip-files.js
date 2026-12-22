// Files on a trip's plan items: booking confirmations, tickets and QR codes
// (table trip_files and the private Storage bucket "trip-files",
// supabase/migrations/0025_trip_files.sql).
//
// - Everyone on the trip can add a PDF or a picture to an item, open it, and
//   show a ticket or QR code full screen ("pass"), with the screen kept on.
// - Files emailed to the trip (edge function trip-mail) that couldn't be matched
//   to an item wait as "not placed yet" until someone places them.
// - Offline: each time the trip opens with a connection, the plan and every file
//   are saved on this phone (Cache Storage, "trip-offline"), so tickets open at a
//   station with no signal. Signing out removes them.
import { el, toast, openSheet } from './ui.js';

export const BUCKET = 'trip-files';
const OFFLINE_CACHE = 'trip-offline'; // not "flawless-…": sw.js clears those on each new version
const MAX_BYTES = 15 * 1024 * 1024;
export const ACCEPT = 'application/pdf,image/png,image/jpeg,image/webp,image/gif,image/heic,image/heif';

const FILE_COLS = 'id, plan_id, mail_id, path, name, mime, size, show_as, label, source, added_by, created_at, ' +
  'trip_mail(subject, sender, kind, booking_ref, dates, received_at)';

export const isImage = (f) => /^image\//.test(f.mime);
export const isPass = (f) => f.show_as === 'pass' && isImage(f);

export const KIND_ICON = { flight: '\u2708\uFE0F', hotel: '\uD83C\uDFE8', train: '\uD83D\uDE86', cruise: '\uD83D\uDEA2', car: '\uD83D\uDE97', ticket: '\uD83C\uDFAB', other: '\uD83D\uDCE7' };

export function fileIcon(f) {
  if (isPass(f)) return '\uD83C\uDFAB';
  if (f.mime === 'application/pdf') return '\uD83D\uDCC4';
  if (isImage(f)) return '\uD83D\uDDBC\uFE0F';
  if (f.mime === 'text/plain' && f.source === 'email') return '\uD83D\uDCE7';
  return '\uD83D\uDCCE';
}

const KIND_WORD = { flight: 'Flight', hotel: 'Hotel', train: 'Train', cruise: 'Cruise', car: 'Car', ticket: 'Ticket', other: 'Booking' };
const shortDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const fmtShort = (iso) => {
  const d = typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? new Date(`${iso.slice(0, 10)}T12:00:00`) : null;
  return d && !Number.isNaN(d.getTime()) ? shortDate.format(d) : '';
};

// What a file is for, from what is already known about it (no AI): the day it belongs to
// (its plan item's day, else the first date its email mentions), and a short line:
// "🏨 Hotel · 25 Apr – 27 Apr · On: Hotel: MIMARU SUITES Kyoto Central · Emailed 20 Dec".
export function fileSummary(f, item) {
  const mail = f.trip_mail || null;
  const dates = [...(mail?.dates || [])].sort();
  const day = item?.day || dates[0] || null;
  const kind = mail ? `${KIND_ICON[mail.kind] || KIND_ICON.other} ${KIND_WORD[mail.kind] || KIND_WORD.other}` : (isPass(f) ? '\uD83C\uDFAB Ticket' : null);
  const when = dates.length > 1 ? `${fmtShort(dates[0])} \u2013 ${fmtShort(dates[dates.length - 1])}`
    : dates.length ? fmtShort(dates[0]) : null;
  const how = [f.source === 'email' ? 'Emailed' : 'Added', fmtShort(mail?.received_at || f.created_at)].filter(Boolean).join(' ');
  return {
    day,
    title: mail?.subject && f.mime === 'text/plain' ? mail.subject : (f.label ? `${f.name} \u00b7 for ${f.label}` : f.name),
    line: [kind, when, mail?.booking_ref ? `Ref ${mail.booking_ref}` : null].filter(Boolean).join(' \u00b7 '),
    place: item ? `On: ${item.title}` : 'Not placed yet',
    how,
  };
}

export function fileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// The file's name on the bucket: "<trip id>/<file id>.<ext>".
export function storagePath(tripId, fileId, name, mime) {
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(name || '')?.[1]?.toLowerCase();
  const fromMime = { 'application/pdf': 'pdf', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
    'image/gif': 'gif', 'image/heic': 'heic', 'image/heif': 'heif', 'text/plain': 'txt' }[mime];
  return `${tripId}/${fileId}.${fromMime || fromName || 'bin'}`;
}

// A picked file's type; some phones leave it empty for HEIC photos and PDFs.
export function mimeOf(file) {
  if (file.type) return file.type;
  const ext = /\.([a-z0-9]+)$/i.exec(file.name || '')?.[1]?.toLowerCase();
  return { pdf: 'application/pdf', heic: 'image/heic', heif: 'image/heif', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    png: 'image/png', webp: 'image/webp', gif: 'image/gif' }[ext] || '';
}

// The trip's files. Returns { files, ok }; ok is false when 0025 hasn't run yet
// (or the files couldn't be read), so the trip screen just leaves files out.
export async function loadTripFiles(supabase, tripId) {
  const { data, error } = await supabase.from('trip_files').select(FILE_COLS)
    .eq('activity_id', tripId).order('created_at', { ascending: true });
  if (error) return { files: [], ok: false };
  return { files: data || [], ok: true };
}

// Add picked files to one item (planId) or to the trip with no item (null).
export async function uploadFiles(supabase, tripId, planId, fileList, onStep) {
  const { data: s } = await supabase.auth.getSession();
  const me = s.session?.user?.id;
  let added = 0;
  const list = [...fileList];
  for (const [k, file] of list.entries()) {
    onStep?.(k + 1, list.length);
    const mime = mimeOf(file);
    if (!ACCEPT.split(',').includes(mime)) { toast(`\u201c${file.name}\u201d isn\u2019t a PDF or a picture`, true); continue; }
    if (file.size > MAX_BYTES) { toast(`\u201c${file.name}\u201d is over 15 MB`, true); continue; }
    const id = crypto.randomUUID();
    const path = storagePath(tripId, id, file.name, mime);
    const up = await supabase.storage.from(BUCKET).upload(path, file, { contentType: mime, upsert: false });
    if (up.error) { toast(up.error.message || 'The upload didn\u2019t work', true); continue; }
    const { error } = await supabase.from('trip_files').insert({
      id, activity_id: tripId, plan_id: planId, path, name: (file.name || 'file').slice(0, 200), mime, size: file.size,
      // A picture is most often a screenshot of a ticket or QR code; a PDF is a document.
      show_as: mime.startsWith('image/') ? 'pass' : 'doc', added_by: me,
    });
    if (error) {
      await supabase.storage.from(BUCKET).remove([path]);
      toast(error.message || 'The file couldn\u2019t be saved', true);
      continue;
    }
    // Keep it on this phone right away (the blob is already here).
    await cachePut(id, file, mime);
    added += 1;
  }
  return added;
}

// Read forwarded emails again (edge function trip-mail, 0027), e.g. after the reader
// learned to read PDFs. Returns how many were placed on a plan item.
export async function rereadMails(supabase, mailIds) {
  let placed = 0;
  for (const id of new Set(mailIds)) {
    const { data, error } = await supabase.functions.invoke('trip-mail', { body: { action: 'reread', mail_id: id } });
    if (error) { toast('The email couldn\u2019t be read again. Try later.', true); return placed; }
    if (data?.placed_on) placed += 1;
  }
  return placed;
}

export async function deleteFile(supabase, f) {
  const { data, error } = await supabase.from('trip_files').delete().eq('id', f.id).select('id');
  if (error) { toast(error.message, true); return false; }
  if (!data?.length) { toast('Only a planner on this trip can delete it', true); return false; }
  // The row is gone; the stored file goes too (an emailed one, since 0028, by anyone on the trip).
  await supabase.storage.from(BUCKET).remove([f.path]); // a leftover stored file is harmless; the row is gone
  await cacheDelete(f.id);
  return true;
}

export async function updateFile(supabase, f, change) {
  const { error } = await supabase.from('trip_files').update(change).eq('id', f.id);
  if (error) { toast(error.message, true); return false; }
  return true;
}

// ---------------------------------------------------------------------------
// Offline copies (Cache Storage)
// ---------------------------------------------------------------------------

const hasCaches = () => typeof caches !== 'undefined';
const fileKey = (id) => `/__trip-file/${id}`;
const tripKey = (id) => `/__trip/${id}`;
const INDEX_KEY = '/__trips';

async function cachePut(id, blob, mime) {
  if (!hasCaches()) return;
  try {
    const c = await caches.open(OFFLINE_CACHE);
    await c.put(fileKey(id), new Response(blob, { headers: { 'content-type': mime || blob.type || 'application/octet-stream' } }));
  } catch { /* a full phone or a private window: the file still opens online */ }
}
async function cacheDelete(id) {
  if (!hasCaches()) return;
  try { await (await caches.open(OFFLINE_CACHE)).delete(fileKey(id)); } catch { /* nothing to remove */ }
}
async function cachedBlob(id) {
  if (!hasCaches()) return null;
  try {
    const res = await (await caches.open(OFFLINE_CACHE)).match(fileKey(id));
    return res ? await res.blob() : null;
  } catch { return null; }
}

// A file's contents: the copy on this phone, or (online) a fresh download that is then kept.
export async function getBlob(supabase, f) {
  const saved = await cachedBlob(f.id);
  if (saved) return saved;
  if (!supabase) return null;
  const { data, error } = await supabase.storage.from(BUCKET).download(f.path);
  if (error || !data) return null;
  await cachePut(f.id, data, f.mime);
  return data;
}

// Keep the trip (its plan, files and to-dos) on this phone. Downloads only what isn't
// kept yet, and forgets files that were removed. Returns how many files are kept.
export async function saveTripOffline(supabase, trip, items, files, todos = null) {
  if (!hasCaches()) return 0;
  try {
    const c = await caches.open(OFFLINE_CACHE);
    const snapshot = {
      saved_at: new Date().toISOString(),
      trip: { id: trip.id, type: 'trip', name: trip.name, starts_on: trip.starts_on, ends_on: trip.ends_on,
        destination: trip.destination || null, notes: trip.notes || null, languages: trip.languages || [] },
      items: items.map(({ id, day, at, title, place, notes, links }) => ({ id, day, at, title, place, notes, links: Array.isArray(links) ? links : [] })),
      files,
      ...(Array.isArray(todos) ? { todos } : {}),
    };
    // Files that were removed since the last save leave this phone too.
    const prevRes = await c.match(tripKey(trip.id));
    const prev = prevRes ? await prevRes.json().catch(() => null) : null;
    const keep = new Set(files.map((f) => f.id));
    for (const old of prev?.files || []) if (!keep.has(old.id)) await c.delete(fileKey(old.id));
    await c.put(tripKey(trip.id), new Response(JSON.stringify(snapshot), { headers: { 'content-type': 'application/json' } }));
    const index = await readIndex(c);
    await c.put(INDEX_KEY, new Response(JSON.stringify([...index.filter((t) => t.id !== trip.id), snapshot.trip])));

    let kept = 0;
    for (const f of files) {
      if (await c.match(fileKey(f.id))) { kept += 1; continue; }
      const { data, error } = await supabase.storage.from(BUCKET).download(f.path);
      if (!error && data) {
        await c.put(fileKey(f.id), new Response(data, { headers: { 'content-type': f.mime } }));
        kept += 1;
      }
    }
    return kept;
  } catch {
    return 0;
  }
}

async function readIndex(c) {
  const res = await c.match(INDEX_KEY);
  return res ? await res.json().catch(() => []) : [];
}

// The trips kept on this phone, for the offline screen.
export async function offlineTrips() {
  if (!hasCaches()) return [];
  try { return await readIndex(await caches.open(OFFLINE_CACHE)); } catch { return []; }
}
export async function offlineTrip(id) {
  if (!hasCaches()) return null;
  try {
    const res = await (await caches.open(OFFLINE_CACHE)).match(tripKey(id));
    return res ? await res.json() : null;
  } catch { return null; }
}
export async function clearOffline() {
  if (!hasCaches()) return;
  try { await caches.delete(OFFLINE_CACHE); } catch { /* nothing kept */ }
}

// ---------------------------------------------------------------------------
// Opening files
// ---------------------------------------------------------------------------

let wakeLock = null;
async function keepScreenOn(on) {
  try {
    if (on && 'wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen');
    if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch { wakeLock = null; }
}

function overlay(className, onClose) {
  const box = el('div', { class: `fview ${className}`, role: 'dialog', 'aria-modal': 'true' });
  const close = () => {
    box.remove();
    document.removeEventListener('keydown', onKey);
    onClose?.();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  document.body.append(box);
  return { box, close };
}

// Tickets and QR codes, one at a time, as big and bright as the phone allows.
export async function showPasses(supabase, passes, start = 0, title = '') {
  if (!passes.length) return;
  let index = start;
  const urls = new Map();
  const { box, close } = overlay('fpass', () => {
    keepScreenOn(false);
    for (const u of urls.values()) URL.revokeObjectURL(u);
  });
  keepScreenOn(true);
  const img = el('img', { class: 'fpass-img', alt: '' });
  const caption = el('div', { class: 'fpass-cap' });
  const count = el('div', { class: 'fpass-count' });
  const prev = el('button', { type: 'button', class: 'fpass-nav', 'aria-label': 'Previous', onclick: () => go(-1) }, '\u2039');
  const next = el('button', { type: 'button', class: 'fpass-nav', 'aria-label': 'Next', onclick: () => go(1) }, '\u203A');
  const missing = el('p', { class: 'fpass-missing', hidden: true }, 'This one isn\u2019t saved on this phone yet. Open the trip once with a connection.');
  box.append(...[
    el('div', { class: 'fpass-top' },
      el('div', {}, el('div', { class: 'fpass-title' }, title), caption),
      el('button', { type: 'button', class: 'fpass-close', onclick: close }, 'Close')),
    el('div', { class: 'fpass-stage' }, img, missing),
    passes.length > 1 ? el('div', { class: 'fpass-bar' }, prev, count, next) : null,
    el('p', { class: 'fpass-tip' }, 'Turn the screen brightness up for the scanner.')].filter(Boolean));
  let touchX = null;
  box.addEventListener('touchstart', (e) => { touchX = e.touches[0].clientX; }, { passive: true });
  box.addEventListener('touchend', (e) => {
    if (touchX === null) return;
    const dx = e.changedTouches[0].clientX - touchX;
    touchX = null;
    if (Math.abs(dx) > 50) go(dx < 0 ? 1 : -1);
  });
  async function draw() {
    const f = passes[index];
    caption.textContent = f.label || '';
    count.textContent = `${index + 1} of ${passes.length}`;
    img.hidden = false;
    missing.hidden = true;
    let url = urls.get(f.id);
    if (!url) {
      const blob = await getBlob(supabase, f);
      if (!blob) { img.hidden = true; missing.hidden = false; return; }
      url = URL.createObjectURL(blob);
      urls.set(f.id, url);
    }
    img.src = url;
    img.alt = f.label ? `Ticket for ${f.label}` : f.name;
  }
  function go(step) {
    index = (index + step + passes.length) % passes.length;
    draw();
  }
  draw();
}

// Open any file: a pass full screen, a picture or text in the app, a PDF in the phone's viewer.
export async function openFile(supabase, f, { passes = [], title = '' } = {}) {
  if (isPass(f)) {
    const list = passes.length ? passes : [f];
    return showPasses(supabase, list, Math.max(0, list.findIndex((p) => p.id === f.id)), title);
  }
  const blob = await getBlob(supabase, f);
  if (!blob) {
    toast(navigator.onLine ? 'This file couldn\u2019t be opened' : 'This file isn\u2019t saved on this phone yet', true);
    return null;
  }
  const typed = blob.type ? blob : new Blob([blob], { type: f.mime });
  const url = URL.createObjectURL(typed);
  if (isImage(f) || f.mime === 'text/plain') {
    const { box, close } = overlay('fdoc', () => URL.revokeObjectURL(url));
    const body = isImage(f)
      ? el('img', { class: 'fdoc-img', src: url, alt: f.name })
      : el('pre', { class: 'fdoc-text' }, await typed.text());
    box.append(
      el('div', { class: 'fpass-top' },
        el('div', { class: 'fpass-title' }, f.label || f.name),
        el('button', { type: 'button', class: 'fpass-close', onclick: close }, 'Close')),
      el('div', { class: 'fdoc-stage' }, body));
    return null;
  }
  // A PDF: the phone's own viewer. If a new tab is blocked, offer a link to tap.
  const win = window.open(url, '_blank', 'noopener');
  if (!win) {
    const { box, close } = overlay('fdoc', () => URL.revokeObjectURL(url));
    box.append(
      el('div', { class: 'fpass-top' },
        el('div', { class: 'fpass-title' }, f.name),
        el('button', { type: 'button', class: 'fpass-close', onclick: close }, 'Close')),
      el('div', { class: 'fdoc-stage center' },
        el('a', { class: 'button-link', href: url, target: '_blank', rel: 'noopener', download: f.name }, `Open ${f.name}`)));
  } else {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  return null;
}

// ---------------------------------------------------------------------------
// Adding: a menu like a chat's + button (Photos, Camera, Files)
// ---------------------------------------------------------------------------

// Three hidden pickers and a small menu to choose one. onPicked(files) gets what was
// picked. Returns { inputs, open }: put inputs in the page, call open() from a tap.
// words: the menu's words, for a screen in another language (a learning path's are Hebrew).
const ADD_WORDS = { title: 'Add', cancel: 'Cancel', photos: 'Photos', camera: 'Camera', files: 'Files (PDF or pictures)' };
export function attachInputs(onPicked, words = ADD_WORDS) {
  const make = (props) => {
    const input = el('input', { type: 'file', hidden: true, ...props });
    input.addEventListener('change', () => {
      const picked = [...(input.files || [])];
      input.value = '';
      if (picked.length) onPicked(picked);
    });
    return input;
  };
  const photos = make({ accept: 'image/*', multiple: true });
  const camera = make({ accept: 'image/*', capture: 'environment' });
  const docs = make({ accept: ACCEPT, multiple: true });
  const inputs = el('span', { class: 'fpickers', hidden: true }, photos, camera, docs);
  function open() {
    const w = { ...ADD_WORDS, ...words };
    const { body, close } = openSheet(w.title, null, w.cancel);
    const pick = (input) => () => { close(); input.click(); };
    body.append(el('div', { class: 'fmenu', dir: w.dir || null },
      el('button', { type: 'button', class: 'secondary', onclick: pick(photos) }, `\uD83D\uDDBC\uFE0F ${w.photos}`),
      el('button', { type: 'button', class: 'secondary', onclick: pick(camera) }, `\uD83D\uDCF7 ${w.camera}`),
      el('button', { type: 'button', class: 'secondary', onclick: pick(docs) }, `\uD83D\uDCC4 ${w.files}`)));
  }
  return { inputs, open };
}

// ---------------------------------------------------------------------------
// The files list inside an item's sheet (or the "not placed yet" box)
// ---------------------------------------------------------------------------

// files: this item's files; ctx: { supabase, trip, planId, items, canEdit, offline, title, onChange }.
// canEdit: a planner on the trip (0029) adds, moves and deletes files; a traveller opens them.
export function filesBlock(files, ctx) {
  const { supabase, trip, planId, items = [], offline, title, onChange } = ctx;
  const canEdit = !offline && ctx.canEdit !== false;
  const passes = files.filter(isPass);
  const list = el('ul', { class: 'flist' }, files.map((f) => fileRow(f)));
  const ADD = '+ Add photos, camera or files';
  const addButton = el('button', { type: 'button', class: 'secondary small fadd' }, ADD);
  const input = attachInputs(async (picked) => {
    addButton.disabled = true;
    const n = await uploadFiles(supabase, trip.id, planId, picked,
      (k, total) => { addButton.textContent = `Uploading ${k} of ${total}\u2026`; });
    addButton.disabled = false;
    addButton.textContent = ADD;
    if (n) { toast(n === 1 ? 'Added' : `${n} files added`); onChange?.(); }
  });
  addButton.addEventListener('click', () => input.open());

  function fileRow(f) {
    const mail = f.trip_mail;
    const sub = [
      f.label,
      mail ? `${KIND_ICON[mail.kind] || KIND_ICON.other} Emailed${mail.booking_ref ? ` \u00b7 ${mail.booking_ref}` : ''}` : null,
      fileSize(f.size),
    ].filter(Boolean).join(' \u00b7 ');
    const more = !canEdit ? null : el('button', {
      type: 'button', class: 'secondary small fmore', 'aria-label': `Options for ${f.name}`,
      onclick: (e) => { e.stopPropagation(); fileOptions(f, true); },
    }, '\u22EF');
    return el('li', { class: 'fitem' },
      el('button', {
        type: 'button', class: 'fopen',
        onclick: () => openFile(supabase, f, { passes, title }),
      },
      el('span', { class: 'ficon', 'aria-hidden': 'true' }, fileIcon(f)),
      el('span', { class: 'fbody' },
        el('span', { class: 'fname' }, mail?.subject && f.mime === 'text/plain' ? mail.subject : f.name),
        el('span', { class: 'fsub' }, sub))),
      more);
  }

  // The files that came with the same email, in this list.
  const sameMail = (f) => files.filter((g) => g.mail_id && g.mail_id === f.mail_id);

  function fileOptions(f, canDelete) {
    const { body, close } = openSheet(f.name, null, 'Close');
    const done = () => { close(); onChange?.(); };
    const act = (label, fn, cls = 'secondary') => el('button', { type: 'button', class: cls, onclick: fn }, label);
    const move = el('select', { id: 'file-move' },
      el('option', { value: '' }, 'Not placed yet'),
      items.map((i) => el('option', { value: i.id }, `${i.day ? `${i.day.slice(8)}/${i.day.slice(5, 7)} ` : ''}${i.title}`)));
    move.value = f.plan_id || '';
    body.append(...[
      isImage(f) ? act(isPass(f) ? 'Show as a document instead' : '\uD83C\uDFAB Show full screen as a ticket / QR', async () => {
        if (await updateFile(supabase, f, { show_as: isPass(f) ? 'doc' : 'pass' })) done();
      }) : null,
      act(f.label ? `Who it\u2019s for: ${f.label} (change)` : 'Who it\u2019s for (e.g. a name)', async () => {
        const label = window.prompt('Who is this ticket for? Leave empty for everyone.', f.label || '');
        if (label === null) return;
        if (await updateFile(supabase, f, { label: label.trim().slice(0, 80) || null })) done();
      }),
      el('label', { class: 'field', for: 'file-move' }, 'On which plan item'),
      move,
      act('Move it', async () => {
        if ((move.value || null) === (f.plan_id || null)) { close(); return; }
        if (await updateFile(supabase, f, { plan_id: move.value || null })) { toast('Moved'); done(); }
      }),
      canDelete && f.mail_id && sameMail(f).length > 1 ? act(`Delete this email\u2019s ${sameMail(f).length} files`, async () => {
        if (!window.confirm(`Delete all ${sameMail(f).length} files from \u201c${f.trip_mail?.subject || 'this email'}\u201d? They go for everyone on the trip, and can\u2019t be brought back.`)) return;
        let gone = 0;
        for (const g of sameMail(f)) if (await deleteFile(supabase, g)) gone += 1;
        if (gone) { toast(gone === 1 ? 'Deleted' : `${gone} files deleted`); done(); }
      }, 'bad') : null,
      canDelete ? act(f.mail_id && sameMail(f).length > 1 ? 'Delete only this file' : 'Delete', async () => {
        if (!window.confirm(`Delete \u201c${f.name}\u201d? It goes for everyone on the trip, and can\u2019t be brought back.`)) return;
        if (await deleteFile(supabase, f)) { toast('Deleted'); done(); }
      }, 'bad') : null].filter(Boolean));
  }

  return el('div', { class: 'files' },
    passes.length ? el('button', {
      type: 'button', class: 'fshow', onclick: () => showPasses(supabase, passes, 0, title),
    }, `\uD83C\uDFAB Show ${passes.length === 1 ? 'the ticket' : `${passes.length} tickets`} full screen`) : null,
    files.length ? list : el('p', { class: 'tempty' }, offline ? 'No files.' : 'No files yet.'),
    canEdit ? el('div', { class: 'factions' }, addButton, input.inputs) : null);
}

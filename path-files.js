// Materials on a learning path: textbook pages, summaries, worksheets
// (table path_files and the private Storage bucket "path-files", supabase/migrations/0047).
//
// Everyone on the path (students, parents) and the admin can add a photo, a camera shot or a PDF
// with the + of the path's chat box (path-ask.js), see them in the "Materials" list on the path's
// page, and open them. Whoever added a material, or the admin, can delete it. The chat
// (edge function path-ask) reads each material once and answers from it.
import { el, toast } from './ui.js';
import { attachInputs, mimeOf, fileSize, storagePath, ACCEPT } from './trip-files.js';

export const BUCKET = 'path-files';
const MAX_BYTES = 15 * 1024 * 1024;
const PHOTO_SIDE = 2000; // a photo is made at most this many pixels on its long side before it goes up
const shortDate = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'short' });

const isImage = (f) => /^image\//.test(f.mime);
const iconOf = (f) => (f.mime === 'application/pdf' ? '\uD83D\uDCC4' : isImage(f) ? '\uD83D\uDDBC\uFE0F' : '\uD83D\uDCCE');

// The path's materials. Returns { files, ok }; ok is false when 0047 hasn't run yet, so the
// page just leaves materials (and the +) out.
export async function loadPathFiles(supabase, pathId) {
  const { data, error } = await supabase.from('path_files').select('id, path, name, mime, size, added_by, created_at')
    .eq('activity_id', pathId).order('created_at', { ascending: true });
  if (error) return { files: [], ok: false };
  return { files: data || [], ok: true };
}

// A photo made smaller on the phone (long side at most PHOTO_SIDE, JPEG), so it goes up quickly
// and the chat can read it. A picture the browser can't open (HEIC outside Safari) or a GIF
// goes up as it is.
export function smallerPhoto(file, mime) {
  if (!/^image\/(jpeg|png|webp|heic|heif)$/.test(mime)) return Promise.resolve({ blob: file, mime });
  return new Promise((resolve) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, PHOTO_SIDE / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((blob) => resolve(blob && blob.size < file.size ? { blob, mime: 'image/jpeg' } : { blob: file, mime }),
        'image/jpeg', 0.85);
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve({ blob: file, mime }); };
    img.src = url;
  });
}

// The material's name: what the phone called it, or "צילום 22.12 14:05" for a camera shot
// (a phone names those image.jpg).
export function materialName(file, now = new Date()) {
  const name = String(file.name || '').trim();
  if (name && !/^image\.(jpe?g|png|heic|heif)$/i.test(name)) return name.slice(0, 200);
  const two = (n) => String(n).padStart(2, '0');
  return `צילום ${now.getDate()}.${now.getMonth() + 1} ${two(now.getHours())}:${two(now.getMinutes())}`;
}

// Add picked files to the path. Returns how many were added.
export async function uploadPathFiles(supabase, pathId, fileList) {
  const { data: s } = await supabase.auth.getSession();
  const me = s.session?.user?.id;
  let added = 0;
  for (const file of [...fileList]) {
    const picked = mimeOf(file);
    if (!ACCEPT.split(',').includes(picked)) { toast(`\u201c${file.name}\u201d אינו PDF או תמונה`, true); continue; }
    const { blob, mime } = await smallerPhoto(file, picked);
    if (blob.size > MAX_BYTES) { toast(`\u201c${file.name}\u201d גדול מ-15MB`, true); continue; }
    const id = crypto.randomUUID();
    const name = materialName(file);
    const path = storagePath(pathId, id, name, mime);
    const up = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: mime, upsert: false });
    if (up.error) { toast(up.error.message || 'ההעלאה לא עבדה', true); continue; }
    const { error } = await supabase.from('path_files').insert({
      id, activity_id: pathId, path, name, mime, size: blob.size, added_by: me,
    });
    if (error) {
      await supabase.storage.from(BUCKET).remove([path]);
      toast(error.message || 'לא הצלחנו לשמור את הקובץ', true);
      continue;
    }
    added += 1;
  }
  return added;
}

async function deletePathFile(supabase, f) {
  const { data, error } = await supabase.from('path_files').delete().eq('id', f.id).select('id');
  if (error) { toast(error.message, true); return false; }
  if (!data?.length) { toast('רק מי שהוסיף את החומר יכול למחוק אותו', true); return false; }
  await supabase.storage.from(BUCKET).remove([f.path]);
  return true;
}

// Open a material: a picture or text over the app, a PDF in the phone's viewer.
export async function openPathFile(supabase, f) {
  const { data, error } = await supabase.storage.from(BUCKET).download(f.path);
  if (error || !data) { toast('לא הצלחנו לפתוח את הקובץ', true); return; }
  const typed = data.type ? data : new Blob([data], { type: f.mime });
  const url = URL.createObjectURL(typed);
  if (f.mime === 'application/pdf') {
    const win = window.open(url, '_blank', 'noopener');
    if (win) { setTimeout(() => URL.revokeObjectURL(url), 60000); return; }
  }
  const box = el('div', { class: 'fview fdoc', role: 'dialog', 'aria-modal': 'true', dir: 'rtl' });
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey); URL.revokeObjectURL(url); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  const body = isImage(f) ? el('img', { class: 'fdoc-img', src: url, alt: f.name })
    : f.mime === 'text/plain' ? el('pre', { class: 'fdoc-text' }, await typed.text())
      : el('a', { class: 'button-link', href: url, target: '_blank', rel: 'noopener', download: f.name }, `לפתוח את ${f.name}`);
  box.append(
    el('div', { class: 'fpass-top' },
      el('div', { class: 'fpass-title' }, f.name),
      el('button', { type: 'button', class: 'fpass-close', onclick: close }, 'סגירה')),
    el('div', { class: 'fdoc-stage' + (isImage(f) || f.mime === 'text/plain' ? '' : ' center') }, body));
  document.body.append(box);
}

// The "Materials" panel on the path's page. ctx: { supabase, files, me, isAdmin, onAdd(), onChange() }.
export function materialsPanel(ctx) {
  const { supabase, files, me, isAdmin } = ctx;
  const row = (f) => {
    const canDelete = isAdmin || (me && f.added_by === me);
    return el('li', { class: 'fitem' },
      el('button', { type: 'button', class: 'fopen', onclick: () => openPathFile(supabase, f) },
        el('span', { class: 'ficon', 'aria-hidden': 'true' }, iconOf(f)),
        el('span', { class: 'fbody' },
          el('span', { class: 'fname', dir: 'auto' }, f.name),
          el('span', { class: 'fsub' }, [shortDate.format(new Date(f.created_at)), fileSize(f.size)].join(' \u00b7 ')))),
      canDelete ? el('button', {
        type: 'button', class: 'secondary small fmore', 'aria-label': `למחוק את ${f.name}`,
        onclick: async () => {
          if (!window.confirm(`למחוק את \u201c${f.name}\u201d מהמסלול?`)) return;
          if (await deletePathFile(supabase, f)) ctx.onChange?.();
        },
      }, '\uD83D\uDDD1\uFE0F') : null);
  };
  return el('details', { class: 'panel materials', open: files.length > 0 && files.length <= 4 },
    el('summary', {}, el('span', { class: 'lname' }, `\uD83D\uDCCE חומרים (${files.length})`)),
    files.length
      ? el('ul', { class: 'flist' }, files.map(row))
      : el('p', { class: 'muted small' }, 'אפשר להוסיף צילומי עמודים מהספר, סיכום או דף עבודה ב-+ שלמטה. הצ׳אט יענה גם מהם.'),
    el('button', { type: 'button', class: 'secondary small fadd', onclick: () => ctx.onAdd?.() }, '+ להוסיף חומר'));
}

export { attachInputs };

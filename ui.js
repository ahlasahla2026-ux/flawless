// Small DOM helpers. Text always goes in as textContent, never as HTML,
// so names and messages people type can't inject markup.

export const $ = (id) => document.getElementById(id);

// el('div', { class: 'x', onclick: fn }, 'text', childNode, ...)
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== 'string') node[key] = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

let toastTimer;
export function toast(text, isError = false) {
  const t = $('toast');
  t.textContent = text;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 5000 : 2500);
}

// Runs a Supabase call, shows its error as a toast, and returns the data (or null).
export async function run(promise, okText) {
  const { data, error } = await promise;
  if (error) {
    toast(error.message || 'Something went wrong', true);
    return null;
  }
  if (okText) toast(okText);
  return data ?? true;
}

export function displayName(m) {
  return m.full_name || m.email;
}

export function avatar(m) {
  const name = displayName(m) || '?';
  const box = el('div', { class: 'avatar', 'aria-hidden': 'true' });
  if (m.avatar_url && /^https:\/\//.test(m.avatar_url)) {
    const img = el('img', { src: m.avatar_url, alt: '', referrerpolicy: 'no-referrer' });
    img.addEventListener('error', () => { box.textContent = name.trim().charAt(0).toUpperCase(); });
    box.append(img);
  } else {
    box.textContent = name.trim().charAt(0).toUpperCase();
  }
  return box;
}

const dateFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// "2027-01-10" -> local date without time-zone shifting.
export function fmtDate(isoDate) {
  if (!isoDate) return '';
  const [y, m, d] = isoDate.split('-').map(Number);
  return dateFmt.format(new Date(y, m - 1, d));
}
export const fmtTime = (iso) => (iso ? timeFmt.format(new Date(iso)) : '');

export function tripDates(t) {
  if (t.starts_on && t.ends_on) return `${fmtDate(t.starts_on)} – ${fmtDate(t.ends_on)}`;
  if (t.starts_on) return `From ${fmtDate(t.starts_on)}`;
  if (t.ends_on) return `Until ${fmtDate(t.ends_on)}`;
  return 'No dates yet';
}

export const pathLabel = (p) => (p.title ? `${p.subject}: ${p.title}` : p.subject);

// A bottom sheet (a <dialog>) with a title and a body. Returns { body, close }.
export function openSheet(title, onClose, closeLabel = 'Done') {
  const body = el('div', { class: 'sheet-body' });
  const dialog = el('dialog', { class: 'sheet' },
    el('div', { class: 'sheet-head' },
      el('h2', {}, title),
      el('button', { type: 'button', class: 'secondary small', onclick: () => dialog.close() }, closeLabel)),
    body);
  dialog.addEventListener('close', () => { dialog.remove(); onClose?.(); });
  dialog.addEventListener('click', (e) => { if (e.target === dialog) dialog.close(); });
  document.body.append(dialog);
  dialog.showModal();
  return { body, close: () => dialog.close() };
}

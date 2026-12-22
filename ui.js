// Small DOM helpers. Text always goes in as textContent, never as HTML,
// so names and messages people type can't inject markup.

export const $ = (id) => document.getElementById(id);

// The browser's own append, prepend, replaceChildren, before, after and replaceWith write
// null, undefined and false as the words "null", "undefined" and "false". Screens here build
// with `something ? node : null`, and that has printed "null" on screen more than once. So,
// once for the whole app, those methods skip null, undefined and false, and spread arrays,
// the same way el() below does. Numbers and empty strings still go in.
export function skipEmptyChildren(win = globalThis) {
  const keep = (x) => x !== null && x !== undefined && x !== false;
  const clean = (nodes) => nodes.flat(Infinity).filter(keep);
  for (const type of ['Element', 'DocumentFragment', 'Document', 'CharacterData', 'DocumentType']) {
    const proto = win[type]?.prototype;
    if (!proto || Object.prototype.hasOwnProperty.call(proto, '__skipsEmpty')) continue;
    for (const name of ['append', 'prepend', 'replaceChildren', 'before', 'after', 'replaceWith']) {
      if (!Object.prototype.hasOwnProperty.call(proto, name)) continue;
      const native = proto[name];
      Object.defineProperty(proto, name, {
        configurable: true, writable: true,
        value(...nodes) { return native.apply(this, clean(nodes)); },
      });
    }
    Object.defineProperty(proto, '__skipsEmpty', { value: true });
  }
}
skipEmptyChildren();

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
let toastHook = null;
// errors.js keeps every error message shown here (0053).
export function setToastHook(fn) { toastHook = typeof fn === 'function' ? fn : null; }
export function toast(text, isError = false) {
  if (isError && toastHook) { try { toastHook(String(text)); } catch { /* never in the way */ } }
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

// An activity's dates, e.g. "1 Apr 2027 – 14 Apr 2027".
export function activityDates(a) {
  if (a.starts_on && a.ends_on) return `${fmtDate(a.starts_on)} – ${fmtDate(a.ends_on)}`;
  if (a.starts_on) return `From ${fmtDate(a.starts_on)}`;
  if (a.ends_on) return `Until ${fmtDate(a.ends_on)}`;
  return 'No dates yet';
}

// Today's date as "YYYY-MM-DD" in the device's own time zone.
export function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Whole days from date a to date b ("YYYY-MM-DD"), counted in UTC so clock changes don't matter.
export function daysBetween(a, b) {
  const t = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(b) - t(a)) / 86400000);
}

// Tap and Enter/Space both open a list row.
export function tapRow(onOpen, props, ...children) {
  return el('li', {
    ...props,
    class: `item tap ${props?.class || ''}`.trim(), tabindex: '0', role: 'button', onclick: onOpen,
    onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } },
  }, ...children);
}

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

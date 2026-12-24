// Small helpers shared by the practice screens (learn.js) and the test plan (testplan.js).
import { el, toast } from './ui.js';
import { fmt } from './math.js';
import { figures } from './figures.js';

// Bank text is plain text with $…$ for math; fmt() escapes it first, then marks the math.
export function rich(tag, cls, text) {
  const node = el(tag, { class: cls });
  node.innerHTML = fmt(text);
  return node;
}
export function drawing(question) {
  const node = el('div', { class: 'figures' });
  node.innerHTML = figures(question);
  return node;
}

// The bank lists the right choice first, so the order on screen is shuffled.
export function shuffled(items) {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// Like replaceChildren, but leaves out null (replaceChildren would show it as the text "null").
export const fill = (node, ...children) => node.replaceChildren(...children.filter((c) => c !== null && c !== undefined));


// A photo made smaller on the phone before it's sent (at most 1600 pixels, JPEG).
export function shrink(file) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 1600 / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scale);
      canvas.height = Math.round(img.height * scale);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(img.src);
      resolve(canvas.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    img.onerror = () => reject(new Error('לא הצלחנו לקרוא את התמונה'));
    img.src = URL.createObjectURL(file);
  });
}


// This device's id, kept in the browser: a photo request goes to the account's other devices.
export function deviceId() {
  let id = localStorage.getItem('flawless-device');
  if (!id) {
    id = (crypto.randomUUID?.() || String(Math.random()).slice(2)) + '';
    localStorage.setItem('flawless-device', id);
  }
  return id;
}

// Send a photo, or a typed answer, to the AI check (supabase/functions/check-written).
// Returns { data } or { error: message }.
export async function sendForCheck(supabase, workId, photo, text = '') {
  const { data, error } = await supabase.functions.invoke('check-written', {
    body: text ? { id: workId, text } : { id: workId, image: photo, media_type: 'image/jpeg' },
  });
  if (!error) return { data };
  let message = 'לא הצלחנו לבדוק את הפתרון הפעם. אפשר להגיש שוב.';
  try { message = (await error.context.json()).message || message; } catch { /* keep the general message */ }
  return { error: message };
}

// "Not on the test" (0057): a student marks a question on material the coming test doesn't cover. It
// leaves the path until the test (replaced in practice, off the review list, out of an open test and its
// grade), it isn't a mistake, and the parents are told and can put it back from the Parent tab.
// call is the screen's rpc caller (it adds p_path); onDone runs once the question is marked.
export function flagButton(call, supabase, key, { attempt = null, onDone = null } = {}) {
  const b = el('button', { type: 'button', class: 'flag secondary small', title: 'השאלה על חומר שלא נכלל במבחן' },
    '\uD83D\uDEA9 לא במבחן');
  b.addEventListener('click', async () => {
    if (!window.confirm('לסמן שהשאלה על חומר שלא נכלל במבחן? היא לא תופיע שוב עד אחרי המבחן, וההורים יקבלו הודעה ויוכלו להחזיר אותה.')) return;
    b.disabled = true;
    const args = { p_key: key };
    if (attempt) args.p_attempt = attempt;
    const { data, error } = await call('learn_flag_off_test', args);
    if (error) { b.disabled = false; toast(error.message, true); return; }
    supabase.functions.invoke('flag-alert', { body: { id: data.id } }).catch(() => {});
    toast('סימנת. השאלה לא תופיע שוב עד אחרי המבחן, וההורים קיבלו הודעה.');
    if (onDone) onDone(data);
  });
  return b;
}

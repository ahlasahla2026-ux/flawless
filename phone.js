// The phone's side of a photo request (as in mathly, mathly2/static/phone.js). While someone is signed in,
// this device looks every few seconds for an open request made on another device of the same account
// (supabase/migrations/0008). When one is open, it shows the request's 4-digit code and a camera button;
// the photo goes straight to the AI check, and the computer shows the grade.
import { el } from './ui.js';
import { rich, shrink, deviceId, sendForCheck } from './learn-ui.js';

const EVERY = 5000;           // how often the phone looks, while the page is in view
let supabase = null;
let timer = null;
let shown = null;             // the request on screen
const handled = new Set();    // requests answered or set aside on this device

function closeWindow() {
  document.getElementById('photo-window')?.remove();
  shown = null;
}

async function take(request, file, status, camera) {
  camera.classList.add('busy');
  status.classList.remove('error');
  status.textContent = 'מעלים את התמונה…';
  try {
    const photo = await shrink(file);
    const started = await supabase.rpc('learn_photo_mark', { p_id: request.id, p_state: 'uploading' });
    if (started.error) throw new Error('הבקשה כבר לא פתוחה. בקשו שוב במחשב.');
    status.textContent = 'בודקים את הפתרון… זה לוקח עד דקה.';
    const { data, error } = await sendForCheck(supabase, request.work_id, photo);
    await supabase.rpc('learn_photo_mark', { p_id: request.id, p_state: error ? 'failed' : 'received' });
    if (error) throw new Error(error);
    handled.add(request.id);
    status.textContent = data?.grade != null
      ? `נשלח ונבדק \u2713 הציון: ${data.grade}. התוצאה מחכה במחשב.`
      : 'התמונה נשלחה \u2713 התוצאה מחכה במחשב.';
    setTimeout(closeWindow, 4000);
  } catch (e) {
    status.textContent = e.message || 'ההעלאה נכשלה. נסו שוב.';
    status.classList.add('error');
  } finally {
    camera.classList.remove('busy');
  }
}

function showRequest(request) {
  closeWindow();
  shown = request.id;
  const status = el('p', { class: 'msg', role: 'status' });
  const input = el('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true });
  const camera = el('label', { class: 'photo' }, '\uD83D\uDCF7 צילום', input);
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) take(request, file, status, camera);
  });
  const box = el('div', { class: 'photo-window learn', id: 'photo-window', dir: 'rtl', lang: 'he', role: 'dialog', 'aria-modal': 'true',
    'aria-labelledby': 'pw-title' },
    el('div', { class: 'pw-sheet' },
      el('h2', { id: 'pw-title' }, '\uD83D\uDCF7 בקשת צילום מהמחשב'),
      el('p', {}, 'הקוד שבמחשב: ', el('b', { class: 'code', dir: 'ltr' }, request.code)),
      el('p', { class: 'muted small' },
        `אם הקוד זהה למה שרואים במחשב, צלמו את ${request.is_proof ? 'ההוכחה' : 'הפתרון'} של השאלה:`),
      el('div', { class: 'muted small' }, request.lesson || ''),
      rich('div', 'qtext small', request.question),
      camera,
      status,
      el('button', { type: 'button', class: 'secondary', onclick: () => { handled.add(request.id); closeWindow(); } }, 'לא עכשיו')));
  document.body.append(box);
}

async function look() {
  if (!supabase || document.visibilityState === 'hidden') return;
  const { data, error } = await supabase.rpc('learn_photo_open', { p_device: deviceId() });
  if (error || !Array.isArray(data)) return;   // not set up yet, or offline: try again later
  const wanted = data.find((r) => !handled.has(r.id));
  if (!wanted) {
    // keep the window while it's uploading or shows an error, so the message can be read
    const keep = document.querySelector('#photo-window .busy, #photo-window .msg.error');
    if (shown && !keep && !handled.has(shown)) closeWindow();
    return;
  }
  if (shown === wanted.id) return;
  showRequest(wanted);
}

function onVisible() {
  if (document.visibilityState === 'visible') look();
}

/** Start looking for photo requests (after sign-in). Safe to call again. */
export function startWatching(client) {
  supabase = client;
  if (timer) return;
  look();
  timer = setInterval(look, EVERY);
  document.addEventListener('visibilitychange', onVisible);
}

/** Stop looking (sign-out). */
export function stopWatching() {
  clearInterval(timer);
  timer = null;
  supabase = null;
  handled.clear();
  closeWindow();
  document.removeEventListener('visibilitychange', onVisible);
}

// Phone notifications (Web Push) for one activity, e.g. a tournament's score changes.
//
// - The browser makes a push subscription with this app's public key, and the
//   page stores it with push_subscribe (supabase/migrations/0012). The edge
//   function notify-score sends to it; sw.js shows the notification.
// - Android (Chrome, Edge, Samsung Internet, Firefox): works in the browser and
//   in the installed app.
// - iPhone and iPad (iOS 16.4 or later): only inside the app opened from the
//   home screen, never in a Safari tab.
// The app's public key comes from notify-score; its private half never leaves
// the server (table public.push_keys).

const ua = navigator.userAgent;
const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
const installed = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  window.matchMedia('(display-mode: fullscreen)').matches ||
  window.navigator.standalone === true;

// { ok: true } or { ok: false, why: 'ios-install' | 'ios-old' | 'unsupported' | 'blocked' }
export function pushSupport() {
  const has = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
  if (isIOS && !installed()) return { ok: false, why: 'ios-install' };
  if (!has) return { ok: false, why: isIOS ? 'ios-old' : 'unsupported' };
  if (Notification.permission === 'denied') return { ok: false, why: 'blocked' };
  return { ok: true };
}

function keyBytes(b64url) {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function registration() {
  const reg = await navigator.serviceWorker.getRegistration('/')
    || await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
  return navigator.serviceWorker.ready.then(() => reg);
}

async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

// Is this phone getting notifications for this activity?
export async function pushIsOn(supabase, activityId) {
  if (!pushSupport().ok || Notification.permission !== 'granted') return false;
  const sub = await currentSubscription();
  if (!sub) return false;
  const { data } = await supabase.rpc('push_is_on', { p_activity: activityId, p_endpoint: sub.endpoint });
  return data === true;
}

// This phone's push subscription with this app's key, made if needed. Must be called from a tap:
// the browser asks for permission here. Returns { endpoint, keys: { p256dh, auth } }.
async function subscribeThisPhone(supabase) {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(permission === 'denied' ? 'blocked' : 'not-allowed');
  const [reg, key] = await Promise.all([registration(), supabase.functions.invoke('notify-score', { body: { action: 'public_key' } })]);
  if (key.error || !key.data?.public_key) throw new Error('no-key');
  let sub = await reg.pushManager.getSubscription();
  const want = keyBytes(key.data.public_key);
  const sameKey = (s) => {
    const k = s?.options?.applicationServerKey;
    if (!k) return true; // older browsers don't say; assume it's ours
    const a = new Uint8Array(k);
    return a.length === want.length && a.every((v, i) => v === want[i]);
  };
  if (sub && !sameKey(sub)) { await sub.unsubscribe(); sub = null; }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: want });
  return sub.toJSON();
}

// Must be called from a tap.
export async function turnPushOn(supabase, activityId) {
  const j = await subscribeThisPhone(supabase);
  const { error } = await supabase.rpc('push_subscribe', {
    p_activity: activityId, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth,
  });
  if (error) throw error;
}

// ---- Reminders the admin set for this person (0022): one switch per phone, not per activity.

export async function remindersAreOn(supabase) {
  if (!pushSupport().ok || Notification.permission !== 'granted') return false;
  const sub = await currentSubscription();
  if (!sub) return false;
  const { data } = await supabase.rpc('reminders_device_is_on', { p_endpoint: sub.endpoint });
  return data === true;
}

// Must be called from a tap.
export async function turnRemindersOn(supabase) {
  const j = await subscribeThisPhone(supabase);
  const { error } = await supabase.rpc('reminders_device_on', {
    p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth,
  });
  if (error) throw error;
}

export async function turnRemindersOff(supabase) {
  const sub = await currentSubscription();
  if (!sub) return;
  const { error } = await supabase.rpc('reminders_device_off', { p_endpoint: sub.endpoint });
  if (error) throw error;
}

export async function turnPushOff(supabase, activityId) {
  const sub = await currentSubscription();
  if (!sub) return;
  const { error } = await supabase.rpc('push_unsubscribe', { p_activity: activityId, p_endpoint: sub.endpoint });
  if (error) throw error;
  // The browser subscription stays: other activities may still use it.
}

// Admin: after saving a score, tell the subscribed phones. Never blocks the save.
export async function announceScore(supabase, matchId) {
  try {
    const { data, error } = await supabase.functions.invoke('notify-score', { body: { match_id: matchId } });
    if (error) return null;
    return data;
  } catch {
    return null;
  }
}

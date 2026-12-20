// Time spent in a learning path (supabase/migrations/0011).
//
// While a learning-path screen is open, this pings the database about every
// 30 seconds, but only while the page is on screen and someone touched it in
// the last 2 minutes. The database works out the minutes itself from the
// pings (at most 60 seconds per ping, nothing after a gap), so a tab left
// open in the background adds nothing.
const EVERY_MS = 30 * 1000;
const IDLE_MS = 2 * 60 * 1000;

let current = null; // { supabase, pathId, view, timer }
let lastInput = Date.now();

if (typeof document !== 'undefined') {
  for (const type of ['pointerdown', 'keydown', 'touchstart', 'wheel', 'scroll']) {
    document.addEventListener(type, () => { lastInput = Date.now(); }, { passive: true, capture: true });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && current) {
      lastInput = Date.now();
      ping();
    }
  });
}

// Still on a learning-path screen of this path?
const stillOpen = () => current && current.view.isConnected && current.view.querySelector('.learn');

function ping() {
  if (!stillOpen()) { stopTiming(); return; }
  if (document.visibilityState !== 'visible') return;
  if (Date.now() - lastInput > IDLE_MS) return;
  // Losing a ping only loses a few seconds, so errors stay quiet.
  current.supabase.rpc('learn_ping', { p_path: current.pathId }).then(() => {}, () => {});
}

export function startTiming(supabase, pathId, view) {
  if (current && current.pathId === pathId && current.view === view) return;
  stopTiming();
  lastInput = Date.now();
  current = { supabase, pathId, view, timer: setInterval(ping, EVERY_MS) };
  // The first ping waits a moment: this is called just before the path draws its first screen,
  // and a ping that ran now would find no learning screen yet and stop the timing for good.
  setTimeout(ping, 1000);
}

export function stopTiming() {
  if (current) clearInterval(current.timer);
  current = null;
}

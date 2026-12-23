// flawless: sign-in (Supabase Auth, Google and email links), then the right
// screen for who you are. No build step: supabase-js comes from a CDN.
//
// Who sees what is decided in the database by row level security
// (supabase/migrations). The page only picks which screen to draw.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
import { $, el, tapRow, activityDates, setToastHook } from './ui.js';
import { startErrorReports, openErrors } from './errors.js';
import { renderJoin, renderPending, renderMemberHome } from './member.js';
import { renderAdmin } from './admin.js';
import { startWatching, stopWatching } from './phone.js';
import { offlineTrips, offlineTrip, clearOffline } from './trip-files.js';
import { openTrip } from './trip.js';
import { takeShared, offerShared } from './share.js';
import { typeOf } from './activities.js';

// The Supabase URL and public anon key come from Vercel environment
// variables, served by the small function in api/config.js. Nothing secret
// lives in this repository.
async function loadConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    if (!res.ok) return null;
    const cfg = await res.json();
    return cfg.supabaseUrl && cfg.supabaseAnonKey ? cfg : null;
  } catch {
    return navigator.onLine ? 'unreachable' : null; // no answer at all: most likely no connection
  }
}

function showSetupProblem(text) {
  $('setup-msg').textContent = text;
  $('setup-msg').hidden = false;
}

// Running as the app installed on the home screen (not in a browser tab).
const isInstalledApp =
  window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;

// With no connection, say so plainly and carry on by itself once it's back.
function showOffline(onBack) {
  showSetupProblem('You\u2019re offline. flawless needs the internet for your activities, and will carry on when you\u2019re back online.');
  window.addEventListener('online', () => {
    $('setup-msg').hidden = true;
    onBack();
  }, { once: true });
}

// Offline: the trips kept on this phone (trip-files.js), with their plan, tickets and
// QR codes, read only. Returns false when nothing is kept.
async function showOfflineTrips(container) {
  const trips = await offlineTrips();
  if (!trips.length) return false;
  const list = () => {
    container.hidden = false;
    container.replaceChildren(el('section', { class: 'panel' },
      el('h2', {}, 'Saved on this phone'),
      el('p', { class: 'muted' }, 'Your trip plans, tickets and QR codes, as they were when you last opened them online.'),
      el('ul', { class: 'list' }, trips.map((t) => tapRow(async () => {
        const snap = await offlineTrip(t.id);
        if (snap) openTrip(container, null, t, { offline: snap, onBack: list });
      }, { class: 'activity' },
      el('div', { class: 'grow' },
        el('div', { class: 'title' }, '\u2708\uFE0F ', t.name),
        el('div', { class: 'sub' }, activityDates(t))))))));
  };
  list();
  return true;
}

function setMessage(text, isError = false) {
  $('auth-msg').textContent = text;
  $('auth-msg').classList.toggle('error', isError);
}

const loaded = await loadConfig();
const config = loaded === 'unreachable' ? null : loaded;

// Which version of the app this page is (from /api/config, read as the page loaded, so it
// is the version running here): "v60" at the top, and in the footer.
showVersion(loaded && loaded !== 'unreachable' ? loaded : null);
function showVersion(cfg) {
  const v = cfg?.version ? String(cfg.version).replace(/[^0-9a-z]/gi, '').slice(0, 12) : '';
  if (!v) return;
  const top = $('version');
  if (top) { top.textContent = `\u00b7 v${v}`; top.hidden = false; }
  const foot = $('foot-version');
  if (foot) foot.textContent = `Version ${v}${cfg.commit && cfg.commit !== v ? ` (${cfg.commit})` : ''} \u00b7 `;
}

if (!config && (!navigator.onLine || loaded === 'unreachable')) {
  showOffline(() => window.location.reload());
  showOfflineTrips($('offline-view'));
} else if (!config) {
  showSetupProblem(
    'Sign-in is not set up yet. Add SUPABASE_URL and SUPABASE_ANON_KEY in Vercel (see the README).'
  );
} else {
  const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    // Look fetch up on each call, so errors.js can see the calls that fail.
    global: { fetch: (...args) => window.fetch(...args) },
  });

  // Where Google and the email link send people back to: this same site.
  const redirectTo = window.location.origin + '/';
  let currentUserId = null;

  // Each draw gets a number. A slower, older draw (say, for the account that
  // was signed in a moment ago) must never paint over the current one.
  let drawSeq = 0;

  // Pick the screen: admin dashboard, member home, or the join request screen.
  async function showApp() {
    const seq = ++drawSeq;
    const isCurrent = () => seq === drawSeq;
    const view = $('view');
    const { data: sessionData } = await supabase.auth.getSession();
    const signedInEmail = sessionData.session?.user?.email?.toLowerCase();
    const { data: me, error } = await supabase.rpc('whoami');
    if (!isCurrent()) return;
    if (error && !navigator.onLine) {
      view.replaceChildren(el('p', { class: 'muted center' }, 'Waiting for a connection\u2026'));
      showOffline(showApp);
      showOfflineTrips(view);
      return;
    }
    if (error) {
      view.replaceChildren(
        el('section', { class: 'panel narrow' },
          el('h2', {}, 'Almost there'),
          el('p', { class: 'muted' },
            'The flawless database isn\u2019t set up yet, or it couldn\u2019t be reached. ' +
            'Run the SQL in supabase/migrations in the Supabase SQL editor (see the README).'),
          el('p', { class: 'msg error' }, error.message),
          el('button', { type: 'button', class: 'secondary', onclick: showApp }, 'Try again')));
      return;
    }
    // The database answers for the account whose token it got. If that isn't
    // the account shown on the page, don't draw anything for it.
    if (!signedInEmail || me.email !== signedInEmail) {
      view.replaceChildren(
        el('section', { class: 'panel narrow' },
          el('h2', {}, 'Please sign in again'),
          el('p', { class: 'muted' }, 'Your sign-in changed while the page was loading.'),
          el('button', { type: 'button', class: 'secondary', onclick: () => supabase.auth.signOut() }, 'Sign out')));
      return;
    }
    // A photo asked for on another device (a written question) can be taken here (phone.js).
    if (me.is_admin || me.status === 'approved') startWatching(supabase);
    // Errors and warnings are kept and sent to the people who watch them (errors.js, 0053).
    if (me.is_admin || me.status === 'approved') startErrorReports(supabase, { setToastHook, supabaseUrl: config.supabaseUrl, version: config.version });
    // A reminder's notification opens /?go=today: the admin's "My day" tab (a member's home
    // starts with "היום שלי" anyway). The parents' morning snapshot opens /?go=parent: the
    // Parent tab (the admin's School tab).
    const go = new URLSearchParams(window.location.search).get('go');
    if (go) history.replaceState(null, '', window.location.pathname);
    // Something shared into flawless from another app (share.js): ask which trip it's for,
    // once the screen below is drawn.
    if (new URLSearchParams(window.location.search).has('shared')) history.replaceState(null, '', window.location.pathname);
    if (me.is_admin || me.status === 'approved') {
      setTimeout(async () => {
        const shared = await takeShared().catch(() => null);
        if (!shared || !isCurrent()) return;
        offerShared(supabase, shared, {
          me,
          openTrip: (a) => typeOf(a).open(view, supabase, a, { onBack: showApp, isAdmin: !!me.is_admin }),
        });
      }, 300);
    }
    // An error notification opens /?go=errors: the Errors screen, for the people who watch errors.
    if (go === 'errors' && (me.is_admin || me.status === 'approved')) return openErrors(view, supabase, showApp);
    if (me.is_admin) return renderAdmin(view, supabase, me, isCurrent, go === 'today' ? 'today' : go === 'parent' ? 'school' : null);
    if (me.status === 'approved') return renderMemberHome(view, supabase, isCurrent, go === 'parent' ? 'parent' : 'home');
    if (me.status === 'pending') return renderPending(view, supabase, me, showApp);
    const meta = sessionData.session.user.user_metadata || {};
    const firstName = (meta.given_name || meta.full_name || meta.name || '').trim().split(/\s+/)[0] || '';
    return renderJoin(view, supabase, { ...me, firstName }, showApp); // 'none' or 'declined'
  }

  function render(session) {
    const user = session?.user;
    $('signed-in').hidden = !user;
    $('signed-out').hidden = !!user;
    if (!user) {
      stopWatching();
      currentUserId = null;
      drawSeq++; // drop any draw still on its way
      $('view').replaceChildren(el('p', { class: 'muted center' }, 'Loading\u2026'));
      return;
    }
    $('user-name').textContent =
      user.user_metadata?.full_name || user.user_metadata?.name || user.email;
    // Token refreshes fire auth events too; only redraw when the person changes.
    if (user.id !== currentUserId) {
      currentUserId = user.id;
      $('view').replaceChildren(el('p', { class: 'muted center' }, 'Loading\u2026'));
      showApp();
    }
  }

  const { data } = await supabase.auth.getSession();
  render(data.session);
  // Don't call Supabase inside this callback directly (supabase-js can deadlock);
  // defer it to the next tick.
  supabase.auth.onAuthStateChange((_event, session) => setTimeout(() => render(session), 0));

  // Supabase puts sign-in errors (for example an expired email link) in the URL.
  const params = new URLSearchParams(window.location.hash.slice(1) || window.location.search);
  if (params.get('error_description')) {
    setMessage(params.get('error_description'), true);
    history.replaceState(null, '', window.location.pathname);
  }

  $('google').addEventListener('click', async () => {
    setMessage('');
    $('google').disabled = true;
    const { error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo },
    });
    if (error) {
      setMessage(error.message, true);
      $('google').disabled = false;
    }
  });

  $('email-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('email').value.trim();
    if (!email) return;
    const button = e.submitter || $('email-form').querySelector('button');
    button.disabled = true;
    setMessage('Sending…');
    const { error } = await supabase.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: redirectTo },
    });
    button.disabled = false;
    if (error) setMessage(error.message, true);
    else if (isInstalledApp) {
      setMessage('Check your email for the sign-in code.');
      $('code-form').hidden = false;
      $('code').focus();
    } else setMessage('Check your email for the sign-in link.');
  });

  // In the installed app: sign in with the code from the email (see index.html).
  $('code-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const email = $('email').value.trim();
    const token = $('code').value.replace(/\D/g, '');
    if (!email || !token) return;
    const button = e.submitter || $('code-form').querySelector('button');
    button.disabled = true;
    setMessage('Checking the code\u2026');
    const { error } = await supabase.auth.verifyOtp({ email, token, type: 'email' });
    button.disabled = false;
    if (error) setMessage(error.message, true);
    else {
      setMessage('');
      $('code').value = '';
      $('code-form').hidden = true;
    }
  });

  $('sign-out').addEventListener('click', async () => {
    // Tickets and plans kept for offline use belong to this account: they go too.
    await clearOffline();
    await supabase.auth.signOut();
    setMessage('');
  });
}

// flawless: sign-in (Supabase Auth, Google and email links), then the right
// screen for who you are. No build step: supabase-js comes from a CDN.
//
// Who sees what is decided in the database by row level security
// (supabase/migrations). The page only picks which screen to draw.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';
import { $, el } from './ui.js';
import { renderJoin, renderPending, renderMemberHome } from './member.js';
import { renderAdmin } from './admin.js';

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
    return null;
  }
}

function showSetupProblem(text) {
  $('setup-msg').textContent = text;
  $('setup-msg').hidden = false;
}

function setMessage(text, isError = false) {
  $('auth-msg').textContent = text;
  $('auth-msg').classList.toggle('error', isError);
}

const config = await loadConfig();

if (!config) {
  showSetupProblem(
    'Sign-in is not set up yet. Add SUPABASE_URL and SUPABASE_ANON_KEY in Vercel (see the README).'
  );
} else {
  const supabase = createClient(config.supabaseUrl, config.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });

  // Where Google and the email link send people back to: this same site.
  const redirectTo = window.location.origin + '/';
  let currentUserId = null;

  // Pick the screen: admin dashboard, member home, or the join request screen.
  async function showApp() {
    const view = $('view');
    const { data: me, error } = await supabase.rpc('whoami');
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
    if (me.is_admin) return renderAdmin(view, supabase, me);
    if (me.status === 'approved') return renderMemberHome(view, supabase, me);
    if (me.status === 'pending') return renderPending(view, supabase, me, showApp);
    return renderJoin(view, supabase, me, showApp); // 'none' or 'declined'
  }

  function render(session) {
    const user = session?.user;
    $('signed-in').hidden = !user;
    $('signed-out').hidden = !!user;
    if (!user) {
      currentUserId = null;
      $('view').replaceChildren(el('p', { class: 'muted center' }, 'Loading…'));
      return;
    }
    $('user-name').textContent =
      user.user_metadata?.full_name || user.user_metadata?.name || user.email;
    // Token refreshes fire auth events too; only redraw when the person changes.
    if (user.id !== currentUserId) {
      currentUserId = user.id;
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
    else setMessage('Check your email for the sign-in link.');
  });

  $('sign-out').addEventListener('click', async () => {
    await supabase.auth.signOut();
    setMessage('');
  });
}

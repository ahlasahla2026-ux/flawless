// Sign-in for flawless, using Supabase Auth (Google and email links).
// No build step: supabase-js is loaded from a CDN as an ES module.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.120.1/+esm';

const $ = (id) => document.getElementById(id);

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

function render(session) {
  const user = session?.user;
  $('signed-in').hidden = !user;
  $('signed-out').hidden = !!user;
  if (user) {
    $('user-name').textContent =
      user.user_metadata?.full_name || user.user_metadata?.name || user.email;
  }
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

  const { data } = await supabase.auth.getSession();
  render(data.session);
  supabase.auth.onAuthStateChange((_event, session) => render(session));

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

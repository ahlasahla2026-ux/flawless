// Errors and warnings, reported on their own (0053). Nothing here asks the person anything or shows them
// anything: what goes wrong on their screen is kept in public.app_errors, and the people who watch errors
// (the admins and public.error_watchers) get a phone notification (edge function notify-error).
//
// What counts:
// - an error message the page shows (a red toast, a red line on a form);
// - a call to the database or to an edge function that comes back with an error, or a call that never
//   reaches it while the phone is online (a warning);
// - a script error, and a promise that fails with nothing to catch it;
// - console.error (an error) and console.warn (a warning), which is where the app's own code and the
//   libraries it uses report trouble;
// - a screen that stays on "Loading…", "Checking…", "שולח…" and the like for a minute (a warning).
// The same message from the same person within 10 minutes only adds to its count. Addresses lose their
// query (where a sign-in or a file link can carry a key), and nothing typed in a form is sent.
//
// The Errors screen (/?go=errors, the notification opens it) lists them for the people who watch errors.
import { el, fmtTime } from './ui.js';

const MAX_REPORTS = 40;            // a page that keeps failing reports this many times, then stops
const SAME_AGAIN_MS = 60_000;      // the same message from this page at most once a minute
const STUCK_MS = 60_000;           // a "Loading…" line this long is stuck
const SKIP_URL = /\/rest\/v1\/rpc\/(report_app_error|app_errors_list|i_watch_errors)\b|\/functions\/v1\/notify-error\b/;

// Text that is safe and short enough to keep: no query strings or fragments (keys, tokens), no tokens.
export function clean(value, max = 500) {
  let text = value instanceof Error ? `${value.name}: ${value.message}` : typeof value === 'string' ? value : '';
  if (!text && value && typeof value === 'object') {
    try { text = value.message || JSON.stringify(value); } catch { text = String(value); }
  }
  if (!text && value !== undefined && value !== null) text = String(value);
  return text
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/g, '$1')
    .replace(/\b(Bearer|token|access_token|refresh_token|apikey|key)([=:\s]+)[A-Za-z0-9._~+/-]{12,}/gi, '$1$2…')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '…')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ')
    .trim()
    .slice(0, max);
}

// What a failed call says, from its address and its answer.
export function callName(url) {
  try {
    const u = new URL(url);
    const rpc = u.pathname.match(/\/rest\/v1\/rpc\/([\w-]+)/);
    if (rpc) return `rpc ${rpc[1]}`;
    const fn = u.pathname.match(/\/functions\/v1\/([\w-]+)/);
    if (fn) return `function ${fn[1]}`;
    const table = u.pathname.match(/\/rest\/v1\/([\w-]+)/);
    if (table) return `table ${table[1]}`;
    const storage = u.pathname.match(/\/storage\/v1\/object\/(?:sign\/|public\/)?([\w-]+)/);
    if (storage) return `storage ${storage[1]}`;
    return u.pathname.slice(0, 80);
  } catch {
    return 'a call';
  }
}
export function watchedCall(url, base) {
  if (!base || typeof url !== 'string' || !url.startsWith(base)) return false;
  if (SKIP_URL.test(url)) return false;
  return /\/(rest|functions|storage)\/v1\//.test(url);
}

// A line on the screen that says the app is busy: ends with "…", short, not a wait for a person or a phone.
export function busyText(text) {
  const t = String(text || '').trim();
  if (!t || t.length > 60 || !/(\u2026|\.\.\.)$/.test(t)) return false;
  if (/^(waiting|ממתינים|ממתין|https?:)/i.test(t)) return false;
  return true;
}

// Where on the app it happened: the address and the screen's title.
function placeNow() {
  const head = document.querySelector('#view h1, #view h2, #view .page-title');
  const title = head ? head.textContent.trim().replace(/\s+/g, ' ').slice(0, 80) : '';
  return [window.location.pathname, title].filter(Boolean).join(' \u00b7 ').slice(0, 200);
}

let supabaseRef = null;
let started = false;
let reports = 0;
let reporting = 0;
let version = null;
const lastSent = new Map();
const waiting = [];
const callSaid = new Map(); // what failed calls said, so the toast showing the same words isn't a second report



// Keep one error or warning. Never throws, never reports its own failure.
export async function report(kind, source, message, detail = null) {
  if (!supabaseRef) return;
  const msg = clean(message);
  if (!msg) return;
  if ((source === 'toast' || source === 'screen') && Date.now() - (callSaid.get(msg) || 0) < 15_000) return;
  const key = `${kind}|${msg}`;
  const now = Date.now();
  if (now - (lastSent.get(key) || 0) < SAME_AGAIN_MS) return;
  if (reports >= MAX_REPORTS) return;
  if (!navigator.onLine) {
    if (waiting.length < 20) waiting.push([kind, source, message, detail, placeNow()]);
    return;
  }
  lastSent.set(key, now);
  reports += 1;
  reporting += 1;
  try {
    const { data } = await supabaseRef.rpc('report_app_error', {
      p_kind: kind, p_source: source, p_place: placeNow(), p_message: msg,
      p_detail: detail ? clean(detail, 2000) : null, p_version: version,
      p_agent: navigator.userAgent.slice(0, 200),
    });
    if (data && data.alert && data.id) {
      await supabaseRef.functions.invoke('notify-error', { body: { id: data.id } });
    }
  } catch { /* nothing to do: reporting must never get in the way */ } finally {
    reporting -= 1;
  }
}

function argsText(args) {
  return args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : (() => {
    try { return JSON.stringify(a); } catch { return String(a); }
  })())).join(' ');
}
function stackOf(args) {
  const e = args.find((a) => a instanceof Error);
  return e?.stack || null;
}

// Starts once, for a signed-in, approved person. setToastHook comes from ui.js.
export function startErrorReports(supabase, { setToastHook, supabaseUrl, version: v } = {}) {
  supabaseRef = supabase;
  version = v ? `v${String(v).slice(0, 20)}` : null;
  if (started) return;
  started = true;
  const base = (supabaseUrl || '').replace(/\/+$/, '');

  // Error messages the page shows.
  // A shown message waits a moment, so a failed call that said the same words is reported first and the
  // message isn't a second report of it.
  const shown = (source, text) => setTimeout(() => report('error', source, text), 1500);
  if (setToastHook) setToastHook((text) => shown('toast', text));
  const seenLines = new WeakSet();
  new MutationObserver((changes) => {
    for (const c of changes) {
      for (const n of c.addedNodes) {
        if (!(n instanceof HTMLElement)) continue;
        const lines = n.matches('.msg.error') ? [n] : [...n.querySelectorAll('.msg.error')];
        for (const line of lines) {
          if (seenLines.has(line) || !line.textContent.trim()) continue;
          seenLines.add(line);
          shown('screen', line.textContent);
        }
      }
    }
  }).observe(document.body, { childList: true, subtree: true });

  // Script errors and promises nobody caught.
  window.addEventListener('error', (ev) => {
    if (!ev.message || ev.message === 'Script error.' || /ResizeObserver loop/.test(ev.message)) return;
    const where = ev.filename ? `${clean(ev.filename, 200)}:${ev.lineno || 0}` : '';
    report('error', 'script', ev.message, [where, ev.error?.stack].filter(Boolean).join('\n'));
  });
  window.addEventListener('unhandledrejection', (ev) => {
    const r = ev.reason;
    report('error', 'promise', r instanceof Error ? `${r.name}: ${r.message}` : r, r?.stack || null);
  });

  // console.error and console.warn.
  for (const [name, kind] of [['error', 'error'], ['warn', 'warning']]) {
    const original = console[name].bind(console);
    console[name] = (...args) => {
      original(...args);
      if (reporting) return; // never report what reporting itself logs
      report(kind, 'console', argsText(args), stackOf(args));
    };
  }

  // Calls to the database and the edge functions.
  if (base && window.fetch) {
    const original = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input?.url || String(input);
      const watched = watchedCall(url, base);
      try {
        const res = await original(input, init);
        if (watched && res.status >= 400) {
          res.clone().text().then((body) => {
            let said = '';
            try {
              const j = JSON.parse(body);
              said = j.message || j.error_description || j.msg || j.error || '';
            } catch { said = body.slice(0, 200); }
            if (said) callSaid.set(clean(said), Date.now());
            report('error', 'call', `${callName(url)} failed (${res.status})${said ? `: ${said}` : ''}`);
          }).catch(() => {});
        }
        return res;
      } catch (error) {
        if (watched && navigator.onLine && !(error && error.name === 'AbortError')) {
          report('warning', 'call', `${callName(url)} didn't reach the server: ${clean(error)}`);
        }
        throw error;
      }
    };
  }

  // A screen that stays busy too long.
  const since = new WeakMap();
  setInterval(() => {
    if (document.hidden || !navigator.onLine) return;
    const now = Date.now();
    for (const node of document.querySelectorAll('#view *, .sheet *, dialog *')) {
      if (node.children.length || !node.offsetParent || node.closest('[contenteditable], textarea, input')) continue;
      const text = node.textContent.trim();
      if (!busyText(text)) continue;
      const seen = since.get(node);
      if (!seen || seen.text !== text) { since.set(node, { text, at: now, told: false }); continue; }
      if (!seen.told && now - seen.at >= STUCK_MS) {
        seen.told = true;
        report('warning', 'stuck', `Stuck on \u201c${text}\u201d for ${Math.round((now - seen.at) / 1000)} seconds`);
      }
    }
  }, 5000);

  // What happened offline goes out once the phone is back online.
  window.addEventListener('online', () => {
    const list = waiting.splice(0);
    for (const [kind, source, message, detail] of list) report(kind, source, message, detail);
  });
}

// The Errors screen, for the people who watch errors.
const SOURCE = { toast: 'message on screen', screen: 'message on screen', call: 'failed call', script: 'script error',
  promise: 'script error', console: 'console', stuck: 'stuck screen' };
export function errorRow(e) {
  const when = e.count > 1 ? `${fmtTime(e.first_at)} \u2013 ${fmtTime(e.last_at)} \u00b7 \u00d7${e.count}` : fmtTime(e.last_at);
  return el('li', { class: `item err-row ${e.kind}` },
    el('div', { class: 'body' },
      el('div', { class: 'title' }, `${e.kind === 'warning' ? '\u26A0\uFE0F' : '\u274C'} ${e.who || 'someone'} \u00b7 ${SOURCE[e.source] || e.source}`),
      el('div', { class: 'sub', dir: 'auto' }, e.message),
      el('div', { class: 'sub muted small' }, [when, e.place, e.version].filter(Boolean).join(' \u00b7 ')),
      e.detail ? el('details', { class: 'small' }, el('summary', {}, 'Details'),
        el('pre', { class: 'err-detail', dir: 'ltr' }, e.detail)) : null));
}
export async function openErrors(view, supabase, onBack) {
  const list = el('div', {}, el('p', { class: 'muted center' }, 'Loading\u2026'));
  view.replaceChildren(el('section', { class: 'panel errors-page' },
    el('div', { class: 'row' },
      onBack ? el('button', { type: 'button', class: 'secondary small', onclick: onBack }, '\u2190 Back') : null,
      el('h2', {}, 'Errors and warnings')),
    el('p', { class: 'muted small' }, 'What went wrong on anyone\u2019s screen, newest first. The same message within 10 minutes counts as one row.'),
    list));
  const { data, error } = await supabase.rpc('app_errors_list', { p_limit: 200 });
  if (error) { list.replaceChildren(el('p', { class: 'muted' }, error.message)); return; }
  list.replaceChildren(!data?.length ? el('p', { class: 'muted' }, 'Nothing has gone wrong yet.')
    : el('ul', { class: 'list' }, data.map(errorRow)));
}

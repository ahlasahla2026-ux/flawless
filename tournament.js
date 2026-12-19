// A tournament: one draw, its rounds and matches, with one player to follow
// (tables tournament_details and tournament_matches, supabase/migrations/0010).
// Everyone on the activity sees it, and the page reads the matches again every
// 30 seconds while it is open. The admin taps a match to record its score;
// the database moves the winner and the loser on to their next matches.
// Anyone on it can turn on phone notifications for score changes (push.js).
import { el, run, toast, openSheet } from './ui.js';
import { pushSupport, pushIsOn, turnPushOn, turnPushOff, announceScore } from './push.js';

const REFRESH_MS = 30000;
const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const fmtClock = (iso) => (iso ? timeFmt.format(new Date(iso)) : '');

// "יואב שוורצמן" -> "יש", "Alex Chen" -> "AC".
function initials(name) {
  if (!name) return '?';
  const parts = name.replace(/['"׳״]/g, '').trim().split(/\s+/).filter(Boolean);
  return parts.slice(0, 2).map((p) => p.charAt(0)).join('').toUpperCase() || '?';
}

const same = (a, b) => !!a && !!b && a.trim() === b.trim();

// Games won by each side, e.g. [2, 1].
function gamesWon(games) {
  let a = 0; let b = 0;
  for (const g of games || []) {
    if (Number(g[0]) > Number(g[1])) a += 1;
    else if (Number(g[1]) > Number(g[0])) b += 1;
  }
  return [a, b];
}

function playerSide(m, player) {
  if (same(m.p1, player)) return 1;
  if (same(m.p2, player)) return 2;
  return 0;
}

// One line about where the followed player stands today.
function playerSummary(matches, player) {
  const his = matches.filter((m) => playerSide(m, player));
  const done = his.filter((m) => m.status === 'done');
  const wins = done.filter((m) => m.winner === playerSide(m, player)).length;
  const live = his.find((m) => m.status === 'live');
  const next = his.filter((m) => m.status === 'scheduled')
    .sort((a, b) => (a.starts_at || '').localeCompare(b.starts_at || ''))[0];
  const record = done.length ? `${wins} won, ${done.length - wins} lost` : 'No results yet';
  const vs = (m) => (playerSide(m, player) === 1 ? m.p2 : m.p1) || 'to be decided';
  let now = null;
  if (live) now = { live: true, text: `Playing now: ${live.label || live.round_name} vs ${vs(live)}`, match: live };
  else if (next) now = { live: false, text: `Next: ${next.label || next.round_name} vs ${vs(next)}${next.starts_at ? ` at ${fmtClock(next.starts_at)}` : ''}`, match: next };
  else if (done.length) now = { live: false, text: 'All his matches today are over', match: done[done.length - 1] };
  return { record, now };
}

// The round to open on: the followed player's live or next match, else the latest round with a result.
function startRound(matches, player, rounds) {
  const s = playerSummary(matches, player);
  if (s.now?.match) return s.now.match.round;
  const played = matches.filter((m) => m.status !== 'scheduled').map((m) => m.round);
  return played.length ? Math.max(...played) : rounds[0];
}

export function openTournament(view, supabase, act, { onBack, isAdmin = false } = {}) {
  let info = { ...act };
  let matches = [];
  let round = null;
  let lastRead = null;
  let timer = null;
  const root = el('div', { class: 'tourn' });
  const notifyBar = el('div', { class: 'tr-notify' });
  drawNotify();

  // "Turn on score notifications", or why this phone can't have them.
  async function drawNotify(state) {
    const support = pushSupport();
    if (!support.ok) {
      const why = {
        'ios-install': 'Score notifications on iPhone: add flawless to your home screen (Share, then Add to Home Screen), open it from there, and turn them on here. Needs iOS 16.4 or later.',
        'ios-old': 'Score notifications need iOS 16.4 or later. Update the iPhone, then open flawless from the home screen.',
        blocked: 'Notifications are blocked for flawless on this phone. Allow them in the browser\u2019s site settings (or the phone\u2019s Settings), then come back here.',
        unsupported: 'This browser can\u2019t show notifications. On Android use Chrome; on iPhone use the app from the home screen.',
      }[support.why];
      notifyBar.replaceChildren(el('p', { class: 'tr-notify-hint' }, '\uD83D\uDD14 ', why));
      return;
    }
    const on = state ?? await pushIsOn(supabase, act.id).catch(() => false);
    const btn = el('button', {
      type: 'button', class: `tr-notify-btn${on ? ' on' : ''}`,
      onclick: async () => {
        btn.disabled = true;
        try {
          if (on) { await turnPushOff(supabase, act.id); toast('Notifications off for this tournament'); drawNotify(false); }
          else { await turnPushOn(supabase, act.id); toast('Notifications on: you\u2019ll hear about every score change'); drawNotify(true); }
        } catch (e) {
          btn.disabled = false;
          if (e?.message === 'blocked') { drawNotify(); return; }
          toast(e?.message === 'not-allowed' ? 'Notifications weren\u2019t allowed' : 'Couldn\u2019t change notifications. Try again.', true);
        }
      },
    }, on ? '\uD83D\uDD14 Score notifications are on \u00b7 Turn off' : '\uD83D\uDD14 Turn on score notifications');
    notifyBar.replaceChildren(btn,
      on ? null : el('p', { class: 'tr-notify-hint' }, 'A notification on this phone each time a score changes.'));
  }

  async function load() {
    const [a, d, ms] = await Promise.all([
      run(supabase.from('activities').select('id, name, starts_on, ends_on').eq('id', act.id).maybeSingle()),
      run(supabase.from('tournament_details').select('event, venue, draw_name, player, source_url, checked_at')
        .eq('activity_id', act.id).maybeSingle()),
      run(supabase.from('tournament_matches')
        .select('id, round, round_name, label, seq, p1, p1_club, p2, p2_club, games, status, winner, starts_at, court, updated_at')
        .eq('activity_id', act.id).order('round').order('seq')),
    ]);
    if (!a || a === true || !Array.isArray(ms)) return false;
    info = { ...info, ...a, ...(d && d !== true ? d : {}) };
    matches = ms;
    lastRead = new Date();
    return true;
  }

  function stop() { clearInterval(timer); timer = null; }

  // Read again every 30 seconds while this screen is on the page.
  function startPolling() {
    stop();
    timer = setInterval(async () => {
      if (!root.isConnected) { stop(); return; }
      if (document.hidden) return;
      if (document.querySelector('dialog.sheet[open]')) return; // don't redraw under an open sheet
      if (await load()) draw();
    }, REFRESH_MS);
  }

  function header() {
    const sub = [info.draw_name, info.event].filter(Boolean).join(' \u00b7 ');
    return el('div', { class: 'tr-head' },
      el('div', { class: 'tr-bar' },
        el('button', { type: 'button', class: 'tr-icon', 'aria-label': 'Back', onclick: () => { stop(); onBack?.(); } }, '\u2190'),
        el('h2', {}, info.name),
        el('button', { type: 'button', class: 'tr-icon', 'aria-label': 'Refresh now', onclick: refreshNow }, '\u21BB')),
      sub ? el('p', { class: 'tr-sub' }, sub) : null,
      info.venue ? el('p', { class: 'tr-sub small' }, `\uD83D\uDCCD ${info.venue}`) : null);
  }

  async function refreshNow() {
    if (await load()) { draw(); toast('Up to date'); }
  }

  function focusCard() {
    if (!info.player) return null;
    const s = playerSummary(matches, info.player);
    return el('div', { class: 'tr-focus' },
      el('div', { class: 'tr-focus-top' },
        el('span', { class: 'tr-av me' }, initials(info.player)),
        el('div', {},
          el('div', { class: 'tr-focus-name', dir: 'auto' }, `\u2B50 ${info.player}`),
          el('div', { class: 'tr-focus-rec' }, s.record))),
      s.now ? el('button', {
        type: 'button', class: `tr-focus-now${s.now.live ? ' live' : ''}`,
        onclick: () => { round = s.now.match.round; draw(); },
      }, s.now.live ? el('span', { class: 'tr-dot' }) : null, el('span', { dir: 'auto' }, s.now.text)) : null);
  }

  function badge(m) {
    if (m.status === 'live') return el('span', { class: 'tr-badge live' }, el('span', { class: 'tr-dot' }), 'LIVE');
    if (m.status === 'done') return el('span', { class: 'tr-badge done' }, 'Final');
    return m.starts_at ? el('span', { class: 'tr-badge' }, fmtClock(m.starts_at)) : null;
  }

  function playerRow(m, side) {
    const name = side === 1 ? m.p1 : m.p2;
    const club = side === 1 ? m.p1_club : m.p2_club;
    const won = m.status === 'done' && m.winner === side;
    const me = same(name, info.player);
    const games = (m.games || []).map((g, i) => {
      const mine = Number(g[side - 1]); const theirs = Number(g[2 - side]);
      const lead = mine > theirs;
      return el('span', { class: `tr-g${lead ? ' lead' : ''}`, 'aria-label': `Game ${i + 1}: ${mine}` }, String(mine));
    });
    return el('div', { class: `tr-p${won ? ' won' : ''}${me ? ' me' : ''}${name ? '' : ' tbd'}` },
      el('span', { class: `tr-av${me ? ' me' : ''}` }, name ? initials(name) : '?'),
      el('div', { class: 'tr-pname' },
        el('div', { class: 'tr-n', dir: 'auto' }, name || 'To be decided', me ? ' \u2B50' : ''),
        club ? el('div', { class: 'tr-club' }, club) : null),
      el('div', { class: 'tr-games' }, games.length ? games : el('span', { class: 'tr-g none' }, '\u2013')));
  }

  function footLine(m) {
    if (m.status === 'done') {
      const [a, b] = gamesWon(m.games);
      return `Completed${a + b ? ` \u00b7 ${Math.max(a, b)}\u2013${Math.min(a, b)} in games` : ''}`;
    }
    const bits = [];
    if (m.court) bits.push(m.court);
    if (m.status === 'live') bits.push(`Game ${Math.max(1, (m.games || []).length)}`);
    else if (m.starts_at) bits.push(`Starts ${fmtClock(m.starts_at)}`);
    return bits.join(' \u00b7 ') || 'Not started';
  }

  function matchCard(m) {
    const me = playerSide(m, info.player);
    const card = el('div', {
      class: `tr-card${me ? ' mine' : ''}${isAdmin ? ' editable' : ''}`,
      ...(isAdmin ? { role: 'button', tabindex: '0', onclick: () => scoreSheet(m),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); scoreSheet(m); } } } : {}),
    },
      el('div', { class: 'tr-card-top' }, el('span', { class: 'tr-label' }, m.label || `Match ${m.seq}`), badge(m)),
      playerRow(m, 1),
      el('div', { class: 'tr-sep' }),
      playerRow(m, 2),
      el('div', { class: 'tr-foot' }, footLine(m), isAdmin ? el('span', { class: 'tr-edit' }, 'Edit score') : null));
    return card;
  }

  function draw() {
    const rounds = [...new Set(matches.map((m) => m.round))].sort((a, b) => a - b);
    if (round === null || !rounds.includes(round)) round = startRound(matches, info.player, rounds);
    const name = (r) => matches.find((m) => m.round === r)?.round_name || `Round ${r}`;
    const idx = rounds.indexOf(round);
    // His match first within a round, then the order of the draw.
    const inRound = matches.filter((m) => m.round === round)
      .sort((a, b) => (playerSide(b, info.player) ? 1 : 0) - (playerSide(a, info.player) ? 1 : 0) || a.seq - b.seq);

    const tabs = el('div', { class: 'tr-tabs', role: 'tablist' }, rounds.map((r) => el('button', {
      type: 'button', role: 'tab', 'aria-selected': String(r === round),
      class: matches.some((m) => m.round === r && m.status === 'live') ? 'has-live' : null,
      onclick: () => { round = r; draw(); },
    }, name(r))));

    const lastChange = matches.reduce((t, m) => (m.updated_at > t ? m.updated_at : t), '');
    root.replaceChildren(
      header(),
      notifyBar,
      focusCard(),
      rounds.length ? tabs : null,
      inRound.length
        ? el('div', { class: 'tr-list' }, inRound.map(matchCard))
        : el('p', { class: 'tr-empty' }, 'No matches yet.'),
      rounds.length > 1 ? el('div', { class: 'tr-nav' },
        el('button', { type: 'button', class: 'tr-navb', disabled: idx <= 0, onclick: () => { round = rounds[idx - 1]; draw(); } }, '\u2039 Previous'),
        el('button', { type: 'button', class: 'tr-navb', disabled: idx >= rounds.length - 1, onclick: () => { round = rounds[idx + 1]; draw(); } }, 'Next \u203A')) : null,
      el('p', { class: 'tr-meta' },
        lastChange ? `Last change ${fmtClock(lastChange)}` : '',
        lastRead ? ` \u00b7 checked ${fmtClock(lastRead.toISOString())}, again every 30 seconds` : ''),
      info.source_url && /^https:\/\//.test(info.source_url)
        ? el('p', { class: 'tr-meta' }, el('a', { href: info.source_url, target: '_blank', rel: 'noopener' }, 'Open the official draws page'))
        : null);
    if (!root.isConnected) view.replaceChildren(root);
  }

  // Admin: record a match's games, live state and court.
  function scoreSheet(m) {
    const { body, close } = openSheet(m.label || m.round_name, null, 'Cancel');
    const rows = [0, 1, 2].map((i) => {
      const g = (m.games || [])[i] || ['', ''];
      const a = el('input', { type: 'number', inputmode: 'numeric', min: '0', max: '30', value: g[0] === '' ? '' : String(g[0]), 'aria-label': `Game ${i + 1}, ${m.p1 || 'player 1'}` });
      const b = el('input', { type: 'number', inputmode: 'numeric', min: '0', max: '30', value: g[1] === '' ? '' : String(g[1]), 'aria-label': `Game ${i + 1}, ${m.p2 || 'player 2'}` });
      return { a, b, node: el('div', { class: 'tr-grow' }, el('span', { class: 'muted' }, `Game ${i + 1}`), a, b) };
    });
    let status = m.status;
    const opts = [['scheduled', 'Not started'], ['live', 'Live'], ['done', 'Finished']];
    const seg = el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'State' }, opts.map(([v, label]) => el('button', {
      type: 'button', role: 'radio', 'aria-checked': String(v === status),
      onclick: (e) => { status = v; [...seg.children].forEach((c) => c.setAttribute('aria-checked', String(c === e.currentTarget))); },
    }, label)));
    const court = el('input', { maxlength: '40', placeholder: 'e.g. Court 2', value: m.court || '' });
    const save = el('button', { type: 'submit' }, 'Save');

    body.append(el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        const games = [];
        for (const r of rows) {
          if (r.a.value === '' && r.b.value === '') continue;
          if (r.a.value === '' || r.b.value === '') { toast('Fill in both scores of a game, or neither', true); return; }
          games.push([Number(r.a.value), Number(r.b.value)]);
        }
        if (status === 'done') {
          const [x, y] = gamesWon(games);
          if (x === y) { toast('A finished match needs a winner: check the games', true); return; }
        }
        save.disabled = true;
        const ok = await run(supabase.from('tournament_matches')
          .update({ games, status, court: court.value.trim() || null, winner: null })
          .eq('id', m.id), 'Saved');
        save.disabled = false;
        if (ok) {
          close();
          if (await load()) draw();
          const sent = await announceScore(supabase, m.id);
          if (sent?.sent) toast(`Saved \u00b7 sent to ${sent.sent} phone${sent.sent === 1 ? '' : 's'}`);
        }
      },
    },
      el('p', { class: 'muted', dir: 'auto' }, `${m.p1 || 'To be decided'}  vs  ${m.p2 || 'To be decided'}`),
      el('div', { class: 'tr-ghead' }, el('span', {}), el('span', { dir: 'auto' }, m.p1 || 'Player 1'), el('span', { dir: 'auto' }, m.p2 || 'Player 2')),
      rows.map((r) => r.node),
      el('label', { class: 'field' }, 'State'), seg,
      el('label', { class: 'field' }, 'Court (optional)'), court,
      el('div', { class: 'sheet-foot' }, save)));
  }

  (async () => {
    view.replaceChildren(el('p', { class: 'muted center' }, 'Loading\u2026'));
    if (!(await load())) {
      view.replaceChildren(
        el('button', { type: 'button', class: 'secondary small', onclick: onBack }, '\u2190 Back'),
        el('p', { class: 'empty' }, 'This tournament couldn\u2019t be loaded.'));
      return;
    }
    draw();
    startPolling();
  })();
}

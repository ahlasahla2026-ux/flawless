// The admin dashboard: join requests, people, trips and learning paths.
// The database refuses every change here unless the signed-in user is an
// admin (row level security), so this page can't grant rights by itself.
import {
  el, run, toast, avatar, displayName, fmtTime, tripDates, pathLabel, openSheet,
} from './ui.js';
import { openPath } from './learn.js';
import { openTestSettings } from './testplan.js';

const TABS = [
  { id: 'requests', label: 'Requests' },
  { id: 'people', label: 'People' },
  { id: 'trips', label: 'Trips' },
  { id: 'paths', label: 'Learning paths' },
];

export async function renderAdmin(view, supabase, me, isCurrent = () => true) {
  let tab = null;
  let data = null;

  async function load() {
    const [members, trips, paths, tripMembers, pathMembers] = await Promise.all([
      run(supabase.from('members')
        .select('user_id, email, full_name, avatar_url, message, status, requested_at, decided_at')
        .order('requested_at', { ascending: false })),
      run(supabase.from('trips').select('id, name, starts_on, ends_on, created_at')
        .order('starts_on', { ascending: true, nullsFirst: false })),
      run(supabase.from('learning_paths').select('id, subject, title, bank, created_at').order('subject')),
      run(supabase.from('trip_members').select('trip_id, user_id')),
      run(supabase.from('learning_path_members').select('path_id, user_id')),
    ]);
    data = {
      members: members || [],
      trips: trips || [],
      paths: paths || [],
      tripMembers: tripMembers || [],
      pathMembers: pathMembers || [],
    };
    data.approved = data.members
      .filter((m) => m.status === 'approved')
      .sort((a, b) => displayName(a).localeCompare(displayName(b)));
    data.pending = data.members.filter((m) => m.status === 'pending');
    data.declined = data.members.filter((m) => m.status === 'declined');
    if (!tab) tab = data.pending.length ? 'requests' : 'people';
  }

  async function refresh() {
    await load();
    if (!isCurrent()) return; // someone else signed in meanwhile
    draw();
  }

  function draw() {
    const tabs = el('nav', { class: 'tabs', role: 'tablist' },
      TABS.map((t) => el('button', {
        type: 'button', role: 'tab', 'aria-selected': String(t.id === tab),
        onclick: () => { tab = t.id; draw(); window.scrollTo({ top: 0 }); },
      }, t.label, t.id === 'requests' && data.pending.length
        ? el('span', { class: 'badge' }, String(data.pending.length)) : null)));

    const body = {
      requests: drawRequests,
      people: drawPeople,
      trips: drawTrips,
      paths: drawPaths,
    }[tab]();

    view.replaceChildren(tabs, body);
  }

  // ---- Requests ---------------------------------------------------------

  async function decline(member, buttons) {
    buttons.forEach((b) => { b.disabled = true; });
    const ok = await run(
      supabase.rpc('decide_join_request', { p_user_id: member.user_id, p_approve: false }),
      'Request declined');
    if (ok) await refresh();
    else buttons.forEach((b) => { b.disabled = false; });
  }

  // Approving opens a sheet where you pick the person's trips and learning
  // paths (one or more). Approve first, then add the picks: the database only
  // lets approved members be assigned.
  function openApprove(m) {
    const { body, close } = openSheet(`Approve ${displayName(m)}`, null, 'Cancel');
    const picked = { trips: new Set(), paths: new Set() };
    const confirm = el('button', { type: 'button', class: 'ok', disabled: true }, 'Approve');
    const hint = el('p', { class: 'muted center', style: 'margin:8px 0 0;font-size:.88rem' },
      'Pick at least one trip or learning path.');

    const update = () => {
      const n = picked.trips.size + picked.paths.size;
      confirm.disabled = n === 0;
      confirm.textContent = n === 0 ? 'Approve' : `Approve and add to ${n}`;
      hint.hidden = n > 0;
    };

    const pick = (label, set, id) => {
      const box = el('input', { type: 'checkbox' });
      box.addEventListener('change', () => {
        if (box.checked) set.add(id); else set.delete(id);
        update();
      });
      return el('label', { class: 'check' }, box, el('span', {}, label));
    };

    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      confirm.textContent = 'Approving\u2026';
      const approved = await run(
        supabase.rpc('decide_join_request', { p_user_id: m.user_id, p_approve: true }));
      if (!approved) { update(); return; }

      const results = await Promise.all([
        picked.trips.size
          ? supabase.from('trip_members').insert(
            [...picked.trips].map((trip_id) => ({ trip_id, user_id: m.user_id })))
          : { error: null },
        picked.paths.size
          ? supabase.from('learning_path_members').insert(
            [...picked.paths].map((path_id) => ({ path_id, user_id: m.user_id })))
          : { error: null },
      ]);
      if (results.some((r) => r.error)) {
        toast(`${displayName(m)} is approved, but some picks weren\u2019t saved. Add them in People.`, true);
      } else {
        toast(`${displayName(m)} can now use flawless`);
      }
      close();
      await refresh();
    });

    const nothingYet = !data.trips.length && !data.paths.length;
    body.append(
      el('p', { class: 'muted' }, 'Choose their trips and learning paths. You can pick more than one.'),
      el('h3', {}, '\uD83E\uDDF3 Trips'),
      data.trips.length
        ? el('div', {}, data.trips.map((t) => pick(`${t.name} \u00b7 ${tripDates(t)}`, picked.trips, t.id)))
        : el('p', { class: 'empty' }, 'No trips yet.'),
      el('h3', {}, '\uD83D\uDCDA Learning paths'),
      data.paths.length
        ? el('div', {}, data.paths.map((p) => pick(pathLabel(p), picked.paths, p.id)))
        : el('p', { class: 'empty' }, 'No learning paths yet.'),
      nothingYet
        ? el('p', { class: 'msg' }, 'Add a trip or learning path first, in the Trips or Learning paths tab.')
        : el('div', { class: 'sheet-foot' }, confirm, hint));
    update();
  }

  function requestRow(m, { showDecline = true } = {}) {
    const approve = el('button', { type: 'button', class: 'ok' }, 'Approve\u2026');
    const declineBtn = showDecline ? el('button', { type: 'button', class: 'bad' }, 'Decline') : null;
    const buttons = [approve, declineBtn].filter(Boolean);
    approve.addEventListener('click', () => openApprove(m));
    declineBtn?.addEventListener('click', () => decline(m, buttons));
    return el('li', { class: 'item', style: 'align-items:flex-start' },
      avatar(m),
      el('div', { class: 'body' },
        el('div', { class: 'title' }, displayName(m)),
        el('div', { class: 'sub' }, m.full_name ? `${m.email} \u00b7 ` : '', `asked ${fmtTime(m.requested_at)}`),
        m.message ? el('div', { class: 'note' }, m.message) : null,
        el('div', { class: 'actions' }, buttons)));
  }

  function drawRequests() {
    const wrap = el('div', {},
      el('section', { class: 'panel' },
        el('h2', {}, 'New join requests'),
        data.pending.length
          ? el('ul', { class: 'list' }, data.pending.map((m) => requestRow(m)))
          : el('p', { class: 'empty' }, 'No new requests.')));
    if (data.declined.length) {
      wrap.append(el('section', { class: 'panel' },
        el('h2', {}, 'Declined'),
        el('ul', { class: 'list' }, data.declined.map((m) => requestRow(m, { showDecline: false })))));
    }
    return wrap;
  }

  // ---- Assigning (shared by people, trips and paths) ---------------------

  const isOnTrip = (tripId, userId) =>
    data.tripMembers.some((r) => r.trip_id === tripId && r.user_id === userId);
  const isOnPath = (pathId, userId) =>
    data.pathMembers.some((r) => r.path_id === pathId && r.user_id === userId);

  // A checkbox row that adds or removes one assignment right away.
  function assignCheck(label, checked, table, row) {
    const box = el('input', { type: 'checkbox' });
    box.checked = checked;
    box.addEventListener('change', async () => {
      box.disabled = true;
      const want = box.checked;
      let q = supabase.from(table);
      if (want) q = q.insert(row);
      else {
        q = q.delete();
        for (const [k, v] of Object.entries(row)) q = q.eq(k, v);
      }
      const ok = await run(q);
      if (!ok) box.checked = !want;
      else toast(want ? 'Assigned' : 'Removed');
      box.disabled = false;
    });
    return el('label', { class: 'check' }, box, el('span', {}, label));
  }

  // ---- People -----------------------------------------------------------

  async function removePerson(m, button, close) {
    const name = displayName(m);
    if (!window.confirm(`Remove ${name} from flawless?\n\nThey lose all their trips and learning paths. ` +
      'If they sign in again, they can ask to join again.')) return;
    button.disabled = true;
    const { error } = await supabase.rpc('remove_member', { p_user_id: m.user_id });
    if (error) {
      button.disabled = false;
      toast(/remove_member/.test(error.message)
        ? 'Removing isn\u2019t set up yet. Run 0003_remove_member.sql in Supabase (see the README).'
        : error.message, true);
      return;
    }
    toast(`${name} was removed`);
    close(); // closing the sheet refreshes the lists
  }

  function openPerson(m) {
    const { body, close } = openSheet(displayName(m), refresh);
    const isMe = me?.email && m.email === me.email;
    const remove = isMe ? null
      : el('button', { type: 'button', class: 'bad' }, 'Remove from flawless');
    remove?.addEventListener('click', () => removePerson(m, remove, close));
    body.append(
      el('h3', {}, '\uD83E\uDDF3 Trips'),
      data.trips.length
        ? el('div', {}, data.trips.map((t) => assignCheck(
          `${t.name} · ${tripDates(t)}`, isOnTrip(t.id, m.user_id),
          'trip_members', { trip_id: t.id, user_id: m.user_id })))
        : el('p', { class: 'empty' }, 'No trips yet. Add one in the Trips tab.'),
      el('h3', {}, '\uD83D\uDCDA Learning paths'),
      data.paths.length
        ? el('div', {}, data.paths.map((p) => assignCheck(
          pathLabel(p), isOnPath(p.id, m.user_id),
          'learning_path_members', { path_id: p.id, user_id: m.user_id })))
        : el('p', { class: 'empty' }, 'No learning paths yet. Add one in the Learning paths tab.'),
      remove ? el('div', { style: 'margin-top:22px' }, remove) : '');
  }

  function drawPeople() {
    return el('section', { class: 'panel' },
      el('h2', {}, 'People'),
      el('p', { class: 'muted', style: 'margin-top:-6px' }, 'Tap someone to choose their trips and learning paths.'),
      data.approved.length
        ? el('ul', { class: 'list' }, data.approved.map((m) => {
          const trips = data.trips.filter((t) => isOnTrip(t.id, m.user_id));
          const paths = data.paths.filter((p) => isOnPath(p.id, m.user_id));
          return el('li', {
            class: 'item tap', tabindex: '0', role: 'button',
            onclick: () => openPerson(m),
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPerson(m); } },
          },
          avatar(m),
          el('div', { class: 'body' },
            el('div', { class: 'title' }, displayName(m)),
            m.full_name ? el('div', { class: 'sub' }, m.email) : null,
            trips.length || paths.length
              ? el('div', { class: 'chips' },
                trips.map((t) => el('span', { class: 'chip' }, '\uD83E\uDDF3 ', t.name)),
                paths.map((p) => el('span', { class: 'chip' }, '\uD83D\uDCDA ', pathLabel(p))))
              : el('div', { class: 'sub' }, 'Nothing assigned yet')));
        }))
        : el('p', { class: 'empty' }, 'No approved people yet. Approve a request first.'));
  }

  // ---- Trips and learning paths -------------------------------------------

  function openPeoplePicker(title, isOn, table, rowFor, onOpenPath, onTest) {
    let leaving = false; // opening the path replaces the dashboard, so don't redraw it on close
    const { body, close } = openSheet(title, () => { if (!leaving) refresh(); });
    // el() leaves out null children; body.append() would show them as the text "null".
    body.append(el('div', {},
      onOpenPath
        ? el('button', { type: 'button', class: 'secondary', style: 'margin:10px 0 4px',
          onclick: () => { leaving = true; close(); onOpenPath(); } }, 'Open this path and practise')
        : null,
      onTest
        ? el('button', { type: 'button', class: 'secondary', style: 'margin:4px 0',
          onclick: () => { leaving = true; close(); onTest(); } }, '\uD83D\uDCC5 Test date and plan')
        : null,
      el('p', { class: 'muted' }, 'Who is on it?'),
      data.approved.length
        ? el('div', {}, data.approved.map((m) => assignCheck(
          displayName(m), isOn(m.user_id), table, rowFor(m.user_id))))
        : el('p', { class: 'empty' }, 'No approved people yet.')));
  }

  function namesOn(isOn) {
    const names = data.approved.filter((m) => isOn(m.user_id)).map(displayName);
    return names.length ? names.join(', ') : 'Nobody assigned yet';
  }

  function tapItem(onOpen, ...content) {
    return el('li', {
      class: 'item tap', tabindex: '0', role: 'button', onclick: onOpen,
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } },
    }, el('div', { class: 'body' }, content));
  }

  function drawTrips() {
    const name = el('input', { id: 'trip-name', required: true, maxlength: '120', placeholder: 'e.g. Eilat, spring break' });
    const start = el('input', { id: 'trip-start', type: 'date' });
    const end = el('input', { id: 'trip-end', type: 'date' });
    const add = el('button', { type: 'submit' }, 'Add trip');
    const form = el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (start.value && end.value && end.value < start.value) {
          toast('The trip ends before it starts', true);
          return;
        }
        add.disabled = true;
        const ok = await run(supabase.from('trips').insert({
          name: name.value.trim(), starts_on: start.value || null, ends_on: end.value || null,
        }), 'Trip added');
        add.disabled = false;
        if (ok) refresh();
      },
    },
      el('label', { class: 'field', for: 'trip-name' }, 'Trip name'), name,
      el('div', { class: 'row' },
        el('div', {}, el('label', { class: 'field', for: 'trip-start' }, 'Starts'), start),
        el('div', {}, el('label', { class: 'field', for: 'trip-end' }, 'Ends'), end)),
      add);

    return el('div', {},
      el('section', { class: 'panel' },
        el('h2', {}, 'Trips'),
        data.trips.length
          ? el('ul', { class: 'list' }, data.trips.map((t) => tapItem(
            () => openPeoplePicker(t.name, (uid) => isOnTrip(t.id, uid), 'trip_members',
              (uid) => ({ trip_id: t.id, user_id: uid })),
            el('div', { class: 'title' }, t.name),
            el('div', { class: 'sub' }, tripDates(t)),
            el('div', { class: 'sub' }, namesOn((uid) => isOnTrip(t.id, uid))))))
          : el('p', { class: 'empty' }, 'No trips yet.')),
      el('section', { class: 'panel' }, el('h2', {}, 'New trip'), form));
  }

  function drawPaths() {
    const subject = el('input', { id: 'path-subject', required: true, maxlength: '80', placeholder: 'e.g. Math, English, Piano' });
    const title = el('input', { id: 'path-title', maxlength: '120', placeholder: 'Optional, e.g. Fractions' });
    const add = el('button', { type: 'submit' }, 'Add learning path');
    const form = el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        add.disabled = true;
        const ok = await run(supabase.from('learning_paths').insert({
          subject: subject.value.trim(), title: title.value.trim() || null,
        }), 'Learning path added');
        add.disabled = false;
        if (ok) refresh();
      },
    },
      el('label', { class: 'field', for: 'path-subject' }, 'Subject'), subject,
      el('label', { class: 'field', for: 'path-title' }, 'Title'), title,
      add);

    return el('div', {},
      el('section', { class: 'panel' },
        el('h2', {}, 'Learning paths'),
        data.paths.length
          ? el('ul', { class: 'list' }, data.paths.map((p) => tapItem(
            () => openPeoplePicker(pathLabel(p), (uid) => isOnPath(p.id, uid), 'learning_path_members',
              (uid) => ({ path_id: p.id, user_id: uid }),
              p.bank ? () => openPath(view, supabase, p.id, () => renderAdmin(view, supabase, me, isCurrent)) : null,
              p.bank ? () => openTestSettings(supabase, p.id, refresh) : null),
            el('div', { class: 'title' }, pathLabel(p)),
            p.bank ? el('div', { class: 'sub' }, '\uD83D\uDC51 Practice path (lessons, skills and review)') : null,
            el('div', { class: 'sub' }, namesOn((uid) => isOnPath(p.id, uid))))))
          : el('p', { class: 'empty' }, 'No learning paths yet.')),
      el('section', { class: 'panel' }, el('h2', {}, 'New learning path'), form));
  }

  view.replaceChildren(el('p', { class: 'muted center' }, 'Loading…'));
  await refresh();
}

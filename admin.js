// The admin dashboard: join requests, people and activities.
// The database refuses every change here unless the signed-in user is an
// admin (row level security), so this page can't grant rights by itself.
import {
  el, run, toast, avatar, displayName, fmtTime, openSheet, tapRow,
} from './ui.js';
import { TYPES, typeOf, loadActivities, activityBody, activityLabel, rolesOf, roleLabel } from './activities.js';
import { drawSchoolTab, openSchool } from './school.js';
import { drawToday, hasDayItems } from './today.js';
import { remindersSection, myRemindersCard } from './reminders.js';

const TABS = [
  { id: 'requests', label: 'Requests' },
  { id: 'people', label: 'People' },
  { id: 'activities', label: 'Activities' },
  { id: 'school', label: 'School' },
  // Only for an admin who is on activities of their own (a learning plan, say): their own day (today.js).
  { id: 'today', label: 'My day' },
];

export async function renderAdmin(view, supabase, me, isCurrent = () => true, startTab = null) {
  let tab = startTab;
  let data = null;

  async function load() {
    const [members, activities, onActivity, session] = await Promise.all([
      run(supabase.from('members')
        .select('user_id, email, full_name, avatar_url, message, status, requested_at, decided_at')
        .order('requested_at', { ascending: false })),
      loadActivities(supabase),
      supabase.from('activity_members').select('activity_id, user_id, role')
        .then((res) => (res.error ? supabase.from('activity_members').select('activity_id, user_id') : res))
        .then((res) => (res.error ? null : res.data)),
      supabase.auth.getSession(),
    ]);
    data = {
      members: members || [],
      activities: activities || [],
      onActivity: Array.isArray(onActivity) ? onActivity : [],
    };
    // The activities this admin is on themselves, for the My day tab.
    const myId = session?.data?.session?.user?.id;
    const mine = new Set(data.onActivity.filter((r) => r.user_id === myId).map((r) => r.activity_id));
    data.mine = data.activities.filter((a) => mine.has(a.id));  // with my_role, from loadActivities
    data.hasDay = hasDayItems(data.mine);
    data.approved = data.members
      .filter((m) => m.status === 'approved')
      .sort((a, b) => displayName(a).localeCompare(displayName(b)));
    data.pending = data.members.filter((m) => m.status === 'pending');
    data.declined = data.members.filter((m) => m.status === 'declined');
    if (!tab || (tab === 'today' && !data.hasDay)) tab = data.pending.length ? 'requests' : 'people';
  }

  async function refresh() {
    await load();
    if (!isCurrent()) return; // someone else signed in meanwhile
    draw();
  }

  function draw() {
    const tabs = el('nav', { class: 'tabs', role: 'tablist' },
      TABS.filter((t) => t.id !== 'today' || data.hasDay).map((t) => el('button', {
        type: 'button', role: 'tab', 'aria-selected': String(t.id === tab),
        onclick: () => { tab = t.id; draw(); window.scrollTo({ top: 0 }); },
      }, t.label, t.id === 'requests' && data.pending.length
        ? el('span', { class: 'badge' }, String(data.pending.length)) : null)));

    const body = {
      requests: drawRequests,
      people: drawPeople,
      activities: drawActivities,
      school: () => drawSchoolTab(data, me, (m) => openSchool(view, supabase, m,
        () => renderAdmin(view, supabase, me, isCurrent, 'school'))),
      today: () => el('div', {}, drawToday(supabase, data.mine, (a, start) => typeOf(a).open(view, supabase, a,
        { onBack: () => renderAdmin(view, supabase, me, isCurrent, 'today'), isAdmin: true, start })),
      myRemindersCard(supabase)),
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

  // Approving opens a sheet where you pick the person's activities (one or
  // more). Approve first, then add the picks: the database only lets approved
  // members be assigned.
  function openApprove(m) {
    const { body, close } = openSheet(`Approve ${displayName(m)}`, null, 'Cancel');
    const picked = new Map(); // activity id -> role
    const confirm = el('button', { type: 'button', class: 'ok', disabled: true }, 'Approve');
    const hint = el('p', { class: 'muted center', style: 'margin:8px 0 0;font-size:.88rem' },
      'Pick at least one activity.');

    const update = () => {
      const n = picked.size;
      confirm.disabled = n === 0;
      confirm.textContent = n === 0 ? 'Approve' : `Approve and add to ${n}`;
      hint.hidden = n > 0;
    };

    const pick = (a) => {
      const box = el('input', { type: 'checkbox' });
      const role = roleSelect(a, null, (r) => { if (picked.has(a.id)) picked.set(a.id, r); });
      box.addEventListener('change', () => {
        if (box.checked) picked.set(a.id, role ? role.value : rolesOf(a)[0].id); else picked.delete(a.id);
        update();
      });
      return el('div', { class: 'check-role' }, el('label', { class: 'check' }, box, el('span', {}, activityLabel(a))), role);
    };

    confirm.addEventListener('click', async () => {
      confirm.disabled = true;
      confirm.textContent = 'Approving\u2026';
      const approved = await run(
        supabase.rpc('decide_join_request', { p_user_id: m.user_id, p_approve: true }));
      if (!approved) { update(); return; }

      const { error } = await supabase.from('activity_members').insert(
        [...picked].map(([activity_id, role]) => ({ activity_id, user_id: m.user_id, role })));
      if (error) {
        toast(`${displayName(m)} is approved, but some picks weren\u2019t saved. Add them in People.`, true);
      } else {
        toast(`${displayName(m)} can now use flawless`);
      }
      close();
      await refresh();
    });

    const nothingYet = !data.activities.length;
    body.append(
      el('p', { class: 'muted' }, 'Choose their activities. You can pick more than one.'),
      nothingYet
        ? el('p', { class: 'msg' }, 'Add an activity first, in the Activities tab.')
        : el('div', {}, data.activities.map((a) => pick(a)),
          el('div', { class: 'sheet-foot' }, confirm, hint)));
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

  // ---- Assigning (shared by people and activities) ----------------------

  const onRow = (activityId, userId) =>
    data.onActivity.find((r) => r.activity_id === activityId && r.user_id === userId);
  const isOn = (activityId, userId) => !!onRow(activityId, userId);

  // The role picker for an activity whose type has more than one role (a learning path:
  // student or parent; 0020). null for the others: they get their one role.
  function roleSelect(a, current, onChange) {
    const roles = rolesOf(a);
    if (roles.length < 2) return null;
    const select = el('select', { class: 'role', 'aria-label': `Role on ${a.name}` },
      roles.map((r) => el('option', { value: r.id, selected: r.id === (current || roles[0].id) }, r.label)));
    select.addEventListener('change', () => onChange(select.value, select));
    return select;
  }

  // A checkbox row that adds or removes one person on one activity right away, with
  // their role on it where the type has a choice.
  function assignCheck(label, a, userId) {
    const activityId = a.id;
    const table = 'activity_members';
    const current = onRow(activityId, userId);
    const box = el('input', { type: 'checkbox' });
    box.checked = !!current;
    const role = roleSelect(a, current?.role, async (value, select) => {
      if (!box.checked) return; // used when ticked
      select.disabled = true;
      const ok = await run(supabase.from(table).update({ role: value })
        .eq('activity_id', activityId).eq('user_id', userId), `Now ${roleLabel(a, value).toLowerCase()}`);
      if (ok) data.onActivity = data.onActivity.map((r) => (r.activity_id === activityId && r.user_id === userId ? { ...r, role: value } : r));
      else select.value = onRow(activityId, userId)?.role || rolesOf(a)[0].id;
      select.disabled = false;
    });
    box.addEventListener('change', async () => {
      box.disabled = true;
      const want = box.checked;
      const row = { activity_id: activityId, user_id: userId };
      let q = supabase.from(table);
      if (want) q = q.insert(role ? { ...row, role: role.value } : row);
      else {
        q = q.delete();
        for (const [k, v] of Object.entries(row)) q = q.eq(k, v);
      }
      const ok = await run(q);
      if (!ok) box.checked = !want;
      else {
        toast(want ? (role ? `Added as ${roleLabel(a, role.value).toLowerCase()}` : 'Added') : 'Removed');
        data.onActivity = want
          ? [...data.onActivity, { ...row, role: role ? role.value : rolesOf(a)[0].id }]
          : data.onActivity.filter((r) => !(r.activity_id === activityId && r.user_id === userId));
      }
      box.disabled = false;
    });
    return el('div', { class: 'check-role' }, el('label', { class: 'check' }, box, el('span', {}, label)), role);
  }

  // "Math: 9th grade" or, for a role that isn't the type's first, "Math: 9th grade (parent)".
  const withRole = (text, a, userId) => {
    const r = onRow(a.id, userId)?.role;
    return r && r !== rolesOf(a)[0].id ? `${text} (${roleLabel(a, r).toLowerCase()})` : text;
  };

  // ---- People -----------------------------------------------------------

  async function removePerson(m, button, close) {
    const name = displayName(m);
    if (!window.confirm(`Remove ${name} from flawless?\n\nThey come off all their activities. ` +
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
    body.append(el('div', {},
      el('h3', {}, 'Activities'),
      data.activities.length
        ? el('div', {}, data.activities.map((a) => assignCheck(activityLabel(a), a, m.user_id)))
        : el('p', { class: 'empty' }, 'No activities yet. Add one in the Activities tab.'),
      // Reminders for this person (reminders.js, 0022): time, days, message, which activities.
      remindersSection(supabase, m, data.activities, (activityId) => isOn(activityId, m.user_id)),
      remove ? el('div', { style: 'margin-top:22px' }, remove) : null));
  }

  function drawPeople() {
    return el('section', { class: 'panel' },
      el('h2', {}, 'People'),
      el('p', { class: 'muted', style: 'margin-top:-6px' }, 'Tap someone to choose their activities.'),
      data.approved.length
        ? el('ul', { class: 'list' }, data.approved.map((m) => {
          const mine = data.activities.filter((a) => isOn(a.id, m.user_id));
          return el('li', {
            class: 'item tap', tabindex: '0', role: 'button',
            onclick: () => openPerson(m),
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPerson(m); } },
          },
          avatar(m),
          el('div', { class: 'body' },
            el('div', { class: 'title' }, displayName(m)),
            m.full_name ? el('div', { class: 'sub' }, m.email) : null,
            mine.length
              ? el('div', { class: 'chips' }, mine.map((a) => el('span', { class: 'chip' }, withRole(activityLabel(a), a, m.user_id))))
              : el('div', { class: 'sub' }, 'No activities yet')));
        }))
        : el('p', { class: 'empty' }, 'No approved people yet. Approve a request first.'));
  }

  // ---- Activities -----------------------------------------------------------

  function namesOn(activityId) {
    const a = data.activities.find((x) => x.id === activityId) || { id: activityId };
    const names = data.approved.filter((m) => isOn(activityId, m.user_id)).map((m) => withRole(displayName(m), a, m.user_id));
    return names.length ? `\uD83D\uDC65 ${names.join(', ')}` : 'Nobody on it yet';
  }

  // One activity: open its own screen, its type's extras, and who is on it.
  function openActivity(a) {
    const t = typeOf(a);
    let leaving = false; // opening the activity replaces the dashboard, so don't redraw it on close
    const { body, close } = openSheet(`${t.icon} ${a.name}`, () => { if (!leaving) refresh(); });
    const back = () => renderAdmin(view, supabase, me, isCurrent);
    body.append(el('div', {},
      el('p', { class: 'muted', style: 'margin:8px 0 4px' }, `${t.label} \u00b7 ${t.describe(a)}`),
      t.canOpen(a)
        ? el('button', { type: 'button', class: 'secondary', style: 'margin:6px 0 4px',
          onclick: () => { leaving = true; close(); t.open(view, supabase, a, { onBack: back, isAdmin: true }); } },
        t.openLabel)
        : null,
      t.adminExtras(a, supabase, refresh).map((x) => el('button', {
        type: 'button', class: 'secondary', style: 'margin:4px 0',
        onclick: () => { leaving = true; close(); x.onClick(); },
      }, x.label)),
      el('h3', {}, 'Who is on it?'),
      data.approved.length
        ? el('div', {}, data.approved.map((m) => assignCheck(displayName(m), a, m.user_id)))
        : el('p', { class: 'empty' }, 'No approved people yet.')));
  }

  // The "new activity" form: pick a type, then name, dates and the type's own fields.
  function newActivityForm() {
    let type = 'trip';
    const typeButtons = Object.entries(TYPES).map(([id, t]) => el('button', {
      type: 'button', role: 'radio', 'aria-checked': String(id === type),
      onclick: () => { type = id; drawFields(); },
    }, `${t.icon} ${t.label}`));
    const name = el('input', { id: 'act-name', required: true, maxlength: '120' });
    const start = el('input', { id: 'act-start', type: 'date' });
    const end = el('input', { id: 'act-end', type: 'date' });
    const extra = el('div', {});
    const inputs = {};
    const add = el('button', { type: 'submit' }, 'Add');

    function drawFields() {
      const t = TYPES[type];
      typeButtons.forEach((b, i) => b.setAttribute('aria-checked', String(Object.keys(TYPES)[i] === type)));
      name.placeholder = t.namePlaceholder || '';
      add.textContent = `Add ${t.label.toLowerCase()}`;
      for (const k of Object.keys(inputs)) delete inputs[k];
      extra.replaceChildren(...t.fields.flatMap((f) => {
        const input = el('input', {
          id: `act-${f.key}`, maxlength: String(f.maxlength || 200), placeholder: f.placeholder || '',
          required: !!f.required,
        });
        inputs[f.key] = input;
        return [el('label', { class: 'field', for: `act-${f.key}` }, f.label), input];
      }));
    }

    const form = el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (start.value && end.value && end.value < start.value) {
          toast('It ends before it starts', true);
          return;
        }
        const details = Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, i.value.trim()]));
        add.disabled = true;
        const ok = await run(supabase.rpc('create_activity', {
          p_type: type, p_name: name.value.trim(),
          p_starts_on: start.value || null, p_ends_on: end.value || null, p_details: details,
        }), `${TYPES[type].label} added`);
        add.disabled = false;
        if (ok) refresh();
      },
    },
      el('label', { class: 'field' }, 'Type'),
      el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'Type' }, typeButtons),
      el('label', { class: 'field', for: 'act-name' }, 'Name'), name,
      el('div', { class: 'row' },
        el('div', {}, el('label', { class: 'field', for: 'act-start' }, 'Starts (optional)'), start),
        el('div', {}, el('label', { class: 'field', for: 'act-end' }, 'Ends (optional)'), end)),
      extra,
      add);
    drawFields();
    return form;
  }

  function drawActivities() {
    return el('div', {},
      el('section', { class: 'panel' },
        el('h2', {}, 'Activities'),
        data.activities.length
          ? el('ul', { class: 'list' }, data.activities.map((a) => tapRow(() => openActivity(a), { class: 'activity' },
            ...activityBody(a, el('div', { class: 'sub' }, namesOn(a.id))))))
          : el('p', { class: 'empty' }, 'No activities yet.')),
      el('section', { class: 'panel' }, el('h2', {}, 'New activity'), newActivityForm()));
  }

  view.replaceChildren(el('p', { class: 'muted center' }, 'Loading…'));
  await refresh();
}

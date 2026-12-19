// A trip: where to, the countdown, and a day-by-day plan (tables trip_details
// and trip_plan, supabase/migrations/0009). Everyone on the trip sees it; the
// admin adds and changes the plan. The database enforces that, not this page.
import { el, run, toast, openSheet, activityDates, todayIso, daysBetween } from './ui.js';

const MAX_DAYS = 60; // a longer trip shows only the days that have something planned
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });

function isoToDate(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}
function addDays(iso, n) {
  const d = isoToDate(iso);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const hhmm = (t) => (t ? t.slice(0, 5) : '');

// Where a trip stands today: before, during or after.
export function tripWhen(a) {
  if (!a.starts_on) return null;
  const today = todayIso();
  const end = a.ends_on || a.starts_on;
  const until = daysBetween(today, a.starts_on);
  if (until > 1) return { state: 'before', text: `In ${until} days` };
  if (until === 1) return { state: 'before', text: 'Tomorrow!' };
  if (daysBetween(today, end) >= 0) {
    const day = daysBetween(a.starts_on, today) + 1;
    const total = daysBetween(a.starts_on, end) + 1;
    return { state: 'during', text: total > 1 ? `Day ${day} of ${total}` : 'Today!' };
  }
  return { state: 'after', text: 'Trip ended' };
}

// The trip's days, as "YYYY-MM-DD": every day from start to end (when that
// isn't too many), plus any other day that has something planned.
function tripDays(trip, items) {
  const days = new Set(items.map((i) => i.day).filter(Boolean));
  if (trip.starts_on) {
    const end = trip.ends_on || trip.starts_on;
    const span = daysBetween(trip.starts_on, end) + 1;
    if (span <= MAX_DAYS) for (let i = 0; i < span; i += 1) days.add(addDays(trip.starts_on, i));
  }
  return [...days].sort();
}

const mapsLink = (place) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;

export function openTrip(view, supabase, trip, { onBack, isAdmin = false } = {}) {
  let drawSeq = 0;

  async function load() {
    const [act, details, plan] = await Promise.all([
      run(supabase.from('activities').select('id, type, name, starts_on, ends_on').eq('id', trip.id).maybeSingle()),
      run(supabase.from('trip_details').select('destination, notes').eq('activity_id', trip.id).maybeSingle()),
      run(supabase.from('trip_plan').select('id, day, at, title, place, notes').eq('activity_id', trip.id)
        .order('day', { ascending: true, nullsFirst: false })
        .order('at', { ascending: true, nullsFirst: true })
        .order('created_at', { ascending: true })),
    ]);
    if (!act || act === true) return null;
    trip = { ...trip, ...act, ...(details && details !== true ? details : {}) };
    return Array.isArray(plan) ? plan : [];
  }

  async function draw() {
    const seq = ++drawSeq;
    view.replaceChildren(el('p', { class: 'muted center' }, 'Loading\u2026'));
    const items = await load();
    if (seq !== drawSeq) return;
    if (!items) {
      view.replaceChildren(backButton(), el('p', { class: 'empty' }, 'This trip couldn\u2019t be loaded.'));
      return;
    }

    const today = todayIso();
    const days = tripDays(trip, items);
    const ideas = items.filter((i) => !i.day);

    const dayPanels = days.map((day) => {
      const dayItems = items.filter((i) => i.day === day);
      const number = trip.starts_on ? daysBetween(trip.starts_on, day) + 1 : null;
      const label = number && number >= 1 && (!trip.ends_on || day <= trip.ends_on) ? `Day ${number}` : 'Extra day';
      return el('section', { class: 'panel tday' + (day === today ? ' today' : '') },
        el('div', { class: 'tday-head' },
          el('div', {},
            el('div', { class: 'tday-num' }, label, day === today ? el('span', { class: 'tnow' }, 'Today') : null),
            el('div', { class: 'tday-date' }, dayFmt.format(isoToDate(day)))),
          isAdmin ? el('button', { type: 'button', class: 'secondary small', onclick: () => itemSheet(days, { day }) }, '+ Add') : null),
        dayItems.length
          ? el('ul', { class: 'tlist' }, dayItems.map((i) => itemRow(i, days)))
          : el('p', { class: 'tempty' }, 'Nothing planned yet'));
    });

    const ideasPanel = ideas.length || isAdmin
      ? el('section', { class: 'panel tday ideas' },
        el('div', { class: 'tday-head' },
          el('div', {}, el('div', { class: 'tday-num' }, '\uD83D\uDCA1 Ideas'),
            el('div', { class: 'tday-date' }, 'Things to do, no day yet')),
          isAdmin ? el('button', { type: 'button', class: 'secondary small', onclick: () => itemSheet(days, { day: null }) }, '+ Add') : null),
        ideas.length
          ? el('ul', { class: 'tlist' }, ideas.map((i) => itemRow(i, days)))
          : el('p', { class: 'tempty' }, 'No ideas yet'))
      : null;

    view.replaceChildren(el('div', { class: 'trip' },
      backButton(),
      hero(),
      days.length || ideasPanel ? null
        : el('p', { class: 'empty' }, 'Nothing planned yet.'),
      ...dayPanels,
      ideasPanel));
    window.scrollTo(0, 0);
  }

  function backButton() {
    return el('button', { type: 'button', class: 'secondary small back', onclick: onBack }, '\u2190 Back');
  }

  function hero() {
    const when = tripWhen(trip);
    return el('section', { class: 'trip-hero' },
      el('div', { class: 'thero-top' },
        el('span', { class: 'thero-icon', 'aria-hidden': 'true' }, '\u2708\uFE0F'),
        when ? el('span', { class: `tpill ${when.state}` }, when.text) : null),
      el('h2', {}, trip.name),
      trip.destination ? el('div', { class: 'thero-where' }, '\uD83D\uDCCD ', trip.destination) : null,
      el('div', { class: 'thero-dates' }, activityDates(trip)),
      trip.notes ? el('p', { class: 'thero-notes' }, trip.notes) : null,
      isAdmin ? el('button', { type: 'button', class: 'secondary small thero-edit', onclick: editTrip }, 'Edit trip') : null);
  }

  function itemRow(i, days) {
    const content = [
      el('div', { class: 'ttime' }, hhmm(i.at) || '\u00b7'),
      el('div', { class: 'tbody' },
        el('div', { class: 'ttitle' }, i.title),
        i.place
          ? el('a', { class: 'tplace', href: mapsLink(i.place), target: '_blank', rel: 'noopener noreferrer',
            onclick: (e) => e.stopPropagation() }, '\uD83D\uDCCD ', i.place)
          : null,
        i.notes ? el('div', { class: 'tnotes' }, i.notes) : null),
    ];
    if (!isAdmin) return el('li', { class: 'titem' }, ...content);
    const open = () => itemSheet(days, i);
    return el('li', {
      class: 'titem tap', tabindex: '0', role: 'button', onclick: open,
      onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } },
    }, ...content);
  }

  // Add or change one thing in the plan (admins only).
  function itemSheet(days, item) {
    const existing = !!item.id;
    const { body, close } = openSheet(existing ? 'Change the plan' : 'Add to the plan', null, 'Cancel');
    const day = el('select', { id: 'plan-day' },
      el('option', { value: '' }, 'No day yet (idea)'),
      days.map((d) => el('option', { value: d },
        `${trip.starts_on && d >= trip.starts_on ? `Day ${daysBetween(trip.starts_on, d) + 1} \u00b7 ` : ''}${dayFmt.format(isoToDate(d))}`)));
    day.value = item.day || '';
    const at = el('input', { id: 'plan-at', type: 'time', value: hhmm(item.at) });
    const title = el('input', { id: 'plan-title', required: true, maxlength: '120', placeholder: 'e.g. Visit the Ghibli Museum', value: item.title || '' });
    const place = el('input', { id: 'plan-place', maxlength: '200', placeholder: 'Optional, e.g. Mitaka, Tokyo', value: item.place || '' });
    const notes = el('textarea', { id: 'plan-notes', maxlength: '1000', placeholder: 'Optional: tickets, who books, what to bring' });
    notes.value = item.notes || '';
    const save = el('button', { type: 'submit' }, existing ? 'Save' : 'Add');
    const remove = existing ? el('button', { type: 'button', class: 'bad' }, 'Delete') : null;

    const form = el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        save.disabled = true;
        const row = {
          day: day.value || null, at: at.value || null, title: title.value.trim(),
          place: place.value.trim() || null, notes: notes.value.trim() || null,
        };
        const q = existing
          ? supabase.from('trip_plan').update(row).eq('id', item.id)
          : supabase.from('trip_plan').insert({ ...row, activity_id: trip.id });
        const ok = await run(q, existing ? 'Saved' : 'Added');
        save.disabled = false;
        if (ok) { close(); draw(); }
      },
    },
      el('div', { class: 'row' },
        el('div', {}, el('label', { class: 'field', for: 'plan-day' }, 'Day'), day),
        el('div', {}, el('label', { class: 'field', for: 'plan-at' }, 'Time (optional)'), at)),
      el('label', { class: 'field', for: 'plan-title' }, 'What'), title,
      el('label', { class: 'field', for: 'plan-place' }, 'Where'), place,
      el('label', { class: 'field', for: 'plan-notes' }, 'Notes'), notes,
      el('div', { class: 'actions' }, save, remove));

    remove?.addEventListener('click', async () => {
      if (!window.confirm(`Delete \u201c${item.title}\u201d from the plan?`)) return;
      remove.disabled = true;
      const ok = await run(supabase.from('trip_plan').delete().eq('id', item.id), 'Deleted');
      remove.disabled = false;
      if (ok) { close(); draw(); }
    });
    body.append(form);
  }

  // Change the trip's name, dates, destination and notes (admins only).
  function editTrip() {
    const { body, close } = openSheet('Edit trip', null, 'Cancel');
    const name = el('input', { id: 'trip-name', required: true, maxlength: '120', value: trip.name });
    const start = el('input', { id: 'trip-start', type: 'date', value: trip.starts_on || '' });
    const end = el('input', { id: 'trip-end', type: 'date', value: trip.ends_on || '' });
    const where = el('input', { id: 'trip-where', maxlength: '120', placeholder: 'e.g. Tokyo and Kyoto', value: trip.destination || '' });
    const notes = el('textarea', { id: 'trip-notes', maxlength: '2000', placeholder: 'Optional: flights, hotel, anything everyone should know' });
    notes.value = trip.notes || '';
    const save = el('button', { type: 'submit' }, 'Save');
    body.append(el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (start.value && end.value && end.value < start.value) { toast('The trip ends before it starts', true); return; }
        save.disabled = true;
        const [a, d] = await Promise.all([
          run(supabase.from('activities').update({
            name: name.value.trim(), starts_on: start.value || null, ends_on: end.value || null,
          }).eq('id', trip.id)),
          run(supabase.from('trip_details').update({
            destination: where.value.trim() || null, notes: notes.value.trim() || null,
          }).eq('activity_id', trip.id)),
        ]);
        save.disabled = false;
        if (a && d) { toast('Saved'); close(); draw(); }
      },
    },
      el('label', { class: 'field', for: 'trip-name' }, 'Trip name'), name,
      el('div', { class: 'row' },
        el('div', {}, el('label', { class: 'field', for: 'trip-start' }, 'Starts'), start),
        el('div', {}, el('label', { class: 'field', for: 'trip-end' }, 'Ends'), end)),
      el('label', { class: 'field', for: 'trip-where' }, 'Where to'), where,
      el('label', { class: 'field', for: 'trip-notes' }, 'Notes for everyone'), notes,
      save));
  }

  draw();
}

// A trip: where to, the countdown, a map of the plan, and a day-by-day plan
// (tables trip_details and trip_plan, supabase/migrations/0009 and 0023), and
// the Live translator (translator.js), a phrasebook (phrasebook.js), and each item's files: confirmations,
// tickets and QR codes (trip-files.js, 0025), kept on the phone for offline use.
// Everyone on the trip sees it. A planner on the trip (and the admin) changes it
// and asks about it (trip-ask.js); a traveller only looks (0029). The database
// enforces that, not this page. The People tab (trip-people.js, 0034) shows where
// everyone on the trip is, for those who chose to share it.
//
// The map (tripmap.js) shows every plan item whose place has been found, as a
// numbered pin in its day's colour. A place is looked up once, when a planner
// saves it, and kept with the item (places.js); a planner can also put a pin
// on the map by hand.
import { el, run, toast, openSheet, activityDates, todayIso, daysBetween } from './ui.js';
import { findPlace, mapStops, dayColor, hasSpot, directionsLink, normalUrl, safeUrl, hostOf } from './places.js';
import { makeTripMap } from './tripmap.js';
import { openTranslator } from './translator.js';
import { LANGUAGES, languageName } from './translator-core.js';
import { loadTripFiles, filesBlock, showPasses, isPass, saveTripOffline, rereadMails, uploadFiles, fileSummary, fileIcon, openFile } from './trip-files.js';
import { askBar } from './trip-ask.js';
import { openCosts } from './trip-costs.js';
import { loadTodos, todoTab, placeTodos, openCount } from './trip-todos.js';
import { openTripEmail } from './trip-email.js';
import { openPhoneShare } from './trip-phone.js';
import { peopleTab, resumeSharing, isSharing } from './trip-people.js';
import { phrasebooksFor, phrasebookPage } from './phrasebook.js';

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

// Spots are kept to about a metre (6 decimals).
const round = (x) => Math.round(x * 1e6) / 1e6;

const mapsLink = (place) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(place)}`;

// offline: a copy kept on this phone (trip-files.js); the trip is then read only.
export function openTrip(view, supabase, trip, { onBack, isAdmin = false, offline = null } = {}) {
  if (offline) isAdmin = false;
  // A planner changes the trip; a traveller (the default role) only looks.
  const canPlan = !offline && (isAdmin || trip.my_role === 'planner');
  let drawSeq = 0;
  let files = [];            // the trip's files (trip_files); filesOk is false before 0025 ran
  let filesOk = false;
  let me = null;             // the signed-in user's id, for "files I added"
  let savedNote = null;      // the hero's line about the copy kept on this phone
  let savedText = '';        // what it last said (a page redraw keeps it)
  let lastSave = 0;
  // Before 0023 ran, plan items have no spot on the map: the map then stays away.
  let hasPlaces = true;
  let mapCtl = null;       // the map on screen (tripmap.js), taken down before each redraw
  let mapSection = null;
  let dayFilter;           // the day the map shows ("YYYY-MM-DD"), 'ideas', or null for all; undefined: not chosen yet
  let refreshMap = () => {}; // redraws the day chips and the pins after dayFilter changes
  let pickDay = () => {};    // a day's name tapped in the list: that day on the map
  // On a phone the plan is two screens, the list and the map, swiped left and right (or
  // picked at the top). What's chosen on one shows on the other.
  let swipeMode = false;     // this draw is the phone's list | map
  let phonePane = 'list';    // the screen shown: 'list' or 'map'
  let paneGo = null;         // turns to a screen
  let swipeInit = null;      // places the screens once they're on the page
  let paneY = null;          // where the list was scrolled when the map took over
  let listHot = null;        // what the map chose, to bring into view back on the list: { id } or { day }
  let mapToDay = () => {};   // the map shows a day (pan only) if it has places there
  let planItems = [];        // the plan as last drawn, for the translator's "where" list
  let tab = 'plan';          // 'plan', 'files' (every file, by date) or 'todo' (the to-do list)
  let todos = [];            // the trip's to-dos (trip_todos); todosOk is false before 0032 ran
  let todosOk = false;
  let peopleCtl = null;      // the People tab (trip-people.js) while it's on screen
  let pageId = null;         // the plan item shown as its own page, or null for the trip
  let listY = 0;             // where the trip's list was scrolled when a page opened
  let tripRoot = null;       // what's on screen for this trip (to know when it has left)
  let focusRow = null;       // the row to put the keyboard back on when a place closes
  let mapView = null;        // where the person left the map { lat, lng, zoom }: the next map opens there
  let hasLinks = true;       // before 0041 ran, plan items have no links
  // The bar at the bottom (a rail on the left on a wide screen): the trip itself, and its
  // phrasebook. Switching adds no Back step: Back leaves the trip, as in apps.
  // 'trip', 'translate', 'phrases' or 'more' (planners); this browser tab remembers it per trip.
  const sectionKey = `flawless.trip.section.${trip.id}`;
  let section = (() => { try { return sessionStorage.getItem(sectionKey) || 'trip'; } catch { return 'trip'; } })();
  let tripY = null;          // where the Trip section was scrolled when another section opened
  // The translator, once opened, stays running beside the other sections (its microphone,
  // its connection and what was said), until the trip is left.
  let trHost = null;         // the translator's own box, moved in and out of the page
  let trCtl = null;          // its controls ({ close })
  let trLive = false;        // this phone is translating (microphone or demo)
  let trWatch = null;        // notices the trip has been left, to switch the microphone off
  let afterBack = null;      // where to go once Back has closed an open place (another section or tab)
  let leaveSection = null;   // stops what the current section left running (the phrase voice)
  const stopPeople = () => { if (peopleCtl) { peopleCtl.stop(); peopleCtl = null; } };
  if (!offline && supabase) resumeSharing(supabase, trip);

  async function loadPlan() {
    const ask = (cols) => supabase.from('trip_plan').select(cols).eq('activity_id', trip.id)
      .order('day', { ascending: true, nullsFirst: false })
      .order('at', { ascending: true, nullsFirst: true })
      .order('created_at', { ascending: true });
    const basic = 'id, day, at, title, place, notes';
    let { data, error } = await ask(`${basic}, lat, lng, geo_label, links`);
    if (error && /\blinks\b/.test(error.message || '')) {
      hasLinks = false;
      ({ data, error } = await ask(`${basic}, lat, lng, geo_label`));
    }
    if (error && /\b(lat|lng|geo_label)\b/.test(error.message || '')) {
      hasPlaces = false;
      ({ data, error } = await ask(basic));
    }
    if (error) { toast(error.message || 'Something went wrong', true); return null; }
    return data || [];
  }

  // Before 0026 ran, a trip has no languages: they're left out.
  let hasLanguages = true;
  async function loadDetails() {
    const ask = (cols) => supabase.from('trip_details').select(cols).eq('activity_id', trip.id).maybeSingle();
    let { data, error } = await ask('destination, notes, languages');
    if (error && /\blanguages\b/.test(error.message || '')) {
      hasLanguages = false;
      ({ data, error } = await ask('destination, notes'));
    }
    if (error) { toast(error.message || 'Something went wrong', true); return null; }
    return data;
  }

  async function load() {
    if (offline) {
      trip = { ...trip, ...offline.trip };
      hasPlaces = false;
      files = offline.files || [];
      filesOk = true;
      todos = offline.todos || [];
      todosOk = Array.isArray(offline.todos);
      return offline.items || [];
    }
    const [act, details, plan, tf, session, td] = await Promise.all([
      run(supabase.from('activities').select('id, type, name, starts_on, ends_on').eq('id', trip.id).maybeSingle()),
      loadDetails(),
      loadPlan(),
      loadTripFiles(supabase, trip.id),
      supabase.auth.getSession(),
      loadTodos(supabase, trip.id),
    ]);
    files = tf.files;
    filesOk = tf.ok;
    todos = td.todos;
    todosOk = td.ok;
    me = session?.data?.session?.user?.id || null;
    if (!act || act === true) return null;
    trip = { ...trip, ...act, ...(details && details !== true ? details : {}) };
    return Array.isArray(plan) ? plan : [];
  }

  // cached: draw from what's already loaded (opening or closing a place beside the list).
  async function draw({ keepScroll = false, restoreY = null, cached = false } = {}) {
    const seq = ++drawSeq;
    const scrollY = window.scrollY;
    if (mapCtl) { mapCtl.remove(); mapCtl = null; }
    stopPeople();
    if (leaveSection) { leaveSection(); leaveSection = null; }
    if (!keepScroll) view.replaceChildren(tripRoot = el('p', { class: 'muted center' }, 'Loading\u2026'));
    const items = cached && planItems ? planItems : await load();
    if (seq !== drawSeq) return;
    if (!items) {
      view.replaceChildren(backButton(), el('p', { class: 'empty' }, 'This trip couldn\u2019t be loaded.'));
      return;
    }

    planItems = items;
    // The other sections (after loading: the trip's languages and files decide which there are).
    if (section !== 'trip' && !navSections().includes(section)) section = 'trip';
    if (section === 'more') {
      view.replaceChildren(tripRoot = el('div', { class: 'trip trip-wide has-nav on-more' },
        backButton(), morePage(), ...navBits()));
      window.scrollTo(0, 0);
      return;
    }
    if (section === 'translate') {
      view.replaceChildren(tripRoot = el('div', { class: 'trip trip-wide has-nav on-translate' },
        backButton(), offline ? translatorOffline() : translatorBox(), ...navBits()));
      window.scrollTo(0, 0);
      return;
    }
    if (section === 'phrases') {
      // The phrasebook works from the phone alone: no plan, map or network needed.
      const page = phrasebookPage(phrasebooksFor(trip.languages)[0]);
      leaveSection = page.stop;
      view.replaceChildren(tripRoot = el('div', { class: 'trip trip-wide has-nav on-phrases' },
        backButton(), page.node, ...navBits()));
      window.scrollTo(0, 0);
      return;
    }
    const today = todayIso();
    const days = tripDays(trip, items);
    const pageItem = pageId ? items.find((i) => i.id === pageId) : null;
    if (pageId && !pageItem) pageId = null; // deleted meanwhile: back to the trip
    // On a wide screen a place opens beside the list (in the map's place); on a phone
    // it's a page of its own.
    const wideNow = wideScreen();
    const paneItem = pageItem && wideNow && tab === 'plan' ? pageItem : null;
    const nav = navSections().length > 1;
    if (pageItem && wideNow && !paneItem) pageId = null; // another tab on a wide screen: the place closes
    if (pageItem && !wideNow) {
      view.replaceChildren(tripRoot = itemPage(seq, days, items, pageItem));
      window.scrollTo(0, keepScroll ? scrollY : 0);
      if (!offline && filesOk) keepOffline(items);
      return;
    }
    const ideas = items.filter((i) => !i.day);
    const { stops, missing } = hasPlaces ? mapStops(items, days) : { stops: [], missing: [] };
    const stopOf = new Map(stops.map((s) => [s.item.id, s]));
    if (dayFilter === undefined) {
      // On a trip day, start the map on today when today has stops.
      dayFilter = stops.some((s) => s.day === today) ? today : null;
    }

    const dayPanels = days.map((day, index) => {
      const dayItems = items.filter((i) => i.day === day);
      const label = dayLabel(day);
      return el('section', { class: 'panel tday' + (day === today ? ' today' : ''), 'data-day': day },
        el('div', { class: 'tday-head' },
          // A day with places on the map: tapping its name shows that day there, like its pin.
          el(stops.some((s) => s.day === day) ? 'button' : 'div', stops.some((s) => s.day === day) ? {
            type: 'button', class: 'tday-pick', 'aria-pressed': String(dayFilter === day),
            'aria-label': `Show ${label} on the map`, onclick: () => pickDay(day),
          } : {},
            el('div', { class: 'tday-num' },
              hasPlaces ? el('span', { class: 'tdot', style: `--c:${dayColor(index)}`, 'aria-hidden': 'true' }) : null,
              label, day === today ? el('span', { class: 'tnow' }, 'Today') : null),
            el('div', { class: 'tday-date' }, dayFmt.format(isoToDate(day)))),
          canPlan ? el('button', { type: 'button', class: 'secondary small', onclick: () => itemSheet(days, { day }) }, '+ Add') : null),
        dayItems.length
          ? el('ul', { class: 'tlist' }, dayItems.map((i) => itemRow(i, days, stopOf.get(i.id))))
          : el('p', { class: 'tempty' }, 'Nothing planned yet'));
    });

    const ideasPanel = ideas.length || canPlan
      ? el('section', { class: 'panel tday ideas' },
        el('div', { class: 'tday-head' },
          el('div', {}, el('div', { class: 'tday-num' }, '\uD83D\uDCA1 Ideas'),
            el('div', { class: 'tday-date' }, 'Things to do, no day yet')),
          canPlan ? el('button', { type: 'button', class: 'secondary small', onclick: () => itemSheet(days, { day: null }) }, '+ Add') : null),
        ideas.length
          ? el('ul', { class: 'tlist' }, ideas.map((i) => itemRow(i, days, stopOf.get(i.id))))
          : el('p', { class: 'tempty' }, 'No ideas yet'))
      : null;

    // Files that aren't on any item yet (an email that couldn't be matched, or a moved item's).
    const loose = files.filter((f) => !f.plan_id);
    const loosePanel = filesOk && loose.length
      ? el('section', { class: 'panel tday tloose' },
        el('div', { class: 'tday-head' },
          el('div', {}, el('div', { class: 'tday-num' }, '\uD83D\uDCE5 Not placed yet'),
            el('div', { class: 'tday-date' }, canPlan ? 'Tap \u22EF on a file to put it on its plan item'
              : 'Files with no plan item'))),
        canPlan && loose.some((f) => f.mail_id) ? el('button', {
          type: 'button', class: 'secondary small treread',
          onclick: async (e) => {
            const b = e.currentTarget;
            b.disabled = true;
            b.textContent = 'Reading\u2026';
            const ids = loose.filter((f) => f.mail_id).map((f) => f.mail_id);
            const placed = await rereadMails(supabase, ids);
            const total = new Set(ids).size;
            toast(placed ? `${placed} of ${total} placed on the plan` : 'Still couldn\u2019t tell where it goes. Tap \u22EF to place it.', !placed);
            lastSave = 0;
            draw({ keepScroll: true });
          },
        }, '\uD83D\uDD04 Read the emails again') : null,
        filesBlock(loose, fileCtx(null, 'Trip files', items)))
      : null;

    const showFiles = filesOk && tab === 'files';
    const showTodos = todosOk && tab === 'todo';
    const showPeople = !offline && tab === 'people';
    if (showPeople) peopleCtl = peopleTab({ supabase, trip });
    const openItem = (i) => itemView(days, i);
    // A place open on a wide screen: its details in a panel between the list and the map
    // (like a maps app), and the map stays, on that place's day with the place marked.
    const pane = paneItem ? itemPage(seq, days, items, paneItem, { pane: true }) : null;
    const paneStop = paneItem ? stopOf.get(paneItem.id) : null;
    if (paneStop) dayFilter = paneStop.day || 'ideas';
    mapSection = hasPlaces && !showFiles && !showTodos && !showPeople
      ? mapPanel(seq, days, stops, missing, { markId: paneStop ? paneItem.id : null }) : null;
    swipeMode = !wideNow && tab === 'plan' && !!mapSection;
    paneGo = null;
    // A planner's chat box at the bottom: ask about the trip, and + to add photos,
    // camera shots or files (under "Not placed yet"; an item's own sheet adds straight to it).
    const bar = canPlan ? askBar({
      supabase, trip, items,
      onOpenItem: openItem,
      // The chat added to the to-do list: show it on the next look, and let its chips open it.
      onTodosAdded: () => draw({ keepScroll: true }),
      // A plan change the chat suggested and the planner approved: written as them.
      onApplyChange: (c) => applyChange(c),
      onPlanChanged: () => { lastSave = 0; draw({ keepScroll: true }); },
      onShowTodos: todosOk ? () => { tab = 'todo'; draw(); } : null,
      onUpload: async (picked) => {
        if (!filesOk) { toast('Files aren\u2019t switched on for trips yet', true); return; }
        const n = await uploadFiles(supabase, trip.id, null, picked);
        if (n) {
          toast(`${n === 1 ? 'Added' : `${n} files added`} under \u201cNot placed yet\u201d. Tap \u22EF to put ${n === 1 ? 'it' : 'them'} on an item.`);
          lastSave = 0;
          draw({ keepScroll: true });
        }
      },
    }) : null;
    view.replaceChildren(tripRoot = el('div', { class: 'trip trip-wide' + (bar ? ' with-ask' : '') + (nav ? ' has-nav' : '') + (showPeople || showFiles || showTodos ? '' : ' on-plan') },
      backButton(),
      hero(),
      filesOk || todosOk || !offline ? tabs() : null,
      ...(showPeople ? [peopleCtl.node] : showFiles ? [filesTab(items, days)] : showTodos ? [todoTab({
        supabase, trip, todos, items, canEdit: canPlan, today,
        onChange: () => draw({ keepScroll: true }), onOpenItem: openItem, dayName: dayLabel,
      })] : [
        // The plan: on a phone one column (not placed yet, map, days); on a wide screen
        // the days on the left and the map on the right, staying in view (styles.css).
        swipeMode ? paneSwipe([loosePanel, ...dayPanels, ideasPanel]) :
        el('div', { class: 'tsplit' + (mapSection ? '' : ' no-map') + (pane ? ' with-pane' : '') },
          mapSection ? el('div', { class: 'tside' }, mapSection) : null,
          pane ? el('div', { class: 'tpanecol' }, pane) : null,
          el('div', { class: 'tlist' },
            loosePanel,
            days.length || ideasPanel ? null
              : el('p', { class: 'empty' }, 'Nothing planned yet.'),
            ...dayPanels,
            ideasPanel))]),
      bar,
      ...(nav ? navBits() : [])));
    tripRoot.classList.toggle('swipe-mode', swipeMode);
    window.scrollTo(0, restoreY != null ? restoreY : keepScroll ? scrollY : 0);
    if (swipeInit) { const go = swipeInit; swipeInit = null; go(); }
    if (pane) pane.querySelector('h2')?.focus({ preventScroll: true });
    else if (focusRow) {
      rowOf(focusRow)?.focus({ preventScroll: true });
    }
    focusRow = null;
    if (!offline && filesOk) keepOffline(items);
  }

  // Keep the plan and every file on this phone, at most once a minute.
  async function keepOffline(items) {
    if (Date.now() - lastSave < 60000) return;
    lastSave = Date.now();
    const n = await saveTripOffline(supabase, trip, items, files, todosOk ? todos : null);
    if (n === files.length) {
      savedText = files.length
        ? `\u2713 Plan and ${files.length === 1 ? '1 file' : `${files.length} files`} saved on this phone for offline use`
        : '\u2713 Plan saved on this phone for offline use';
      if (savedNote) savedNote.textContent = savedText;
    }
  }

  // Plan | Files | To-do | People
  function tabs() {
    const tabBtn = (id, label) => el('button', {
      type: 'button', role: 'tab', class: 'ttab', 'aria-selected': String(tab === id),
      onclick: () => { if (tab !== id) leavePlace(() => { pageId = null; tab = id; draw(); }); },
    }, label);
    return el('nav', { class: 'ttabs', role: 'tablist' },
      tabBtn('plan', '\uD83D\uDDD3\uFE0F Plan'),
      filesOk ? tabBtn('files', `\uD83D\uDCCE Files${files.length ? ` (${files.length})` : ''}`) : null,
      todosOk ? tabBtn('todo', `\u2705 To-do${openCount(todos) ? ` (${openCount(todos)})` : ''}`) : null,
      offline ? null : tabBtn('people', `\uD83D\uDC65 People${isSharing(trip.id) ? ' \uD83D\uDCCD' : ''}`));
  }

  // Every file of the trip, by the day it's for, with what it is: booking PDFs,
  // emailed confirmations, ticket and QR pictures. Works offline from the saved copy.
  function filesTab(items, days) {
    if (!files.length) {
      return el('section', { class: 'panel tday' }, el('p', { class: 'tempty' },
        canPlan ? 'No files yet. Tap + below to add tickets, QR codes or booking PDFs, or forward confirmation emails to the trip.'
          : 'No files yet.'));
    }
    const byId = new Map(items.map((i) => [i.id, i]));
    const rows = files.map((f) => ({ f, item: byId.get(f.plan_id) || null }))
      .map((r) => ({ ...r, s: fileSummary(r.f, r.item) }))
      .sort((a, b) => (a.s.day || '9999').localeCompare(b.s.day || '9999') || (a.f.created_at || '').localeCompare(b.f.created_at || ''));
    const passes = rows.map((r) => r.f).filter(isPass);
    const groups = new Map();
    for (const r of rows) {
      const key = r.s.day || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
    const row = ({ f, item, s }) => el('li', { class: 'fitem fall' },
      el('button', { type: 'button', class: 'fopen', onclick: () => openFile(supabase, f, { passes, title: item?.title || 'Trip files' }) },
        el('span', { class: 'ficon', 'aria-hidden': 'true' }, fileIcon(f)),
        el('span', { class: 'fbody' },
          el('span', { class: 'fname', dir: 'auto' }, s.title),
          s.line ? el('span', { class: 'fsub' }, s.line) : null,
          el('span', { class: 'fsub' }, `${s.place} \u00b7 ${s.how}`))),
      item && filesOk ? el('button', {
        type: 'button', class: 'secondary small fmore', 'aria-label': `Open \u201c${item.title}\u201d`,
        onclick: () => itemView(days, item),
      }, '\u203A') : null);
    return el('div', { class: 'tfiles-tab' },
      passes.length ? el('button', {
        type: 'button', class: 'fshow', onclick: () => showPasses(supabase, passes, 0, 'Tickets'),
      }, `\uD83C\uDFAB Show ${passes.length === 1 ? 'the ticket' : `all ${passes.length} tickets`} full screen`) : null,
      ...[...groups].map(([day, list]) => el('section', { class: 'panel tday' },
        el('div', { class: 'tday-head' }, el('div', {},
          el('div', { class: 'tday-num' }, day ? dayLabel(day) : 'No date'),
          day ? el('div', { class: 'tday-date' }, dayFmt.format(isoToDate(day))) : null)),
        el('ul', { class: 'flist' }, list.map(row)))));
  }

  function fileCtx(planId, title, items) {
    return {
      supabase, trip, planId, items: items || planItems, me, isAdmin, canEdit: canPlan, offline: !!offline, title,
      onChange: () => { lastSave = 0; draw({ keepScroll: true }); },
    };
  }

  function dayLabel(day) {
    const number = trip.starts_on ? daysBetween(trip.starts_on, day) + 1 : null;
    return number && number >= 1 && (!trip.ends_on || day <= trip.ends_on) ? `Day ${number}` : 'Extra day';
  }

  // The map of the whole plan, with a chip per day to show one day at a time.
  // markId: the place open beside the list; the map marks it and pans to it (never zooming).
  function mapPanel(seq, days, stops, missing, { markId = null } = {}) {
    if (!stops.length && !missing.length) return null; // no item has a place yet
    const box = el('div', { class: 'tmap-box', role: 'region', 'aria-label': 'Map of the trip plan' });
    const status = el('p', { class: 'tmap-status', role: 'status' });
    const shown = () => stops.filter((s) => (dayFilter === null ? true
      : dayFilter === 'ideas' ? !s.day : s.day === dayFilter));

    const chipDays = days.filter((d) => stops.some((s) => s.day === d));
    const chips = el('div', { class: 'tmap-days', role: 'group', 'aria-label': 'Show on the map' });
    const drawChips = () => {
      const chip = (value, text, color) => el('button', {
        type: 'button', class: 'tchip', 'aria-pressed': String(dayFilter === value),
        style: color ? `--c:${color}` : null,
        onclick: () => { dayFilter = value; drawChips(); markDays(); showStops({ pan: true }); },
      }, text);
      // replaceChildren is the browser's own: unlike el(), it writes a null as the text "null".
      chips.replaceChildren(...[
        chip(null, 'All days'),
        ...chipDays.map((d) => chip(d, dayLabel(d), dayColor(days.indexOf(d)))),
        stops.some((s) => !s.day) ? chip('ideas', 'Ideas', dayColor(-1)) : null,
      ].filter(Boolean));
    };
    // With no day chosen the map shows the days, one pin each, at the place nearest the
    // middle of that day's places; tapping one opens that day.
    const dayPins = chipDays.map((d) => {
      const own = stops.filter((s) => s.day === d);
      const lat = own.reduce((a, s) => a + s.lat, 0) / own.length;
      const lng = own.reduce((a, s) => a + s.lng, 0) / own.length;
      const at = own.reduce((best, s) => ((s.lat - lat) ** 2 + (s.lng - lng) ** 2 < (best.lat - lat) ** 2 + (best.lng - lng) ** 2 ? s : best));
      const index = days.indexOf(d);
      const label = dayLabel(d);
      const number = /^Day (\d+)$/.exec(label)?.[1] || null;
      return { key: d, lat: at.lat, lng: at.lng, color: dayColor(index), number, count: own.length,
        title: `${label} \u00b7 ${own.length === 1 ? '1 place' : `${own.length} places`}` };
    });
    // A chosen day (or the ideas): its places, highlighted, and the other days still on the
    // map, faded, so the whole trip stays in view.
    const showStops = ({ pan = false } = {}) => {
      if (dayPins.length) {
        const focus = dayFilter === null ? null : dayFilter;
        mapCtl?.showDays(dayPins, { pan, focus, stops: focus === null ? [] : shown() });
      } else {
        const list = shown();
        mapCtl?.show(list.length ? list : stops, { pan });
      }
      status.textContent = stops.length ? '' : 'No places on the map yet.';
    };
    const openDay = (day) => {
      dayFilter = day;
      drawChips();
      markDays();
      showStops({ pan: true });
      // Beside the map (a wide screen), the list goes to that day too; on a phone, once it's back.
      if (swipeMode) listHot = { day };
      else if (wideScreen()) [...view.querySelectorAll('.tday[data-day]')].find((p) => p.dataset.day === day)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    if (dayFilter !== null && dayFilter !== 'ideas' && !chipDays.includes(dayFilter)) dayFilter = null;
    mapToDay = (day) => {
      if (day === dayFilter || !(day === 'ideas' ? stops.some((s) => !s.day) : chipDays.includes(day))) return;
      dayFilter = day;
      drawChips();
      markDays();
      showStops({ pan: true });
    };
    drawChips();
    refreshMap = () => { drawChips(); markDays(); showStops(); };
    // A day's name tapped in the list: that day on the map; on a phone the map comes into view
    // (with the list and map as two screens, the map waits there, on that day).
    pickDay = (day) => {
      dayFilter = day;
      drawChips();
      markDays();
      showStops({ pan: true });
      if (!swipeMode && !wideScreen()) box.closest('.tmap')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };

    const findButton = canPlan && missing.length
      ? el('button', { type: 'button', class: 'secondary small', onclick: (e) => findMissing(e.currentTarget, missing) },
        `\uD83D\uDCCD Find ${missing.length === 1 ? '1 place' : `${missing.length} places`} on the map`)
      : null;
    const missingNote = missing.length
      ? el('p', { class: 'tmap-missing' },
        missing.length === 1 ? '1 place isn\u2019t on the map yet' : `${missing.length} places aren\u2019t on the map yet`,
        canPlan ? '' : `. A planner can pin ${missing.length === 1 ? 'it' : 'them'}.`)
      : null;
    const locate = el('button', {
      type: 'button', class: 'secondary small', 'aria-label': 'Show where I am',
      onclick: async (e) => {
        const b = e.currentTarget;
        b.disabled = true;
        try { await mapCtl?.locate(); } catch (err) { toast(err.message, true); }
        b.disabled = false;
      },
    }, '\uD83D\uDCCD Me');

    const section = el('section', { class: 'panel tmap' },
      el('div', { class: 'tday-head' },
        el('div', {},
          el('div', { class: 'tday-num' }, '\uD83D\uDDFA\uFE0F Map'),
          el('div', { class: 'tday-date' }, `${stops.length === 1 ? '1 place' : `${stops.length} places`}` +
            (chipDays.length ? ` over ${chipDays.length === 1 ? '1 day' : `${chipDays.length} days`}` : ''))),
        locate),
      stops.length ? chips : null,
      box,
      status,
      missingNote || findButton ? el('div', { class: 'tmap-foot' }, missingNote, findButton) : null);

    makeTripMap(box, {
      onMovePin: canPlan ? movePin : null,
      filesOf: (id) => fileCount(id),
      onOpenFiles: filesOk ? (item) => itemView(days, item) : null,
      onOpenItem: (item) => itemView(days, item),
      // With a place open beside the map, a tapped pin opens that place in the panel
      // (like a maps app); otherwise it brings the pin's row into view.
      onDay: openDay,
      onSelect: (id) => {
        const s = paneOpen() ? stops.find((x) => x.item.id === id) : null;
        if (s) itemView(days, s.item); else showRow(id);
      },
      view: mapView,
      onView: (v) => { mapView = v; },
    })
      .then((ctl) => {
        if (seq !== drawSeq) { ctl.remove(); return; }
        mapCtl = ctl;
        showStops();
        if (markId) ctl.focus(markId, { popup: false });
      })
      .catch(() => {
        box.replaceChildren(el('p', { class: 'tmap-off' }, 'The map couldn\u2019t load. It needs an internet connection.'));
      });
    return section;
  }

  // A place's details are open in the panel beside the list (a wide screen, the plan).
  function paneOpen() {
    return !!pageId && section === 'trip' && tab === 'plan' && wideScreen();
  }

  // The phone's plan: two screens side by side, the list and the map, swiped left and right
  // (native scroll snapping), or picked with List | Map at the top. A drag on the map moves
  // the map, so from the map, swipe on its left edge strip or tap List. What's chosen on one
  // shows on the other: a day or a place picked in the list is waiting on the map (pan only),
  // and a pin or day tapped on the map is in view back on the list.
  function paneSwipe(listNodes) {
    const listCard = el('div', { class: 'tcard tcard-list', id: 'tpane-list', role: 'tabpanel', 'aria-label': 'List' }, ...listNodes);
    const edge = el('div', { class: 'tmap-edge', title: 'Swipe right for the list', 'aria-hidden': 'true' });
    const mapCard = el('div', { class: 'tcard tcard-map', id: 'tpane-map', role: 'tabpanel', 'aria-label': 'Map' }, mapSection, edge);
    const cards = [listCard, mapCard];
    const pager = el('div', { class: 'tswipe', dir: 'ltr' }, ...cards);
    const mapDay = el('small', { class: 'tseg-day' });
    const listBtn = el('button', { type: 'button', role: 'tab', class: 'tseg-btn', 'aria-controls': 'tpane-list', onclick: () => go('list', { scroll: true }) }, '\uD83D\uDCCB List');
    const mapBtn = el('button', { type: 'button', role: 'tab', class: 'tseg-btn', 'aria-controls': 'tpane-map', onclick: () => go('map', { scroll: true }) }, '\uD83D\uDDFA\uFE0F Map', mapDay);
    const seg = el('div', { class: 'tseg', role: 'tablist', 'aria-label': 'List or map' }, listBtn, mapBtn);
    const wrap = el('div', { class: 'tplan-swipe' }, seg, pager);
    const idx = () => (phonePane === 'map' ? 1 : 0);
    // The day being read in the list: the panel just under List | Map. Leaving it for the map
    // shows that day there, as if its name were tapped.
    function dayInView() {
      const line = seg.getBoundingClientRect().bottom + 48;
      const panel = [...listCard.querySelectorAll('.tday')].find((p) => p.getBoundingClientRect().bottom > line);
      if (!panel || panel.getBoundingClientRect().top > window.innerHeight) return null;
      return panel.dataset.day || (panel.classList.contains('ideas') ? 'ideas' : null);
    }
    const fit = () => { pager.style.height = `${cards[idx()].offsetHeight}px`; };

    // scroll: also move the screens there (a tap); a swipe has moved them already.
    function go(pane, { scroll = false, smooth = true, first = false } = {}) {
      const was = phonePane;
      if (!first && was === 'list' && pane === 'map') { paneY = window.scrollY; mapToDay(dayInView()); }
      phonePane = pane;
      listBtn.setAttribute('aria-selected', String(pane === 'list'));
      mapBtn.setAttribute('aria-selected', String(pane === 'map'));
      cards.forEach((c, k) => { if (k === idx()) c.removeAttribute('inert'); else c.setAttribute('inert', ''); });
      tripRoot?.classList.toggle('on-map-pane', pane === 'map');
      fit();
      if (scroll) {
        const left = idx() * pager.clientWidth;
        if (pager.scrollTo) pager.scrollTo({ left, behavior: smooth ? 'smooth' : 'auto' }); else pager.scrollLeft = left;
      }
      if (first || pane === was) return;
      if (pane === 'map') {
        // The map fills the screen under List | Map.
        const top = wrap.getBoundingClientRect().top + window.scrollY;
        if (window.scrollY > top || window.scrollY + window.innerHeight < top + 200) window.scrollTo(0, top);
        requestAnimationFrame(() => mapCtl?.resize?.());
      } else {
        const hot = listHot;
        listHot = null;
        const target = hot?.id ? rowOf(hot.id)
          : hot?.day ? [...listCard.querySelectorAll('.tday[data-day]')].find((p) => p.dataset.day === hot.day) : null;
        if (target) target.scrollIntoView({ block: hot.id ? 'center' : 'start' });
        else if (paneY != null) window.scrollTo(0, paneY);
      }
    }
    let settle = null;
    pager.addEventListener('scroll', () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        const pane = Math.round(pager.scrollLeft / Math.max(1, pager.clientWidth)) ? 'map' : 'list';
        if (pane !== phonePane) go(pane); else fit();
      }, 110);
    }, { passive: true });
    paneGo = (pane) => go(pane, { scroll: true });
    swipeInit = () => {
      go(phonePane, { first: true });
      pager.scrollLeft = idx() * pager.clientWidth;
      markDays();
    };
    // A screen that grows or shrinks (a photo loading, a note opening): the pages follow it.
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => { if (pager.isConnected) fit(); else ro.disconnect(); });
      cards.forEach((c) => ro.observe(c));
    }
    return wrap;
  }

  function onPageResize() {
    if (!swipeMode || !tripRoot?.isConnected) return;
    const pager = tripRoot.querySelector('.tswipe');
    if (!pager) return;
    const k = phonePane === 'map' ? 1 : 0;
    pager.scrollLeft = k * pager.clientWidth;
    pager.style.height = `${pager.children[k].offsetHeight}px`;
  }

  // The day names in the list show which day the map is on.
  function markDays() {
    view.querySelectorAll('.tday[data-day] .tday-pick').forEach((b) => {
      b.setAttribute('aria-pressed', String(b.closest('.tday').dataset.day === dayFilter));
    });
    // The phone's Map button says which day the map is on.
    const tag = view.querySelector('.tseg-day');
    if (tag) tag.textContent = dayFilter === null || dayFilter === undefined ? '' : dayFilter === 'ideas' ? ' \u00b7 Ideas' : ` \u00b7 ${dayLabel(dayFilter)}`;
  }

  // The map stands beside the list (styles.css, same width).
  function wideScreen() {
    return typeof window.matchMedia === 'function' && window.matchMedia('(min-width: 1024px)').matches;
  }

  // An item's row in the list (ids are uuids, compared as text, not put in a selector).
  function rowOf(id) {
    return [...view.querySelectorAll('.titem[data-item]')].find((r) => r.dataset.item === id) || null;
  }

  // A pin tapped on the map beside the list: bring its row into view and mark it.
  function showRow(id) {
    if (swipeMode) {
      // The list is the other screen: mark the row, and bring it into view once it's back.
      view.querySelectorAll('.titem.hot').forEach((r) => r.classList.remove('hot'));
      rowOf(id)?.classList.add('hot');
      listHot = { id };
      return;
    }
    if (!wideScreen()) return;
    const row = rowOf(id);
    if (!row) return;
    view.querySelectorAll('.titem.hot').forEach((r) => r.classList.remove('hot'));
    row.classList.add('hot');
    row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // A place tapped in the list: the map shows that place's whole day, with this one
  // marked, and pans to it. It never changes the zoom: that's the person's.
  function focusOnMap(stop) {
    if (!mapCtl || !mapSection) return;
    if (swipeMode) paneGo?.('map'); // first: turning to the map picks the day in view, then this place's day wins
    const day = stop.day || 'ideas';
    if (dayFilter !== day) {
      dayFilter = day;
      refreshMap();
    }
    if (swipeMode) { /* already on the map */ } else if (!wideScreen()) mapSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    mapCtl.focus(stop.item.id);
  }

  // Admins: the next tap on the map is where this item is.
  function movePin(item) {
    if (!mapCtl || !mapSection) { toast('The map isn\u2019t ready yet', true); return; }
    if (swipeMode) paneGo?.('map');
    else if (!wideScreen()) mapSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const banner = el('div', { class: 'tmap-pick', role: 'status' },
      el('span', {}, `Tap the map where \u201c${item.title}\u201d is`),
      el('button', { type: 'button', class: 'secondary small', onclick: () => { cancel(); banner.remove(); } }, 'Cancel'));
    mapSection.querySelector('.tmap-box').before(banner);
    const cancel = mapCtl.pick(async ({ lat, lng }) => {
      banner.remove();
      const ok = await run(supabase.from('trip_plan')
        .update({ lat: round(lat), lng: round(lng), geo_label: 'Pinned on the map' }).eq('id', item.id), 'Pin saved');
      if (ok) draw({ keepScroll: true });
    });
  }

  // A change the trip chat suggested, approved by the planner. "" leaves a field as it is; notes "-"
  // clears them. A new or changed place is looked up on the map, as in the item's own sheet.
  async function applyChange(c) {
    if (c.action === 'remove') {
      return !!(await run(supabase.from('trip_plan').delete().eq('id', c.item_id), 'Removed from the plan'));
    }
    const row = {};
    if (c.day) row.day = c.day;
    if (c.at) row.at = c.at;
    if (c.title) row.title = c.title;
    if (c.place) row.place = c.place;
    if (c.notes) row.notes = c.notes === '-' ? null : c.notes;
    const back = hasPlaces ? 'id, place, lat' : 'id, place';
    const saved = await run(c.action === 'update'
      ? supabase.from('trip_plan').update(row).eq('id', c.item_id).select(back).single()
      : supabase.from('trip_plan').insert({ ...row, activity_id: trip.id }).select(back).single(),
    c.action === 'update' ? 'Changed' : 'Added to the plan');
    if (!saved) return false;
    if (hasPlaces && saved.place && saved.lat == null) {
      const result = await locateItem(saved);
      if (result === 'none') toast(`\u201c${saved.place}\u201d wasn\u2019t found on the map. Open it and use \u201cPin on the map\u201d.`, true);
    }
    return true;
  }

  // Look up one item's place and keep the spot with it. Returns 'found', 'none' or 'error'.
  async function locateItem(item) {
    let spot;
    try {
      spot = await findPlace(item.place, trip.destination);
    } catch {
      return 'error';
    }
    if (!spot) return 'none';
    const ok = await run(supabase.from('trip_plan')
      .update({ lat: round(spot.lat), lng: round(spot.lng), geo_label: spot.label }).eq('id', item.id));
    return ok ? 'found' : 'error';
  }

  async function findMissing(button, missing) {
    button.disabled = true;
    let found = 0;
    let failed = 0;
    for (const [k, item] of missing.entries()) {
      button.textContent = `Finding ${k + 1} of ${missing.length}\u2026`;
      const result = await locateItem(item);
      if (result === 'found') found += 1;
      if (result === 'error') failed += 1;
    }
    const left = missing.length - found;
    toast(found === missing.length ? 'All places are on the map'
      : `${found} found. ${left} not found${failed ? ' (the map search didn\u2019t answer)' : ''}: open ${left === 1 ? 'it' : 'them'} and use \u201cPin on the map\u201d.`,
    found !== missing.length);
    draw({ keepScroll: true });
  }

  function backButton() {
    return el('button', { type: 'button', class: 'secondary small back', onclick: () => { stopPeople(); stopTranslator(); stopListening(); onBack(); } }, '\u2190 Back');
  }

  // The sections in the bar: the trip, the live translator, and a phrasebook when the trip's
  // language has one.
  function navSections() {
    return ['trip', 'translate', ...(phrasebooksFor(trip.languages).length ? ['phrases'] : []), ...(canPlan ? ['more'] : [])];
  }
  function navBar() {
    const book = phrasebooksFor(trip.languages)[0];
    const item = (id, icon, label, extra = '', name = null) => el('button', {
      type: 'button', class: 'tnav-item' + extra, 'aria-current': section === id ? 'page' : null, 'aria-label': name,
      onclick: () => goSection(id),
    }, el('span', { class: 'tnav-icon', 'aria-hidden': 'true' }, icon), el('span', { class: 'tnav-label' }, label));
    return el('nav', { class: 'tnav', 'aria-label': 'Trip sections' },
      item('trip', '\uD83D\uDDFA\uFE0F', 'Trip'),
      item('translate', '\uD83D\uDDE3\uFE0F', 'Translate', trLive ? ' live' : '', trLive ? 'Translate (translating now)' : null),
      book ? item('phrases', '\uD83D\uDCAC', 'Phrases') : null,
      canPlan ? item('more', '\u22EF', 'More') : null);
  }
  // The bar, and while this phone translates from another section, a pill back to it.
  function navBits() {
    return [
      trLive && section !== 'translate' ? el('button', {
        type: 'button', class: 'tlive', onclick: () => goSection('translate'),
      }, el('span', { class: 'tlive-dot', 'aria-hidden': 'true' }), 'Translating \u00b7 tap to return') : null,
      navBar(),
    ].filter(Boolean);
  }
  // Swap in a fresh bar (the translator started or stopped) without redrawing the page.
  function refreshNav() {
    if (!tripRoot?.isConnected || !tripRoot.querySelector('.tnav')) return;
    tripRoot.querySelectorAll(':scope > .tnav, :scope > .tlive').forEach((n) => n.remove());
    tripRoot.append(...navBits());
  }

  // The translator's box: made the first time, then the same box each time.
  function translatorBox() {
    if (!trHost) {
      trHost = el('div', { class: 'ttranslate' });
      trCtl = openTranslator(trHost, supabase, trip, {
        items: planItems, embedded: true,
        onState: ({ live }) => { if (live !== trLive) { trLive = live; refreshNav(); } },
      });
      trWatch = setInterval(() => { if (!tripRoot?.isConnected) stopTranslator(); }, 3000);
    }
    return trHost;
  }
  function stopTranslator() {
    if (trWatch) { clearInterval(trWatch); trWatch = null; }
    const ctl = trCtl;
    trCtl = null;
    trHost = null;
    trLive = false;
    ctl?.close();
  }
  // Offline copy of the trip: the translator needs the internet; the phrasebook doesn't.
  function translatorOffline() {
    const book = phrasebooksFor(trip.languages)[0];
    return el('section', { class: 'panel ttr-off' },
      el('h2', {}, '\uD83D\uDDE3\uFE0F Translator'),
      el('p', {}, book ? `The live translator needs the internet. The ${book.name} phrases work without it.`
        : 'The live translator needs the internet.'),
      book ? el('button', { type: 'button', onclick: () => goSection('phrases') }, `\uD83D\uDCAC Open ${book.name} phrases`) : null);
  }
  function goSection(id) {
    if (id === section) {
      if (id === 'trip' && pageId) closePage(); // the Trip tab again: back to the whole trip
      return;
    }
    const go = () => {
      if (section === 'trip') tripY = window.scrollY;
      pageId = null;
      section = id;
      try { sessionStorage.setItem(sectionKey, id); } catch { /* private mode */ }
      if (id === 'trip') draw({ cached: planItems.length > 0, restoreY: tripY });
      else draw({ cached: planItems.length > 0 });
    };
    leavePlace(go);
  }

  // Leave an open place before going elsewhere: its Back step is used up first, so a later
  // Back leaves the trip rather than reopening nothing.
  function leavePlace(go) {
    if (pageId && window.history.state?.tripItem) { afterBack = go; window.history.back(); return; } // onPop goes on
    go();
  }

  function hero() {
    const when = tripWhen(trip);
    // Two groups: on a phone they read as one column (display: contents); on a wide
    // screen the details sit left and the buttons right, as one slim band.
    return el('section', { class: 'trip-hero' }, el('div', { class: 'thero-info' },
      el('div', { class: 'thero-top' },
        el('span', { class: 'thero-icon', 'aria-hidden': 'true' }, '\u2708\uFE0F'),
        when ? el('span', { class: `tpill ${when.state}` }, when.text) : null),
      el('h2', {}, trip.name),
      trip.destination ? el('div', { class: 'thero-where' }, '\uD83D\uDCCD ', trip.destination) : null,
      trip.languages?.length ? el('div', { class: 'thero-dates' }, '\uD83D\uDDE3\uFE0F ', trip.languages.map(languageName).join(', ')) : null,
      el('div', { class: 'thero-dates' }, activityDates(trip)),
      trip.notes ? el('p', { class: 'thero-notes' }, trip.notes) : null,
      offline ? el('p', { class: 'thero-saved' },
        `Offline copy from ${new Date(offline.saved_at).toLocaleString()}`) : null,
      !offline && filesOk ? (savedNote = el('p', { class: 'thero-saved' }, savedText)) : null));
  }

  // More (planners): the trip's settings and ways in, out of the top card.
  function morePage() {
    const row = (cls, icon, title, text, onclick) => el('button', { type: 'button', class: `tmore-row ${cls}`, onclick },
      el('span', { class: 'tmore-icon', 'aria-hidden': 'true' }, icon),
      el('span', { class: 'tmore-text' }, el('span', { class: 'tmore-title' }, title), el('span', { class: 'tmore-sub' }, text)),
      el('span', { class: 'tmore-go', 'aria-hidden': 'true' }, '\u203A'));
    return el('section', { class: 'tmore', 'aria-label': 'More' },
      el('h2', { class: 'tmore-head' }, trip.name),
      el('div', { class: 'panel tmore-list' },
        filesOk ? row('thero-mail', '\uD83D\uDCE7', 'Email confirmations to this trip', 'Forward a booking email and it lands on its day',
          () => openTripEmail(supabase, trip)) : null,
        filesOk ? row('thero-phone', '\uD83D\uDCF1', 'Share to this trip from your phone', 'Send files and emails here from other apps',
          () => openPhoneShare(supabase, trip)) : null,
        row('thero-edit', '\u270F\uFE0F', 'Edit trip', 'Name, dates, destination and languages', editTrip),
        row('thero-cost', '\uD83D\uDCB0', 'Usage and cost', 'What the chat and the translator have used',
          () => openCosts(supabase, trip))));
  }

  function itemRow(i, days, stop) {
    // Its pin on the map: the same number and colour; tapping it shows the pin.
    const pin = stop
      ? el('button', {
        type: 'button', class: 'tpin', style: `--c:${stop.color}`,
        'aria-label': `Show \u201c${i.title}\u201d on the map`,
        // With a place open in the panel, its pin opens this place there instead.
        onclick: (e) => { e.stopPropagation(); if (paneOpen()) itemView(days, i); else focusOnMap(stop); },
        onkeydown: (e) => e.stopPropagation(),
      }, stop.number ? String(stop.number) : '\u2605')
      : null;
    const content = [
      el('div', { class: 'ttime' }, hhmm(i.at) || '\u00b7'),
      el('div', { class: 'tbody' },
        el('div', { class: 'ttitle' }, i.title),
        i.place
          ? el('a', { class: 'tplace', href: mapsLink(i.place), target: '_blank', rel: 'noopener noreferrer',
            onclick: (e) => e.stopPropagation() }, '\uD83D\uDCCD ', i.place)
          : null,
        i.notes ? el('div', { class: 'tnotes' }, i.notes) : null),
      filesBadge(i, days),
      pin,
    ];
    // Anyone taps an item to open its page: where it is, its links and its files.
    const open = () => itemView(days, i);
    // On a wide screen the map is beside the list: pointing at a row lights up its pin.
    const hot = (on) => { if (stop && mapCtl?.highlight) mapCtl.highlight(on ? i.id : null); };
    return el('li', {
      class: 'titem tap' + (pageId === i.id ? ' hot' : ''), tabindex: '0', role: 'button', onclick: open, 'data-item': i.id,
      'aria-current': pageId === i.id ? 'true' : null,
      onmouseenter: () => hot(true), onmouseleave: () => hot(false), onfocus: () => hot(true), onblur: () => hot(false),
      onkeydown: (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } },
    }, ...content);
  }

  // How many files an item has, and how many are tickets (for the list and the map).
  function fileCount(id) {
    if (!filesOk) return null;
    const mine = files.filter((f) => f.plan_id === id);
    return { count: mine.length, passes: mine.filter(isPass).length };
  }

  // The item's files at a glance: 🎫 opens its tickets straight away, 📎 opens its files.
  function filesBadge(i, days) {
    if (!filesOk) return null;
    const mine = files.filter((f) => f.plan_id === i.id);
    if (!mine.length) return null;
    const passes = mine.filter(isPass);
    const docs = mine.length - passes.length;
    const stop = (e) => e.stopPropagation();
    return el('span', { class: 'tbadges' },
      passes.length ? el('button', {
        type: 'button', class: 'tpass', 'aria-label': `Show the tickets for \u201c${i.title}\u201d`,
        onclick: (e) => { stop(e); showPasses(supabase, passes, 0, i.title); }, onkeydown: stop,
      }, `\uD83C\uDFAB${passes.length > 1 ? ` ${passes.length}` : ''}`) : null,
      docs ? el('button', {
        type: 'button', class: 'tfiles', 'aria-label': `${docs === 1 ? '1 file' : `${docs} files`} on \u201c${i.title}\u201d`,
        onclick: (e) => { stop(e); itemView(days, i); }, onkeydown: stop,
      }, `\uD83D\uDCCE ${docs}`) : null);
  }

  // Open one plan item as its own page (from the list, the map, the Files tab, the chat).
  // The browser's (and Android's) Back closes the place: opening one adds a step to the
  // history, with no change to the address.
  function itemView(days, i) {
    const wide = wideScreen();
    if (!pageId) {
      listY = window.scrollY;
      window.history.pushState({ ...(window.history.state || {}), tripItem: i.id }, '');
    } else {
      window.history.replaceState({ ...(window.history.state || {}), tripItem: i.id }, '');
    }
    pageId = i.id;
    section = 'trip';
    if (wide) {
      tab = 'plan';
      draw({ keepScroll: true, cached: true });
    } else {
      draw();
    }
  }
  function closePage() {
    if (window.history.state?.tripItem) { window.history.back(); return; } // popstate closes it
    closeNow();
  }
  function closeNow() {
    if (!pageId) return;
    const wasOpen = pageId;
    pageId = null;
    if (wideScreen()) {
      focusRow = wasOpen;
      draw({ keepScroll: true, cached: true });
    } else {
      draw({ restoreY: listY });
    }
  }
  // Back pressed while a place is open; and a window crossing the wide-screen width.
  function onPop() {
    if (!tripRoot || !tripRoot.isConnected) { stopTranslator(); stopListening(); return; }
    if (pageId && window.history.state?.tripItem !== pageId) {
      if (afterBack) { const go = afterBack; afterBack = null; go(); return; }
      closeNow();
    }
  }
  const wideQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 1024px)') : null;
  function onWidth() {
    if (!tripRoot || !tripRoot.isConnected) { stopTranslator(); stopListening(); return; }
    if (pageId || (section === 'trip' && tab === 'plan')) draw({ keepScroll: true, cached: true });
  }
  function stopListening() {
    window.removeEventListener('popstate', onPop);
    window.removeEventListener('resize', onPageResize);
    view.removeEventListener('focusin', onFocusIn);
    view.removeEventListener('focusout', onFocusOut);
    wideQuery?.removeEventListener?.('change', onWidth);
  }
  window.addEventListener('popstate', onPop);
  window.addEventListener('resize', onPageResize);
  // Typing on a phone: the bar steps aside so the box sits right on the keyboard.
  const isTyping = (t) => t && (t.tagName === 'TEXTAREA' || (t.tagName === 'INPUT' && !/^(button|checkbox|radio|file|range|submit|color)$/.test(t.type)) || t.isContentEditable);
  const onFocusIn = (e) => { if (isTyping(e.target) && !wideScreen()) tripRoot?.classList?.add('kb-open'); };
  const onFocusOut = () => { setTimeout(() => { if (!isTyping(document.activeElement)) tripRoot?.classList?.remove('kb-open'); }, 50); };
  view.addEventListener('focusin', onFocusIn);
  view.addEventListener('focusout', onFocusOut);
  wideQuery?.addEventListener?.('change', onWidth);

  // One place or plan item as a page: when, where (a small map, directions), its links
  // (the place's website, a booking page), tickets, files and photos, and notes.
  // Everyone on the trip sees it; a planner adds links and files and edits it here.
  // pane: shown beside the list on a wide screen (a Close button instead of back).
  function itemPage(seq, days, items, i, { pane = false } = {}) {
    const mine = filesOk ? files.filter((f) => f.plan_id === i.id) : [];
    const passes = mine.filter(isPass);
    const ctx = fileCtx(i.id, i.title, items);
    const when = [i.day ? `${dayLabel(i.day)} \u00b7 ${dayFmt.format(isoToDate(i.day))}` : 'Idea, no day yet', hhmm(i.at)]
      .filter(Boolean).join(' \u00b7 ');
    const stop = hasPlaces ? mapStops(items, days).stops.find((st) => st.item.id === i.id) : null;

    // Where: a small map with its pin, and ways to get there.
    let where = null;
    if (stop || i.place) {
      // Beside the list the trip's own map shows the place, so the panel has no small map.
      const box = stop && !pane ? el('div', { class: 'tmap-box tpage-map', role: 'region', 'aria-label': `Map of \u201c${i.title}\u201d` }) : null;
      where = el('section', { class: 'panel tpage-where' },
        el('h3', {}, '\uD83D\uDCCD Where'),
        i.place ? el('p', { class: 'tpage-place' }, i.place) : null,
        box,
        el('div', { class: 'tpage-acts' },
          stop ? el('a', { class: 'button secondary small', href: directionsLink(stop.lat, stop.lng), target: '_blank', rel: 'noopener noreferrer' }, 'Directions') : null,
          i.place ? el('a', { class: 'button secondary small', href: mapsLink(i.place), target: '_blank', rel: 'noopener noreferrer' }, 'Google Maps') : null,
          canPlan && stop ? el('button', { type: 'button', class: 'secondary small', onclick: () => movePin(i) }, 'Move pin') : null));
      if (box) {
        mapSection = where;
        // The place's whole day, with this one marked, centred on it at the zoom the
        // person last chose (or a street-level first look).
        const dayStops = mapStops(items, days).stops.filter((st) => (st.day || null) === (stop.day || null));
        makeTripMap(box, {
          onMovePin: null,
          wheelZoom: false,
          view: { lat: stop.lat, lng: stop.lng, zoom: mapView?.zoom ?? 14 },
          onView: (v) => { mapView = { ...(mapView || v), zoom: v.zoom }; },
          onOpenItem: (it) => { if (it.id !== i.id) itemView(days, it); },
        }).then((ctl) => {
          if (seq !== drawSeq || pageId !== i.id) { ctl.remove(); return; }
          mapCtl = ctl;
          ctl.show(dayStops.length ? dayStops : [stop]);
          ctl.select(i.id);
        }).catch(() => box.replaceChildren(el('p', { class: 'tmap-status' }, 'The map couldn\u2019t load.')));
      }
    }

    return el('div', {
      class: pane ? 'tpage tpane' : 'trip tpage',
      ...(pane ? { role: 'region', 'aria-label': i.title, onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePage(); } } } : {}),
    },
      pane
        ? el('button', { type: 'button', class: 'secondary small back tpane-close', onclick: closePage, 'aria-label': `Close \u201c${i.title}\u201d` }, '\u00D7 Close')
        : el('button', { type: 'button', class: 'secondary small back', onclick: closePage }, `\u2190 ${trip.name}`),
      el('section', { class: 'panel tpage-head' },
        el('div', { class: 'tpage-when' }, when),
        el('h2', { tabindex: '-1' }, i.title)),
      passes.length ? el('button', {
        type: 'button', class: 'fshow', onclick: () => showPasses(supabase, passes, 0, i.title),
      }, `\uD83C\uDFAB Show ${passes.length === 1 ? 'the ticket' : `the ${passes.length} tickets`} full screen`) : null,
      where,
      linksPanel(i),
      todosOk ? placeTodos({
        supabase, trip, todos, items, item: i, canEdit: canPlan, today: todayIso(),
        onChange: () => draw({ keepScroll: true }), onOpenItem: (it) => itemView(days, it), dayName: dayLabel,
      }) : null,
      i.notes ? el('section', { class: 'panel' }, el('h3', {}, '\uD83D\uDCDD Notes'), el('p', { class: 'tnotes', dir: 'auto' }, i.notes)) : null,
      filesOk ? el('section', { class: 'panel tpage-files' },
        el('h3', {}, '\uD83D\uDCCE Tickets, files and photos'),
        filesBlock(mine, ctx)) : null,
      canPlan ? el('div', { class: 'actions' },
        el('button', { type: 'button', class: 'secondary', onclick: () => itemSheet(days, i) }, 'Edit this item')) : null);
  }

  // The item's links: the place's website, a booking or ticket page. Planners add and remove.
  function linksPanel(i) {
    const links = Array.isArray(i.links) ? i.links.filter((l) => safeUrl(l?.url)) : [];
    if (!links.length && (!canPlan || !hasLinks || offline)) return null;
    const save = async (next) => {
      const ok = await run(supabase.from('trip_plan').update({ links: next }).eq('id', i.id), 'Saved');
      if (ok) draw({ keepScroll: true });
    };
    const row = (l, k) => el('li', { class: 'tlink' },
      el('a', { href: safeUrl(l.url), target: '_blank', rel: 'noopener noreferrer' },
        el('span', { class: 'tlink-label', dir: 'auto' }, l.label || hostOf(l.url)),
        el('span', { class: 'tlink-host' }, hostOf(l.url))),
      canPlan && !offline ? el('button', {
        type: 'button', class: 'secondary small tlink-del', 'aria-label': `Remove the link ${l.label || hostOf(l.url)}`,
        onclick: () => { if (window.confirm(`Remove the link \u201c${l.label || hostOf(l.url)}\u201d?`)) save(links.filter((_, j) => j !== k)); },
      }, '\u2715') : null);
    const add = canPlan && !offline && hasLinks && links.length < 10 ? el('button', {
      type: 'button', class: 'secondary small tlink-add',
      onclick: () => {
        const url = normalUrl(window.prompt(links.length ? 'Paste the link (website, booking, tickets):' : `The website of \u201c${i.title}\u201d, or a booking page:`, 'https://'));
        if (url === null) return;
        if (!url) { toast('That isn\u2019t a web address', true); return; }
        const label = (window.prompt('A name for it (optional), e.g. Official site, Tickets:', '') || '').trim().slice(0, 80);
        save([...links, label ? { url, label } : { url }]);
      },
    }, links.length ? '+ Add a link' : '+ Add the website or a link') : null;
    return el('section', { class: 'panel tpage-links' },
      el('h3', {}, '\uD83D\uDD17 Links'),
      links.length ? el('ul', { class: 'tlinks' }, links.map(row)) : null,
      add);
  }

  // Add or change one thing in the plan (planners).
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
        const back = hasPlaces ? 'id, place, lat' : 'id, place';
        const q = existing
          ? supabase.from('trip_plan').update(row).eq('id', item.id).select(back).single()
          : supabase.from('trip_plan').insert({ ...row, activity_id: trip.id }).select(back).single();
        const saved = await run(q, existing ? 'Saved' : 'Added');
        save.disabled = false;
        if (!saved) return;
        close();
        // A new or changed place (0023 clears the old spot when the place changes): find it on the map.
        if (hasPlaces && saved.place && saved.lat == null) {
          const result = await locateItem(saved);
          if (result === 'none') toast(`\u201c${saved.place}\u201d wasn\u2019t found on the map. Open it and use \u201cPin on the map\u201d.`, true);
          if (result === 'error') toast('Saved, but the map search didn\u2019t answer. Try \u201cFind on the map\u201d later.', true);
        }
        draw({ keepScroll: true });
      },
    },
      el('div', { class: 'row' },
        el('div', {}, el('label', { class: 'field', for: 'plan-day' }, 'Day'), day),
        el('div', {}, el('label', { class: 'field', for: 'plan-at' }, 'Time (optional)'), at)),
      el('label', { class: 'field', for: 'plan-title' }, 'What'), title,
      el('label', { class: 'field', for: 'plan-place' }, 'Where'), place,
      el('label', { class: 'field', for: 'plan-notes' }, 'Notes'), notes,
      existing && hasPlaces ? pinRow(item, close) : null,
      el('div', { class: 'actions' }, save, remove));

    remove?.addEventListener('click', async () => {
      if (!window.confirm(`Delete \u201c${item.title}\u201d from the plan?`)) return;
      remove.disabled = true;
      const ok = await run(supabase.from('trip_plan').delete().eq('id', item.id), 'Deleted');
      remove.disabled = false;
      if (ok) { close(); draw({ keepScroll: true }); }
    });
    body.append(form);
  }

  // In the item's sheet (planners): where it is on the map, and ways to set it.
  function pinRow(item, closeSheet) {
    const onMap = hasSpot(item);
    const act = (label, fn) => el('button', { type: 'button', class: 'secondary small', onclick: fn }, label);
    return el('div', { class: 'tpinrow' },
      el('div', { class: 'field' }, 'On the map'),
      el('p', { class: 'tpinwhere' }, onMap ? `\uD83D\uDCCD ${item.geo_label || 'Pinned'}` : 'Not on the map yet'),
      el('div', { class: 'tpinacts' },
        act(onMap ? 'Move the pin' : 'Pin on the map', () => { closeSheet(); movePin(item); }),
        item.place && !onMap ? act('Find on the map', async (e) => {
          e.currentTarget.disabled = true;
          const result = await locateItem(item);
          if (result === 'found') { toast('Found on the map'); closeSheet(); draw({ keepScroll: true }); return; }
          e.currentTarget.disabled = false;
          toast(result === 'none' ? 'Not found. Use \u201cPin on the map\u201d instead.' : 'The map search didn\u2019t answer. Try again later.', true);
        }) : null,
        onMap ? act('Remove the pin', async () => {
          const ok = await run(supabase.from('trip_plan').update({ lat: null, lng: null, geo_label: null }).eq('id', item.id), 'Pin removed');
          if (ok) { closeSheet(); draw({ keepScroll: true }); }
        }) : null));
  }

  // Change the trip's name, dates, destination and notes (planners).
  function editTrip() {
    const { body, close } = openSheet('Edit trip', null, 'Cancel');
    const name = el('input', { id: 'trip-name', required: true, maxlength: '120', value: trip.name });
    const start = el('input', { id: 'trip-start', type: 'date', value: trip.starts_on || '' });
    const end = el('input', { id: 'trip-end', type: 'date', value: trip.ends_on || '' });
    const where = el('input', { id: 'trip-where', maxlength: '120', placeholder: 'e.g. Tokyo and Kyoto', value: trip.destination || '' });
    const notes = el('textarea', { id: 'trip-notes', maxlength: '2000', placeholder: 'Optional: flights, hotel, anything everyone should know' });
    notes.value = trip.notes || '';
    // Languages spoken there, in the order picked: the translator listens in the first one.
    const picked = [...(trip.languages || [])];
    const langBox = el('div', { class: 'tmap-days tlangs', role: 'group', 'aria-label': 'Languages spoken there' });
    const drawLangs = () => langBox.replaceChildren(...LANGUAGES.map((l) => el('button', {
      type: 'button', class: 'tchip', 'aria-pressed': String(picked.includes(l.code)),
      onclick: () => {
        const at = picked.indexOf(l.code);
        if (at >= 0) picked.splice(at, 1);
        else if (picked.length < 8) picked.push(l.code);
        drawLangs();
      },
    }, l.name)));
    drawLangs();
    const save = el('button', { type: 'submit' }, 'Save');
    body.append(el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (start.value && end.value && end.value < start.value) { toast('The trip ends before it starts', true); return; }
        save.disabled = true;
        const [a, d] = await Promise.all([
          run(supabase.rpc('trip_update_basics', {
            p_trip: trip.id, p_name: name.value.trim(), p_starts: start.value || null, p_ends: end.value || null,
          })),
          run(supabase.from('trip_details').update({
            destination: where.value.trim() || null, notes: notes.value.trim() || null,
            ...(hasLanguages ? { languages: picked } : {}),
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
      hasLanguages ? el('div', { class: 'field' }, 'Languages spoken there (for the Live translator)') : null,
      hasLanguages ? langBox : null,
      save));
  }

  draw();
}

// Everything in flawless is an activity with a type (supabase/migrations/0009).
// What all activities share (name, dates, who is on it) is handled once, in
// the home screen and the admin dashboard. What only one type has (its own
// fields, its own screen) is described here, one entry per type.
//
// A new kind of activity is one more entry here, one more value in the
// database's activities.type check, and one more details table.
import { el, run, activityDates } from './ui.js';
import { openPath } from './learn.js';
import { openTestSettings } from './testplan.js';
import { resumeSharing } from './trip-people.js';
import { openTrip, tripWhen } from './trip.js';
import { openTournament } from './tournament.js';
import { openParentView } from './school.js';

export const TYPES = {
  trip: {
    icon: '\uD83E\uDDF3',
    label: 'Trip',
    // Fields of the "new activity" form beyond name and dates.
    fields: [
      { key: 'destination', label: 'Where to', placeholder: 'e.g. Tokyo and Kyoto', maxlength: 120 },
    ],
    namePlaceholder: 'e.g. Japan, spring break',
    // A person's role on it (supabase/migrations/0020, 0029): the first is the default.
    // A traveller sees the trip; a planner also changes it and asks about it.
    roles: [{ id: 'traveller', label: 'Traveller' }, { id: 'planner', label: 'Planner' }],
    describe(a) {
      const when = tripWhen(a);
      return [a.destination ? `\uD83D\uDCCD ${a.destination}` : null, activityDates(a), when?.text]
        .filter(Boolean).join(' \u00b7 ');
    },
    openLabel: 'Open the trip',
    canOpen: () => true,
    open: (view, supabase, a, ctx) => openTrip(view, supabase, a, ctx),
    adminExtras: () => [],
  },

  learning_path: {
    icon: '\uD83D\uDCDA',
    label: 'Learning path',
    fields: [
      { key: 'subject', label: 'Subject', placeholder: 'e.g. Math, English, Piano', maxlength: 80, required: true },
    ],
    namePlaceholder: 'e.g. Math: 9th grade',
    // A student practises (learn.js, and the "today" home); a parent sees how the students on it
    // are doing (the school dashboard, school.js), not their own practice.
    roles: [{ id: 'student', label: 'Student' }, { id: 'parent', label: 'Parent' }],
    describe(a) {
      if (a.my_role === 'parent') return '\uD83D\uDC6A Parent: see how the students on it are doing';
      return a.bank ? 'Lessons, skills and practice tests' : `Subject: ${a.subject}`;
    },
    openLabel: 'Open this path and practise',
    // A path with an exercise bank opens for practice (learn.js). A plain one has nothing to open yet.
    // A parent's opens their students' progress.
    canOpen: (a) => !!a.bank || a.my_role === 'parent',
    open: (view, supabase, a, ctx) => (a.my_role === 'parent' && !ctx.isAdmin
      ? openParentView(view, supabase, a, ctx.onBack)
      : openPath(view, supabase, a.id, ctx.onBack, ctx.start)),
    adminExtras: (a, supabase, done) => (a.bank
      ? [{ label: '\uD83D\uDCC5 Test date and plan', onClick: () => openTestSettings(supabase, a.id, done) }]
      : []),
  },

  tournament: {
    icon: '\uD83C\uDFF8',
    label: 'Tournament',
    fields: [
      { key: 'player', label: 'Player to follow', placeholder: 'his name as the draw writes it', maxlength: 80, required: true },
      { key: 'draw_name', label: 'Draw or group (optional)', placeholder: 'e.g. Group6', maxlength: 80 },
      { key: 'source_url', label: 'Draws page link (optional)', placeholder: 'https://\u2026', maxlength: 500 },
    ],
    namePlaceholder: 'e.g. Yoav Badminton 19/12',
    roles: [{ id: 'follower', label: 'Follower' }],
    describe(a) {
      return [a.player ? `\u2B50 ${a.player}` : null, a.draw_name, activityDates(a)].filter(Boolean).join(' \u00b7 ');
    },
    openLabel: 'Open the draw',
    canOpen: () => true,
    open: (view, supabase, a, ctx) => openTournament(view, supabase, a, ctx),
    adminExtras: () => [],
  },
};

export const typeOf = (a) => TYPES[a.type] || {
  icon: '\u2B50', label: a.type, fields: [], describe: activityDates,
  canOpen: () => false, adminExtras: () => [], roles: [{ id: 'member', label: 'Member' }],
};

// A type's roles, the default first; and one role's label ("Parent").
export const rolesOf = (a) => typeOf(a).roles || [{ id: 'member', label: 'Member' }];
export const roleLabel = (a, role) => rolesOf(a).find((r) => r.id === role)?.label || role;
// Does this person (by their role on it) practise on this learning path?
export const isStudentOn = (a) => a.type === 'learning_path' && a.my_role !== 'parent';

// "🧳 Japan" for pickers and chips.
export const activityLabel = (a) => `${typeOf(a).icon} ${a.name}`;

// The activities this person may see (row level security decides which),
// each with its type's details folded in: { id, type, name, starts_on,
// ends_on, destination, notes, subject, bank, ..., my_role }. my_role is the signed-in
// person's role on it (0020), or undefined when they aren't on it (an admin looking).
export async function loadActivities(supabase) {
  const [acts, trips, paths, tourns, mine] = await Promise.all([
    run(supabase.from('activities').select('id, type, name, starts_on, ends_on, created_at')),
    run(supabase.from('trip_details').select('activity_id, destination, notes')),
    run(supabase.from('learning_path_details').select('activity_id, subject, bank')),
    run(supabase.from('tournament_details').select('activity_id, player, draw_name, event')),
    myRoles(supabase),
  ]);
  if (!acts) return null;
  const details = new Map();
  for (const d of [...(trips || []), ...(paths || []), ...(tourns || [])]) details.set(d.activity_id, d);
  const list = acts
    .map((a) => {
      const { activity_id: _ignored, ...rest } = details.get(a.id) || {};
      return { ...rest, ...a, my_role: mine.get(a.id) };
    })
    .sort(byWhen);
  // A trip this phone shares its location with (trip-people.js) carries on sharing
  // while the app is open, from the moment it opens.
  for (const a of list) if (a.type === 'trip' && a.my_role) resumeSharing(supabase, a);
  return list;
}

// The signed-in person's role on each activity they're on. Before 0020 ran there are no
// roles: everyone is then on as a student, as before.
async function myRoles(supabase) {
  const { data: session } = await supabase.auth.getSession();
  const me = session?.session?.user?.id;
  const { data } = await supabase.from('activity_members').select('activity_id, user_id, role');
  return new Map((data || []).filter((r) => r.user_id === me).map((r) => [r.activity_id, r.role || undefined]));
}

// Dated activities first, soonest first; then the rest by name.
function byWhen(a, b) {
  if (a.starts_on && b.starts_on && a.starts_on !== b.starts_on) return a.starts_on < b.starts_on ? -1 : 1;
  if (a.starts_on && !b.starts_on) return -1;
  if (!a.starts_on && b.starts_on) return 1;
  return a.name.localeCompare(b.name);
}

// A row for an activity in a list: icon, name, and the type's own summary.
export function activityBody(a, ...extra) {
  const t = typeOf(a);
  return [
    el('span', { class: `aicon t-${a.type}`, 'aria-hidden': 'true' }, t.icon),
    el('div', { class: 'body' },
      el('div', { class: 'title' }, a.name),
      el('div', { class: 'sub' }, t.describe(a)),
      ...extra),
  ];
}

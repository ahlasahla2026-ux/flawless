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
import { openTrip, tripWhen } from './trip.js';
import { openTournament } from './tournament.js';

export const TYPES = {
  trip: {
    icon: '\uD83E\uDDF3',
    label: 'Trip',
    // Fields of the "new activity" form beyond name and dates.
    fields: [
      { key: 'destination', label: 'Where to', placeholder: 'e.g. Tokyo and Kyoto', maxlength: 120 },
    ],
    namePlaceholder: 'e.g. Japan, spring break',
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
    describe(a) {
      return a.bank ? 'Lessons, skills and practice tests' : `Subject: ${a.subject}`;
    },
    openLabel: 'Open this path and practise',
    // A path with an exercise bank opens for practice (learn.js). A plain one has nothing to open yet.
    canOpen: (a) => !!a.bank,
    open: (view, supabase, a, ctx) => openPath(view, supabase, a.id, ctx.onBack, ctx.start),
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
  canOpen: () => false, adminExtras: () => [],
};

// "🧳 Japan" for pickers and chips.
export const activityLabel = (a) => `${typeOf(a).icon} ${a.name}`;

// The activities this person may see (row level security decides which),
// each with its type's details folded in: { id, type, name, starts_on,
// ends_on, destination, notes, subject, bank, ... }.
export async function loadActivities(supabase) {
  const [acts, trips, paths, tourns] = await Promise.all([
    run(supabase.from('activities').select('id, type, name, starts_on, ends_on, created_at')),
    run(supabase.from('trip_details').select('activity_id, destination, notes')),
    run(supabase.from('learning_path_details').select('activity_id, subject, bank')),
    run(supabase.from('tournament_details').select('activity_id, player, draw_name, event')),
  ]);
  if (!acts) return null;
  const details = new Map();
  for (const d of [...(trips || []), ...(paths || []), ...(tourns || [])]) details.set(d.activity_id, d);
  return acts
    .map((a) => {
      const { activity_id: _ignored, ...rest } = details.get(a.id) || {};
      return { ...rest, ...a };
    })
    .sort(byWhen);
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

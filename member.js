// What a signed-in person who is not an admin sees:
// - not a member yet: a screen to ask to join flawless
// - request waiting: a "waiting for approval" screen
// - approved: their own activities (trips, learning paths, ...)
import { el, run, toast, tapRow } from './ui.js';
import { loadActivities, activityBody, typeOf } from './activities.js';
import { drawToday, hasDayItems } from './today.js';
import { loadMyStudents, drawParentTab } from './school.js';
import { myRemindersCard } from './reminders.js';
import { parentSnapshotCard } from './snapshot-card.js';
import { openStudentSnapshot, studentSnapshotButton } from './student-snapshot.js';

export function renderJoin(view, supabase, me, refresh) {
  const declined = me.status === 'declined';
  const message = el('textarea', {
    id: 'join-message', maxlength: '500',
    placeholder: 'Optional: a short note, like who you are in the family',
  });
  const send = el('button', { type: 'submit' }, declined ? 'Ask again' : 'Join flawless');

  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      send.disabled = true;
      const ok = await run(supabase.rpc('request_to_join', { p_message: message.value }));
      send.disabled = false;
      if (ok) { toast('Request sent'); refresh(); }
    },
  },
    el('label', { class: 'field', for: 'join-message' }, 'Message (optional)'),
    message,
    send);

  view.replaceChildren(
    el('section', { class: 'panel narrow' },
      el('h2', {}, declined
        ? 'Join flawless'
        : me.firstName ? `Welcome to flawless, ${me.firstName}!` : 'Welcome to flawless!'),
      el('p', { class: 'muted' }, declined
        ? 'Your last request wasn\u2019t approved. You can ask again.'
        : 'This is our private family app for our activities, like trips and learning paths. An admin approves new people.'),
      form));
}

export function renderPending(view, supabase, me, refresh) {
  view.replaceChildren(
    el('section', { class: 'panel narrow center' },
      el('div', { style: 'font-size:2.2rem' }, '\u23F3'),
      el('h2', {}, 'Request sent'),
      el('p', { class: 'muted' }, 'Your request to join flawless is waiting for approval. Check back soon.'),
      el('button', { type: 'button', class: 'secondary', onclick: refresh }, 'Check again')));
}

// tab: 'home' or, for someone who is a parent on a learning path (0020), 'parent': the progress
// cards of the students they follow, grouped by student (school.js).
export async function renderMemberHome(view, supabase, isCurrent = () => true, tab = 'home') {
  view.replaceChildren(el('p', { class: 'muted center' }, 'Loading…'));

  // Row level security returns only the activities this person is on.
  const activities = await loadActivities(supabase);
  // A parent on a learning path (0020) also sees how its students are doing.
  const kids = activities?.some((a) => a.my_role === 'parent') ? await loadMyStudents(supabase) : [];
  if (!isCurrent()) return;
  const back = () => renderMemberHome(view, supabase, isCurrent, 'home');
  const isStudent = !!activities?.some((a) => a.type === 'learning_path' && a.my_role === 'student');
  // From "today" (today.js): open the activity, straight at a step when there is one.
  const openAt = (a, start) => typeOf(a).open(view, supabase, a, { onBack: back, isAdmin: false, start });

  const row = (a) => {
    const t = typeOf(a);
    if (!t.canOpen(a)) return el('li', { class: 'item activity' }, ...activityBody(a));
    return tapRow(() => t.open(view, supabase, a, { onBack: back, isAdmin: false }),
      { class: 'activity' }, ...activityBody(a));
  };

  const home = () => [
    activities && hasDayItems(activities) ? drawToday(supabase, activities, openAt) : '',
    myRemindersCard(supabase), // the reminders an admin set for this person, and this phone's switch
    // A student on a learning path: the snapshot screen (0038), their encouraging morning message
    // (0037) and this phone's switch.
    isStudent ? studentSnapshotButton(() => openStudentSnapshot(view, supabase, back)) : '',
    isStudent ? parentSnapshotCard(supabase, 'student') : '',
    el('section', { class: 'panel' },
      el('h2', {}, 'Your activities'),
      activities && activities.length
        ? el('ul', { class: 'list' }, activities.map(row))
        : el('p', { class: 'empty' }, activities ? 'Nothing here yet. An admin adds you to activities.' : 'Your activities couldn’t be loaded.')),
  ];

  if (!kids.length) {
    view.replaceChildren(...home());
    return;
  }
  const draw = (id) => {
    const tabs = el('nav', { class: 'tabs', role: 'tablist' },
      [['home', 'Home'], ['parent', 'Parent']].map(([t, label]) => el('button', {
        type: 'button', role: 'tab', 'aria-selected': String(t === id),
        onclick: () => { draw(t); window.scrollTo({ top: 0 }); },
      }, label)));
    view.replaceChildren(tabs, ...(id === 'parent'
      ? [parentSnapshotCard(supabase), // the morning snapshot (0035) and this phone's switch
        drawParentTab(supabase, kids, activities.filter((a) => a.type === 'learning_path' && a.my_role === 'parent'),
        () => renderMemberHome(view, supabase, isCurrent, 'parent'))]
      : home()));
  };
  draw(tab === 'parent' ? 'parent' : 'home');
}

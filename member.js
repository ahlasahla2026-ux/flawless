// What a signed-in person who is not an admin sees:
// - not a member yet: a screen to ask to join flawless
// - request waiting: a "waiting for approval" screen
// - approved: their own trips and learning paths
import { el, run, toast, tripDates, pathLabel } from './ui.js';
import { openPath } from './learn.js';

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
        : 'This is our private family app for trips and learning paths. An admin approves new people.'),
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

export async function renderMemberHome(view, supabase, isCurrent = () => true) {
  view.replaceChildren(el('p', { class: 'muted center' }, 'Loading…'));

  // Row level security returns only the trips and paths this person is assigned to.
  const [trips, paths] = await Promise.all([
    run(supabase.from('trips').select('id, name, starts_on, ends_on').order('starts_on', { ascending: true, nullsFirst: false })),
    run(supabase.from('learning_paths').select('id, subject, title, bank').order('subject')),
  ]);
  if (!isCurrent()) return;

  const list = (items, toRow, emptyText) =>
    items && items.length
      ? el('ul', { class: 'list' }, items.map(toRow))
      : el('p', { class: 'empty' }, emptyText);

  view.replaceChildren(
    el('section', { class: 'panel' },
      el('h2', {}, '\uD83E\uDDF3 Your trips'),
      list(trips, (t) => el('li', { class: 'item' },
        el('div', { class: 'body' }, el('div', { class: 'title' }, t.name), el('div', { class: 'sub' }, tripDates(t)))),
        'No trips yet.')),
    el('section', { class: 'panel' },
      el('h2', {}, '\uD83D\uDCDA Your learning paths'),
      list(paths, (p) => {
        // A path with an exercise bank opens for practice (learn.js).
        if (!p.bank) {
          return el('li', { class: 'item' },
            el('div', { class: 'body' }, el('div', { class: 'title' }, pathLabel(p))));
        }
        const open = () => openPath(view, supabase, p.id, () => renderMemberHome(view, supabase));
        return el('li', {
          class: 'item tap', tabindex: '0', role: 'button', onclick: open,
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } },
        }, el('div', { class: 'body' },
          el('div', { class: 'title' }, pathLabel(p)),
          el('div', { class: 'sub' }, 'Tap to practise')));
      },
        'No learning paths yet.')));
}

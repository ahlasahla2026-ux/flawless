// "היום שלי": the learner's home. Everything left for today, and what was missed, from every
// activity that has something to do today:
// - each learning path with a test: today's step (rounds, a practice test or a simulation, the
//   written question), the days of the plan that weren't finished, a written answer below 100
//   that can still be improved, and the mistakes waiting on the review list;
// - a learning path without a test: only its review list, if it has one;
// - only the paths this person is a student on: a parent's paths are in the School view instead (0020);
// - a trip or a tournament: only when it's on today.
// Nothing here is subject-specific: it reads the same learn_test_card and learn_map the path's
// own screens read (supabase/migrations/0006, 0011), so a new learning path shows up by itself.
// One tap opens the path straight at that step (learn.js, openPath's start).
import { el } from './ui.js';
import { typeOf, isStudentOn } from './activities.js';

const shortDate = (iso) => { const [, m, d] = iso.split('-'); return `${Number(d)}.${Number(m)}`; };
const testWhen = (n) => (n === 0 ? 'המבחן היום' : n === 1 ? 'המבחן מחר' : `המבחן בעוד ${n} ימים`);

// Today's date where the family lives, as YYYY-MM-DD (the database counts days the same way).
export function localToday() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

const onToday = (a, today) => !!a.starts_on && a.starts_on <= today && today <= (a.ends_on || a.starts_on);

// What's left on one plan row: { rounds, test, written } (true where something is missing).
function missing(row) {
  return {
    rounds: row.kind === 'daily' && !row.rounds_ok,
    test: row.kind !== 'daily' && !row.test_done,
    written: !!row.written_needed && row.written?.state !== 'checked',
  };
}
const canImprove = (row) => row.written_needed && row.written?.state === 'checked' && (row.written.grade ?? 0) < 100;

// The first skill without a crown in a plan day's lessons, to make up a missed day of rounds.
function catchUpSkill(test, row) {
  const names = new Set((test.lessons || []).filter((l) => (row.lessons || []).includes(l.id)).map((l) => l.name));
  const skills = (test.skills || []).filter((s) => !names.size || names.has(s.lesson));
  return (skills.find((s) => !s.mastered) || skills[0])?.id || null;
}

// One learning path: what's left today, what's behind, and how urgent it is.
export function pathToday(a, test, map) {
  const todo = [];   // { text, start, main }
  const gaps = [];   // { text, button?: { text, start } }
  const today = test?.today || localToday();
  const plan = test?.plan || [];
  const step = plan.find((r) => r.day === today) || null;

  if (test?.open) {
    todo.push({ text: test.open.kind === 'simulation' ? '\u23F1 להמשיך את הסימולציה' : '\uD83D\uDCDD להמשיך את מבחן התרגול',
      start: { go: 'attempt', id: test.open.id }, main: true });
  }
  if (step && !step.done) {
    const m = missing(step);
    if (m.rounds) {
      const left = Math.max(1, Math.ceil((step.need - step.answers) / 10));
      todo.push({ text: `\uD83C\uDFAF ${left === 1 ? 'סבב אחד' : `${left} סבבים`}`,
        start: test.daily_lesson?.skill ? { go: 'skill', skill: test.daily_lesson.skill } : { go: 'plan' }, main: true });
    }
    if (m.test && !test.open) {
      const kind = step.next_kind || step.kind;   // a day with two tests (0058): the one not done yet
      todo.push({ text: kind === 'simulation' ? '\u23F1 מבחן סימולציה' : '\uD83D\uDCDD מבחן תרגול',
        start: { go: kind, test }, main: true });
    }
    if (m.written) todo.push({ text: '\u270D\uFE0F שאלה כתובה', start: { go: 'written', day: step.day }, main: !todo.length });
  }

  // Behind: plan days before today that weren't finished.
  const past = plan.filter((r) => r.day < today && !r.done);
  for (const r of past) {
    const m = missing(r);
    const parts = [m.rounds && 'סבבים', m.test && ((r.next_kind || r.kind) === 'simulation' ? 'סימולציה' : 'מבחן תרגול'), m.written && 'שאלה כתובה']
      .filter(Boolean).join(' + ');
    const start = m.written && !m.rounds && !m.test
      ? { go: 'written', day: r.day }
      : m.rounds ? (catchUpSkill(test, r) ? { go: 'skill', skill: catchUpSkill(test, r) } : { go: 'plan' })
        : m.test ? { go: r.next_kind || r.kind, test } : { go: 'plan' };
    gaps.push({ text: `\u23EA ${shortDate(r.day)}: ${parts || 'לא הושלם'}${r.focus ? ` (${r.focus})` : ''}`,
      button: { text: 'להשלים', start } });
  }
  // A written answer below full marks can still be improved: the newest one, today's first.
  const improvable = plan.filter((r) => r.day <= today && canImprove(r)).sort((x, y) => (x.day < y.day ? 1 : -1));
  if (improvable.length) {
    const r = improvable[0];
    gaps.push({ text: `\u270D\uFE0F תשובה כתובה (${shortDate(r.day)}) קיבלה ${r.written.grade ?? 0}`
      + (improvable.length > 1 ? ` \u00B7 ועוד ${improvable.length - 1} מתחת ל־100` : ''),
    button: { text: '\u270D\uFE0F לשפר את התשובה', start: { go: 'written', day: r.day } } });
  }
  const reviews = map?.review_count || 0;
  if (reviews) {
    gaps.push({ text: `\uD83D\uDD01 ${reviews === 1 ? 'טעות אחת מחכה' : `${reviews} טעויות מחכות`} לחזרה`,
      button: { text: 'חזרה על טעויות', start: { go: 'review' } } });
  }

  return {
    a, test, step, todo, gaps,
    show: !!test || gaps.length > 0,
    // Most urgent first: the nearest test, then the furthest behind.
    daysLeft: test ? test.days_left : Infinity,
    behind: past.length,
    open: todo.length + gaps.length,
  };
}

function pathCard(p, onOpen) {
  const { a, test, step } = p;
  const go = (start) => onOpen(a, start);
  const btn = (text, start, main) => el('button', { type: 'button', class: main ? 'small' : 'secondary small', onclick: () => go(start) }, text);

  let todayLine = null;
  if (step && step.done && !p.todo.length) todayLine = el('p', { class: 'ok' }, '\u2713 סיימת את מה שתוכנן להיום');
  else if (step) {
    todayLine = el('p', { class: 'small' },
      el('b', {}, 'היום: '), step.focus || step.title,
      step.kind === 'daily' ? el('span', { class: 'muted' }, ` \u00B7 ${Math.min(step.answers, step.need)}/${step.need} תשובות`) : null);
  } else if (test && test.days_left > 0) todayLine = el('p', { class: 'muted small' }, 'היום אין צעד בתוכנית.');

  return el('article', { class: 'dcard' + (p.open ? '' : ' clear') },
    el('div', { class: 'dhead' },
      el('button', { type: 'button', class: 'dname linkish', onclick: () => go(null) }, `${typeOf(a).icon} ${a.name}`),
      test ? el('span', { class: 'dwhen' + (test.days_left <= 2 ? ' soon' : '') },
        `${testWhen(test.days_left)} (${shortDate(test.date)})`) : null),
    test ? el('div', { class: 'muted small' }, `מוכנות ${test.readiness.number} \u00B7 ${test.readiness.label}`) : null,
    todayLine,
    p.todo.length ? el('div', { class: 'dbtns' }, p.todo.map((t) => btn(t.text, t.start, t.main))) : null,
    p.gaps.length
      ? el('ul', { class: 'dgaps' }, p.gaps.map((g) => el('li', {},
        el('span', {}, g.text),
        g.button ? btn(g.button.text, g.button.start, false) : null)))
      : null);
}

function eventCard(a, onOpen) {
  const t = typeOf(a);
  return el('article', { class: 'dcard' },
    el('div', { class: 'dhead' },
      el('span', { class: 'dname' }, `${t.icon} ${a.name}`),
      el('span', { class: 'dwhen soon' }, 'היום')),
    el('div', { class: 'muted small', dir: 'auto' }, t.describe(a)),
    el('div', { class: 'dbtns' },
      el('button', { type: 'button', class: 'small', onclick: () => onOpen(a, null) }, a.type === 'tournament' ? 'לפתוח את המשחקים' : 'לפתוח')));
}

// Does this person's list have anything the "today" screen could show?
export const hasDayItems = (activities, today = localToday()) => activities.some((a) =>
  (isStudentOn(a) && a.bank) || ((a.type === 'trip' || a.type === 'tournament') && onToday(a, today)));

// The "היום שלי" panel for these activities (already only this person's). onOpen(activity, start)
// opens the activity, at start when given. Returns the panel at once and fills it in as the paths load.
export function drawToday(supabase, activities, onOpen) {
  const today = localToday();
  const body = el('div', {}, el('p', { class: 'muted center' }, 'טוען…'));
  const panel = el('section', { class: 'panel myday', dir: 'rtl', lang: 'he' },
    el('h2', {}, 'היום שלי'), body);

  const paths = activities.filter((a) => isStudentOn(a) && a.bank);
  const events = activities.filter((a) => (a.type === 'trip' || a.type === 'tournament') && onToday(a, today));

  Promise.all(paths.map(async (a) => {
    const [card, map] = await Promise.all([
      supabase.rpc('learn_test_card', { p_path: a.id }),
      supabase.rpc('learn_map', { p_path: a.id }),
    ]);
    if (card.error && map.error) return { a, failed: true };
    return pathToday(a, card.data || null, map.data || null);
  })).then((results) => {
    const failed = results.filter((r) => r.failed);
    const shown = results.filter((r) => !r.failed && r.show)
      .sort((x, y) => (y.open > 0) - (x.open > 0) || x.daysLeft - y.daysLeft || y.behind - x.behind);
    const open = shown.reduce((n, p) => n + p.open, 0) + events.length;
    body.replaceChildren(
      el('p', { class: 'muted small dsum' }, open
        ? `${new Intl.DateTimeFormat('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric', timeZone: 'Asia/Jerusalem' }).format(new Date())}`
        : '\uD83C\uDF89 אין עוד משימות להיום. כל הכבוד!'),
      ...shown.map((p) => pathCard(p, onOpen)),
      ...events.map((a) => eventCard(a, onOpen)),
      failed.length ? el('p', { class: 'muted small' }, `לא הצלחנו לטעון: ${failed.map((r) => r.a.name).join(', ')}`) : '');
  });
  return panel;
}

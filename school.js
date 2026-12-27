// The parents' view of school (supabase/migrations/0011): for each child, one
// dashboard over all the learning-path activities they are on as a student (Math now,
// Geography or anything else later). Admins see every child. Someone on a learning path
// as a parent (0020) sees the students on that path, over the paths they are a parent on;
// the database refuses everyone else.
//
// Per subject: time spent this week, exercises solved and how many were right,
// readiness and days to the next test, the plan days that were missed, and the
// weakest lessons. The child's own screens stay as they are.
import { el, run, avatar, displayName, fmtTime } from './ui.js';

const READINESS = { 'מתחילים': 'Getting started', 'בדרך': 'On the way', 'כמעט שם': 'Almost there', 'מוכנים': 'Ready' };

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const letterFmt = new Intl.DateTimeFormat(undefined, { weekday: 'narrow' });
const isoDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
const fmtDay = (iso) => dayFmt.format(isoDay(iso));

export const firstName = (m) =>
  (m.full_name || '').trim().split(/\s+/)[0] || (m.email || '').split('@')[0] || 'them';

// "26 min", "1 h 20 min", "under a minute", "none".
export function fmtMinutes(seconds) {
  if (!seconds) return 'none';
  const min = Math.round(seconds / 60);
  if (min < 1) return 'under a minute';
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
}

const pct = (right, all) => (all ? `${Math.round((100 * right) / all)}% right` : '');

// The approved people (not you) who are on at least one learning path.
export function schoolChildren(data, me) {
  const paths = new Set(data.activities.filter((a) => a.type === 'learning_path').map((a) => a.id));
  return data.approved
    .filter((m) => m.email !== me?.email)
    .map((m) => ({
      member: m,
      subjects: data.activities.filter((a) => paths.has(a.id)
        && data.onActivity.some((r) => r.activity_id === a.id && r.user_id === m.user_id
          && (r.role || 'student') === 'student')),
    }))
    .filter((c) => c.subjects.length);
}

// The admin dashboard's School tab: one row per child.
export function drawSchoolTab(data, me, openChild) {
  const kids = schoolChildren(data, me);
  return el('section', { class: 'panel' },
    el('h2', {}, 'School'),
    el('p', { class: 'muted', style: 'margin-top:-6px' }, 'How each child is doing in their learning paths.'),
    kids.length
      ? el('ul', { class: 'list' }, kids.map(({ member, subjects }) => el('li', {
        class: 'item tap', tabindex: '0', role: 'button',
        onclick: () => openChild(member),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChild(member); } },
      },
      avatar(member),
      el('div', { class: 'body' },
        el('div', { class: 'title' }, `How ${firstName(member)} is doing in school`),
        el('div', { class: 'chips' }, subjects.map((a) => el('span', { class: 'chip' }, `\uD83D\uDCDA ${a.name}`)))))))
      : el('p', { class: 'empty' },
        'Nobody is on a learning path yet. Add a child to one in People, and their dashboard shows up here.'));
}

// ---- One child's dashboard -----------------------------------------------------

function stat(label, value, sub) {
  return el('div', { class: 'stat' },
    el('div', { class: 'stat-label' }, label),
    el('div', { class: 'stat-value' }, value),
    sub ? el('div', { class: 'stat-sub' }, sub) : null);
}

// The last 7 days: a bar for minutes, the number of practice answers under it.
function weekBars(days, missed) {
  const most = Math.max(60, ...days.map((d) => d.seconds));
  return el('div', { class: 'week', role: 'img',
    'aria-label': days.map((d) => `${fmtDay(d.day)}: ${fmtMinutes(d.seconds)}, ${d.answers} answers`).join('; ') },
  days.map((d) => el('div', { class: `wday${missed.has(d.day) ? ' missed' : ''}`, title: fmtDay(d.day) },
    el('div', { class: 'wmin' }, d.seconds ? String(Math.max(1, Math.round(d.seconds / 60))) : ''),
    el('div', { class: 'wtrack' }, el('div', { class: 'wbar', style: `height:${Math.round((100 * d.seconds) / most)}%` })),
    el('div', { class: 'wlabel' }, letterFmt.format(isoDay(d.day))),
    el('div', { class: 'wans' }, d.answers ? String(d.answers) : '\u00b7'))));
}

// Why a plan day counts as missed, in a few words.
function missedWhy(p) {
  if (p.kind === 'practice' || p.kind === 'simulation') {
    const k = p.next_kind || p.kind;   // a day with two tests (0058): the one not handed in
    const test = k === 'practice' ? 'practice test' : 'simulation test';
    if (!p.test_done && p.test_done !== undefined && p.written_needed && p.written?.state !== 'checked') return `${test} not handed in, no written question`;
    if (p.test_done && p.written_needed) return 'written question not checked yet';
    return `${test} not handed in`;
  }
  const rounds = p.rounds_ok
    ? `practice done (${p.answers} answers)`
    : p.answers ? `${p.answers} of ${p.need} practice answers` : 'no practice';
  if (!p.written_needed) return rounds;
  const written = !p.written ? 'no written question'
    : p.written.state === 'checked' ? 'written question checked' : 'written question not checked yet';
  return `${rounds}, ${written}`;
}

function todayLine(p) {
  if (!p) return null;
  if (p.done) return 'Today\u2019s plan is done.';
  if (p.kind === 'practice' || p.kind === 'simulation') {
    const names = (p.tests && p.tests.length > 1 ? p.tests.map((x) => x.kind) : [p.kind])
      .map((k) => `a ${k === 'practice' ? 'practice' : 'simulation'} test`).join(' and ');
    return `Today: ${names}${p.written_needed ? ' and a written question' : ''}.`;
  }
  return `Today: ${p.answers} of ${p.need} practice answers so far${p.written_needed ? ', plus a written question' : ''}.`
    + (p.focus ? ` Topics: ${p.focus}.` : '');
}

// Practice answers in the last 7 days (the week chart's days), so a Sunday doesn't reset it to 0.
const answers7 = (s) => (s.days || []).reduce((n, d) => n + d.answers, 0);

export function subjectCard(s) {
  const head = el('div', { class: 'subj-head' },
    el('h3', {}, `\uD83D\uDCDA ${s.name}`),
    el('span', { class: 'muted small' }, s.last_active ? `Last active ${fmtTime(s.last_active)}` : 'Not started yet'));

  if (!s.practice) {
    return el('section', { class: 'panel subj' }, head,
      el('p', { class: 'muted' }, 'This path has nothing to practise in flawless yet, so there\u2019s nothing to measure.'));
  }

  const ex = s.exercises;
  const t = s.test;
  const third = t
    ? stat('Readiness', `${t.readiness.number}`, READINESS[t.readiness.label] || t.readiness.label)
    : stat('Crowned skills', `${s.crowns.mastered} of ${s.crowns.total}`, 'no test set');
  const missedRows = t ? t.skipped : [];
  const missed = new Set(missedRows.map((p) => p.day));

  return el('section', { class: 'panel subj' },
    head,
    el('div', { class: 'stats' },
      stat('Time, last 7 days', fmtMinutes((s.days || []).reduce((n, d) => n + d.seconds, 0))),
      stat('Exercises, last 7 days', String(answers7(s)), ex.all ? `${ex.all} in all${ex.all_right != null ? `, ${pct(ex.all_right, ex.all)}` : ''}` : null),
      third),
    t ? el('p', { class: 'testline' },
      el('strong', {}, t.days_left > 0
        ? `Test on ${fmtDay(t.date)}, in ${t.days_left} day${t.days_left === 1 ? '' : 's'}.`
        : t.days_left === 0 ? 'The test is today.' : `The test was on ${fmtDay(t.date)}.`),
      ' ', todayLine(t.today) || '') : null,

    el('h4', {}, 'Last 7 days'),
    weekBars(s.days, missed),
    el('p', { class: 'muted small' }, 'Minutes above each day, practice answers below.'),

    t ? el('div', {},
      el('h4', {}, 'Missed plan days'),
      missedRows.length
        ? el('ul', { class: 'mini' }, missedRows.map((p) => el('li', {},
          el('strong', {}, fmtDay(p.day)), ` \u00b7 ${missedWhy(p)}`)))
        : el('p', { class: 'muted small' }, t.past_days
          ? `None. All ${t.past_days} plan day${t.past_days === 1 ? '' : 's'} so far were done.`
          : 'None yet: the plan started today.')) : null,

    el('h4', {}, 'Weakest lessons'),
    s.weakest.length
      ? el('ul', { class: 'mini' }, s.weakest.map((l) => el('li', {},
        el('bdi', { dir: 'rtl', lang: 'he' }, l.name), ' \u00b7 ',
        `${l.crowned} of ${l.skills} skills crowned`,
        l.answers ? `, ${pct(l.right, l.answers)} of ${l.answers} answers` : ', not practised yet')))
      : el('p', { class: 'muted small' }, t ? 'Every lesson in the test is crowned.' : 'Nothing practised yet.'),
    ex.all ? el('p', { class: 'muted small' }, `In all: ${ex.all} exercises, ${pct(ex.all_right, ex.all)}.`) : null);
}

export async function openSchool(view, supabase, member, onBack, backLabel = 'School') {
  const back = el('button', { type: 'button', class: 'secondary small back', onclick: onBack }, `\u2190 ${backLabel}`);
  const name = firstName(member);
  view.replaceChildren(back, el('p', { class: 'muted center' }, 'Loading\u2026'));
  const data = await run(supabase.rpc('school_dashboard', { p_user: member.user_id }));
  if (!view.contains(back)) return; // left meanwhile
  if (!data) {
    view.replaceChildren(back, el('section', { class: 'panel' },
      el('p', { class: 'empty' }, 'The school dashboard couldn\u2019t be loaded. If it\u2019s new, run 0011_school_dashboard.sql in Supabase (see the README).')));
    return;
  }
  const refresh = el('button', { type: 'button', class: 'secondary small',
    onclick: () => openSchool(view, supabase, member, onBack, backLabel) }, 'Refresh');
  view.replaceChildren(
    el('div', { class: 'school' },
      el('div', { class: 'school-top' }, back, refresh),
      el('section', { class: 'panel school-hero' },
        avatar(member),
        el('div', {},
          el('h2', {}, `How ${name} is doing in school`),
          el('p', { class: 'muted small' }, `${displayName(member)} \u00b7 this week started ${fmtDay(data.week_start)}`))),
      data.subjects.length
        ? data.subjects.map(subjectCard)
        : el('section', { class: 'panel' }, el('p', { class: 'empty' }, `${name} isn\u2019t on a learning path yet.`)),
      el('p', { class: 'muted small center' },
        data.tracking_since
          ? `Time counts only while a learning screen is open and in use, since ${fmtDay(data.tracking_since)}.`
          : 'Time counts only while a learning screen is open and in use. None is recorded yet.')));
  window.scrollTo(0, 0);
}

// ---- A parent's view (0020) ------------------------------------------------------

// The children this person follows as a parent: [{ member, subjects: [activity names] }], from my_students.
export async function loadMyStudents(supabase) {
  const { data, error } = await supabase.rpc('my_students');
  if (error || !Array.isArray(data)) return [];
  const kids = new Map();
  for (const r of data) {
    const k = kids.get(r.user_id) || { member: { user_id: r.user_id, email: r.email, full_name: r.full_name, avatar_url: r.avatar_url }, subjects: [], paths: [] };
    k.subjects.push(r.activity);
    k.paths.push(r.activity_id);
    kids.set(r.user_id, k);
  }
  return [...kids.values()];
}

// The home screen's School panel for a parent: one row per child.
export function drawParentSchool(kids, openChild) {
  return el('section', { class: 'panel' },
    el('h2', {}, 'School'),
    el('p', { class: 'muted', style: 'margin-top:-6px' }, 'How the children you follow are doing in their learning paths.'),
    el('ul', { class: 'list' }, kids.map(({ member, subjects }) => el('li', {
      class: 'item tap', tabindex: '0', role: 'button',
      onclick: () => openChild(member),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openChild(member); } },
    },
    avatar(member),
    el('div', { class: 'body' },
      el('div', { class: 'title' }, `How ${firstName(member)} is doing in school`),
      el('div', { class: 'chips' }, subjects.map((n) => el('span', { class: 'chip' }, `\uD83D\uDCDA ${n}`))))))));
}

// A learning path opened by a parent: its students' dashboards (straight to it when there's one).
export async function openParentView(view, supabase, a, onBack) {
  view.replaceChildren(el('p', { class: 'muted center' }, 'Loading\u2026'));
  const kids = (await loadMyStudents(supabase)).filter((k) => k.paths.includes(a.id));
  if (kids.length === 1) return openSchool(view, supabase, kids[0].member, onBack, 'Back');
  const self = () => openParentView(view, supabase, a, onBack);
  view.replaceChildren(
    el('button', { type: 'button', class: 'secondary small back', onclick: onBack }, '\u2190 Back'),
    kids.length
      ? drawParentSchool(kids, (m) => openSchool(view, supabase, m, self, 'Back'))
      : el('section', { class: 'panel' }, el('h2', {}, `\uD83D\uDCDA ${a.name}`),
        el('p', { class: 'empty' }, 'No student is on this path yet.')));
}

// The home screen's Parent tab (member.js): per student, a short card first: the average time a
// day and the readiness for the nearest test, then one line per path. Tapping a path opens its
// full progress card (subjectCard). Only the paths where this person is the parent appear.

// The days to average over: finished days only (today joins once it's over, since practice often
// comes in the evening), the last 7, none before time started being counted.
function countedDays(subject, since, today) {
  return (subject.days || []).filter((d) => (!since || d.day >= since) && (!today || d.day < today));
}
// Average seconds a day over those days, or null when no counted day has finished yet.
function avgSeconds(subjects, since, today) {
  const days = new Map();
  for (const s of subjects) for (const d of countedDays(s, since, today)) days.set(d.day, (days.get(d.day) || 0) + d.seconds);
  return days.size ? [...days.values()].reduce((a, b) => a + b, 0) / days.size : null;
}
const testWhen = (t) => (t.days_left === 0 ? 'test today' : t.days_left === 1 ? 'test tomorrow' : `test in ${t.days_left} days`);

// Effort, 0 to 100: how much of the plan's daily steps were done on the plan days before today.
// A finished day counts in full; a missed day counts its parts: half for the practice (rounds
// answered out of those asked, or the test handed in), half for the written question (checked).
// A day with no written question counts the practice alone. Today doesn't count until it's over.
function dayCredit(p) {
  const practice = p.kind === 'practice' || p.kind === 'simulation'
    ? (p.test_done ? 1 : 0)
    : Math.min(1, (p.answers || 0) / (p.need || 1));
  if (!p.written_needed) return practice;
  return practice / 2 + (p.written?.state === 'checked' ? 0.5 : 0);
}
function effortOf(subjects) {
  let days = 0;
  let credit = 0;
  for (const s of subjects) {
    const t = s.test;
    if (!t || !t.past_days) continue;
    const missed = t.skipped || [];
    days += t.past_days;
    credit += (t.past_days - missed.length) + missed.reduce((n, p) => n + dayCredit(p), 0);
  }
  return days ? { score: Math.round((100 * credit) / days), days } : null;
}

// How long ago, in plain words: "just now", "25 minutes ago", "10 hours ago", "3 days ago".
export function ago(iso, now = Date.now()) {
  const mins = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (mins < 1) return 'just now';
  if (mins < 60) return mins === 1 ? '1 minute ago' : `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 48) return hours === 1 ? '1 hour ago' : `${hours} hours ago`;
  return `${Math.floor(hours / 24)} days ago`;
}
// When the student last practised on it: their latest answer, handed-in test or time on a
// learning screen (school_dashboard's last_active).
// When the student only opened the path and answered nothing yet, say that, so a screen opened for a
// few seconds doesn't read as practice.
const practised = (s) => (s.exercises?.all || 0) > 0 || (s.test?.handed_in || 0) > 0;
const lastPractice = (s) => {
  if (!s.last_active) return 'Not practised yet';
  return practised(s) ? `Last practice: ${ago(s.last_active)}` : `Opened ${ago(s.last_active)} \u00b7 nothing answered yet`;
};

// Today so far, from what the dashboard already sends: today's plan step (questions answered of
// those asked, or the test handed in; the written question) and today's minutes on a learning screen.
function todaySoFar(s, today) {
  const parts = [];
  const step = s.test?.today;
  if (step && step.kind === 'daily') parts.push(`${step.answers || 0} of ${step.need || 0} questions`);
  else if (step) parts.push(step.test_done ? 'test handed in' : 'test not done');
  if (step?.written_needed) {
    parts.push(step.written?.state === 'checked'
      ? `written question ${step.written.grade ?? ''}`.trim()
      : step.written ? 'written question sent' : 'written question not done');
  }
  const secs = (s.days || []).find((d) => d.day === today)?.seconds || 0;
  parts.push(secs > 0 && secs < 60 ? 'under 1 min' : `${Math.round(secs / 60)} min`);
  return `Today: ${parts.join(' \u00b7 ')}`;
}

// Yesterday, from school_dashboard's "yesterday" (0039): closed (multiple-choice) questions solved and
// how many were right, open (written) questions whose check came back, and the minutes. The children
// mostly study in the evening, so in the morning this is the day a parent wants to see.
const minText = (secs) => (secs > 0 && secs < 60 ? 'under 1 min' : `${Math.round((secs || 0) / 60)} min`);
export function yesterdayParts(y) {
  if (!y) return null;
  const closed = `${y.closed} closed question${y.closed === 1 ? '' : 's'}`
    + (y.closed ? ` (${y.closed_right} right)` : '');
  const open = `${y.open} open question${y.open === 1 ? '' : 's'}`
    + (y.open && y.open_grade !== null && y.open_grade !== undefined ? ` (avg ${y.open_grade})` : '');
  return [closed, open, minText(y.seconds)];
}
function yesterdayLine(s) {
  const parts = yesterdayParts(s.yesterday);
  if (!parts) return null;
  const nothing = !s.yesterday.closed && !s.yesterday.open && !s.yesterday.seconds;
  return el('div', { class: 'pc-yday' + (nothing ? ' none' : '') },
    el('span', { class: 'pc-yday-lbl' }, 'Yesterday'),
    nothing ? ' nothing done' : ` ${parts.join(' \u00b7 ')}`);
}
// The whole of yesterday for one student, over the paths shown: one line under their name.
export function yesterdayTotal(subjects) {
  const ys = subjects.map((s) => s.yesterday).filter(Boolean);
  if (!ys.length) return null;
  const sum = (k) => ys.reduce((n, y) => n + (y[k] || 0), 0);
  return { day: ys[0].day, closed: sum('closed'), closed_right: sum('closed_right'), open: sum('open'), seconds: sum('seconds') };
}

// One card per activity: its name and test date, then three numbers (readiness, effort, minutes a
// day), then when they last practised. Tapping the card opens its full progress card (subjectCard).
// The path chat and "practise me in a conversation" (0050): one line for today and one for the
// last 7 days, or nothing when the chat wasn't used that week.
function countsText(c) {
  const parts = [];
  if (c.answers) {
    parts.push(`${c.answers} practice ${c.answers === 1 ? 'answer' : 'answers'} (${c.right} \u2713 \u00b7 ${c.partly} partly \u00b7 ${c.wrong} \u2717)`);
  }
  if (c.questions) parts.push(`${c.questions} ${c.questions === 1 ? 'question' : 'questions'} asked`);
  if (!parts.length && c.messages) parts.push(`${c.messages} ${c.messages === 1 ? 'message' : 'messages'}`);
  if (c.minutes) parts.push(`${c.minutes} min`);
  return parts.join(' \u00b7 ');
}
export function chatLines(st) {
  if (!st || !st.week || !st.week.messages) return [];
  const lines = [];
  if (st.today?.messages) lines.push(`\uD83D\uDCAC Chat today: ${countsText(st.today)}`);
  const week = countsText(st.week);
  const days = st.week.days > 1 ? ` on ${st.week.days} days` : '';
  lines.push(`\uD83D\uDCAC Last 7 days: ${week}${days}`);
  const extra = [st.last_at ? `last ${fmtTime(st.last_at)}` : null,
    st.topics?.length ? `topics: ${st.topics.join(', ')}` : null].filter(Boolean).join(' \u00b7 ');
  if (extra) lines.push(extra);
  return lines;
}

function activityCard(s, since, today, chat = null) {
  const effort = effortOf([s]);
  const avg = since ? avgSeconds([s], since, today) : null;
  const mins = avg === null ? null : Math.round(avg / 60);
  const num = (val, label) => el('div', { class: 'pc-num' },
    el('div', { class: 'pc-val' }, val), el('div', { class: 'pc-lbl' }, label));
  return el('details', { class: 'panel pc-act' },
    el('summary', {},
      el('div', { class: 'pc-top' },
        el('span', { class: 'pc-name' }, `\uD83D\uDCDA ${s.name}`),
        s.test && s.test.days_left >= 0
          ? el('span', { class: 'pc-when' + (s.test.days_left <= 2 ? ' soon' : '') }, `${testWhen(s.test)} \u00b7 ${fmtDay(s.test.date)}`)
          : null),
      el('div', { class: 'pc-big' },
        num(s.test ? String(s.test.readiness.number) : '\u2013', 'Readiness'),
        num(effort ? String(effort.score) : '\u2013', 'Effort'),
        num(mins === null ? '\u2013' : String(mins), 'Min a day')),
      yesterdayLine(s),
      today ? el('div', { class: 'pc-today small' }, todaySoFar(s, today)) : null,
      el('div', { class: 'pc-last muted small', title: s.last_active ? fmtTime(s.last_active) : '' }, lastPractice(s)),
      ...chatLines(chat).map((line, i) => el('div', { class: `pc-chat small${i ? ' muted' : ''}`, dir: 'auto' }, line))),
    subjectCard(s));
}

// Learning paths you're a parent on that have no student yet: they show here, so they never go
// missing. A student joins when an admin puts them on the path (approving them with it ticked).
function waitingGroup(paths) {
  return el('div', { class: 'pgroup' },
    el('div', { class: 'pc-head' }, el('h2', {}, 'No student yet')),
    el('section', { class: 'panel' },
      el('p', { class: 'muted', style: 'margin-top:0' },
        'Nobody is a student on these paths yet. Once a student is added, their progress shows here.'),
      el('ul', { class: 'list' }, paths.map((a) => el('li', { class: 'item' },
        el('div', { class: 'body' },
          el('div', { class: 'title' }, `\uD83D\uDCDA ${a.name}`),
          a.subject ? el('div', { class: 'sub' }, a.subject) : null))))));
}

// Written (open) answers that ran out of tries (0048): each can be sent for checking 10 times (0049), and then
// it waits for a parent. Each row says which question and how it went, with a button for 10 more tries.
const NO_GRADE = { unreadable: 'photo not readable', needs_review: 'not checked for sure' };
export function stuckText(w) {
  const result = w.grade !== null && w.grade !== undefined ? `last grade ${w.grade}/100` : (NO_GRADE[w.verdict] || 'no grade');
  return `${w.checks} of ${w.checks} tries used \u00b7 ${result}`;
}
const plainQuestion = (q) => String(q || '').replace(/\$/g, '').replace(/\s+/g, ' ').trim();
export function stuckPanel(supabase, member, rows) {
  if (!rows?.length) return null;
  const name = firstName(member);
  return el('section', { class: 'panel p-stuck' },
    el('h3', {}, `\u26A0\uFE0F ${name} is out of tries on ${rows.length === 1 ? 'a written question' : `${rows.length} written questions`}`),
    el('p', { class: 'muted small' },
      `A written answer can be sent for checking 10 times. After that, ${name} can\u2019t send it again until you give more tries.`),
    el('ul', { class: 'list' }, rows.map((w) => {
      const note = el('div', { class: 'small', role: 'status' });
      const give = el('button', { type: 'button', class: 'small', onclick: async () => {
        give.disabled = true;
        give.textContent = 'Giving\u2026';
        const { error } = await supabase.rpc('learn_written_more_tries', { p_id: w.id });
        if (error) { give.disabled = false; give.textContent = 'Give 10 more tries'; note.textContent = error.message; return; }
        give.remove();
        note.textContent = `Done: ${name} can send this answer 10 more times.`;
      } }, 'Give 10 more tries');
      return el('li', { class: 'item' },
        el('div', { class: 'body' },
          el('div', { class: 'title' }, [w.path, w.lesson].filter(Boolean).join(' \u00b7 ')),
          el('div', { class: 'sub' }, el('bdi', { dir: 'rtl', lang: 'he' }, plainQuestion(w.question))),
          el('div', { class: 'sub muted' }, `${w.day ? `${fmtDay(w.day)} \u00b7 ` : ''}${stuckText(w)}`),
          note),
        give);
    })));
}

// Questions the student marked as not on the test (0057), the last 14 days. A marked question is out of
// practice and tests until the test day; a parent can put it back with one tap.
const FLAG_PLACE = { practice: 'in practice', review: 'in the review list', test: 'in a test' };
export function flagsPanel(supabase, member, rows) {
  const open = (rows || []).filter((f) => !f.put_back_at);
  if (!open.length) return null;
  const name = firstName(member);
  return el('section', { class: 'panel p-flags' },
    el('h3', {}, `\uD83D\uDEA9 ${name} marked ${open.length === 1 ? 'a question' : `${open.length} questions`} as not on the test`),
    el('p', { class: 'muted small' },
      `A marked question is left out of ${name}\u2019s practice and tests until the test day. Put it back if it is on the test.`),
    el('ul', { class: 'list' }, open.map((f) => {
      const note = el('div', { class: 'small', role: 'status' });
      const back = el('button', { type: 'button', class: 'small', onclick: async () => {
        back.disabled = true;
        back.textContent = 'Putting back\u2026';
        const { error } = await supabase.rpc('learn_flag_put_back', { p_id: f.id });
        if (error) { back.disabled = false; back.textContent = 'Put it back'; note.textContent = error.message; return; }
        back.remove();
        note.textContent = `Done: ${name} can get this question again.`;
      } }, 'Put it back');
      return el('li', { class: 'item' },
        el('div', { class: 'body' },
          el('div', { class: 'title' }, [f.path, f.skill].filter(Boolean).join(' \u00b7 ')),
          el('div', { class: 'sub' }, el('bdi', { dir: 'rtl', lang: 'he' }, plainQuestion(f.question))),
          el('div', { class: 'sub muted' }, `${fmtTime(f.created_at)} \u00b7 ${FLAG_PLACE[f.place] || ''}`),
          note),
        back);
    })));
}

// Past tests (0052): a path whose test day has come leaves the cards and shows here, with the numbers
// as they stood on the test day and a box for the grade the student really got.
export const testOver = (s) => !!s.test && typeof s.test.days_left === 'number' && s.test.days_left <= 0;
const gradeList = (attempts, kind) => (attempts || []).filter((a) => a.kind === kind && a.grade !== null && a.grade !== undefined)
  .map((a) => String(a.grade));
export function archiveLines(row) {
  const sn = row.snapshot || {};
  const effort = sn.test ? effortOf([{ test: sn.test }]) : null;
  const ready = sn.test?.readiness?.number;
  const lines = [[
    `Readiness ${ready ?? '\u2013'}`,
    `Effort ${effort ? effort.score : '\u2013'}`,
    sn.seconds ? `${fmtMinutes(sn.seconds)} on ${sn.days || 0} ${sn.days === 1 ? 'day' : 'days'}` : 'no time logged',
  ].join(' \u00b7 ')];
  const practice = gradeList(sn.attempts, 'practice');
  const sims = gradeList(sn.attempts, 'simulation');
  const tests = [practice.length ? `Practice tests: ${practice.join(', ')}` : null,
    sims.length ? `Simulations: ${sims.join(', ')}` : null].filter(Boolean);
  lines.push(tests.length ? tests.join(' \u00b7 ') : 'No practice test or simulation handed in');
  const more = [];
  if (sn.written?.checked) more.push(`${sn.written.checked} written ${sn.written.checked === 1 ? 'answer' : 'answers'} checked, avg ${sn.written.avg}`);
  if (sn.answers) more.push(`${sn.answers} practice questions`);
  if (sn.chat?.messages) more.push(`\uD83D\uDCAC ${sn.chat.messages} chat ${sn.chat.messages === 1 ? 'message' : 'messages'}`);
  if (more.length) lines.push(more.join(' \u00b7 '));
  return lines;
}
export function gradeCompare(row) {
  if (row.real_grade === null || row.real_grade === undefined) return '';
  const ready = row.snapshot?.test?.readiness?.number;
  if (ready === null || ready === undefined) return `Real grade ${row.real_grade}`;
  const d = row.real_grade - ready;
  return `Real grade ${row.real_grade} \u00b7 readiness was ${ready} (${d > 0 ? '+' : ''}${d})`;
}
function archiveItem(supabase, row) {
  const result = el('div', { class: 'small pa-result', role: 'status' }, gradeCompare(row));
  const input = el('input', { type: 'number', min: '0', max: '100', step: '1', inputmode: 'numeric',
    placeholder: '0\u2013100', value: row.real_grade ?? '', 'aria-label': `Real grade in ${row.name}` });
  const save = el('button', { type: 'button', class: 'small', onclick: async () => {
    const raw = String(input.value).trim();
    const grade = raw === '' ? null : Number(raw);
    if (grade !== null && !(Number.isInteger(grade) && grade >= 0 && grade <= 100)) {
      result.textContent = 'A grade is a whole number from 0 to 100.';
      return;
    }
    save.disabled = true;
    const { data, error } = await supabase.rpc('test_archive_grade', { p_id: row.id, p_grade: grade, p_note: null });
    save.disabled = false;
    if (error) { result.textContent = error.message; return; }
    row.real_grade = data?.real_grade ?? grade;
    result.textContent = gradeCompare(row) || 'Grade cleared.';
  } }, 'Save');
  return el('li', { class: 'item pa-item' },
    el('div', { class: 'body' },
      el('div', { class: 'title' }, `\uD83D\uDCDA ${row.name}`),
      el('div', { class: 'sub muted' }, `Test ${row.today ? 'today' : ''}${row.today ? ', ' : ''}${fmtDay(row.test_date)}`),
      ...archiveLines(row).map((line) => el('div', { class: 'sub' }, line)),
      row.today ? el('div', { class: 'sub muted' }, 'These numbers keep updating until the end of the test day, then they stay as they were.') : null,
      el('label', { class: 'pa-grade' }, el('span', {}, 'Real grade'), input, save),
      result));
}
export function archivePanel(supabase, rows) {
  if (!rows?.length) return null;
  return el('details', { class: 'panel p-archive' },
    el('summary', {}, `\uD83D\uDDC2\uFE0F Past tests (${rows.length})`),
    el('ul', { class: 'list' }, rows.map((r) => archiveItem(supabase, r))));
}

// One student: their name, then a card for each of their activities, nearest test first. A path whose
// test day has come moves to Past tests.
function studentGroup(member, data, stuck = [], supabase = null, chat = [], archive = [], flags = []) {
  const chatOf = new Map((chat || []).map((c) => [c.path_id, c]));
  const name = firstName(member);
  const all = data?.subjects || [];
  const subjects = all.filter((s) => !testOver(s))
    .sort((a, b) => (a.test?.days_left ?? 1e9) - (b.test?.days_left ?? 1e9));
  const total = yesterdayTotal(subjects);
  return el('div', { class: 'pgroup' },
    el('div', { class: 'pc-head' }, avatar(member), el('div', {},
      el('h2', {}, displayName(member)),
      total ? el('div', { class: 'pc-ysum small' },
        `Yesterday, ${fmtDay(total.day)}: ${total.closed} closed \u00b7 ${total.open} open \u00b7 ${fmtMinutes(total.seconds) === 'none' ? '0 min' : fmtMinutes(total.seconds)}`) : null)),
    supabase ? stuckPanel(supabase, member, stuck) : null,
    supabase ? flagsPanel(supabase, member, flags) : null,
    !data ? el('section', { class: 'panel' }, el('p', { class: 'muted' }, 'This couldn\u2019t be loaded.'))
      : !all.length ? el('section', { class: 'panel' }, el('p', { class: 'muted' }, `${name} isn\u2019t a student on your paths yet.`))
        : !subjects.length ? el('section', { class: 'panel' }, el('p', { class: 'muted' }, `${name} has no test coming up on your paths.`))
          : subjects.map((s) => activityCard(s, data.tracking_since, data.today, chatOf.get(s.id))),
    supabase && data ? archivePanel(supabase, archive) : null);
}

// paths: the learning paths this person is a parent on (from loadActivities). One that no
// student is on yet has no student to show it under, so it gets its own card at the end.
// onRefresh: reloads the tab with fresh data (member.js), for the Refresh button at the top.
export function drawParentTab(supabase, kids, paths = [], onRefresh = null) {
  const body = el('div', { class: 'school' }, el('p', { class: 'muted center' }, 'Loading\u2026'));
  const loadedAt = new Date().toISOString();
  const refreshBar = () => (onRefresh
    ? el('div', { class: 'p-refresh' },
      el('span', { class: 'muted small' }, `Updated ${fmtTime(loadedAt)}`),
      errorsLink,
      el('button', {
        type: 'button', class: 'secondary small',
        onclick: (e) => { e.currentTarget.disabled = true; e.currentTarget.textContent = 'Refreshing\u2026'; onRefresh(); },
      }, '\u21BB Refresh'))
    : '');
  // The people who watch errors (0053) get a way to the Errors screen here too.
  const errorsLink = el('span', {});
  supabase.rpc('i_watch_errors').then(({ data }) => {
    if (data === true) {
      errorsLink.replaceChildren(el('a', { href: '/?go=errors', class: 'small' }, '\u26A0\uFE0F Errors'));
    }
  }, () => {});
  const followed = new Set(kids.flatMap((k) => k.paths));
  const waiting = paths.filter((a) => !followed.has(a.id));
  // The written answers out of tries are extra: if they can't load (before 0048), the cards still show.
  Promise.all(kids.map(async (k) => {
    // The chat stats (0050) and past tests (0052) are extra too.
    const extra = (name) => supabase.rpc(name, { p_user: k.member.user_id }).then((r) => r, () => ({ data: [] }));
    const [res, stuck, chat, archive, flags] = await Promise.all([
      supabase.rpc('school_dashboard', { p_user: k.member.user_id }),
      extra('learn_written_stuck'), extra('path_chat_stats'), extra('parent_test_archive'), extra('learn_flags')]);
    const list = (r) => (Array.isArray(r.data) ? r.data : []);
    return { k, res, stuck: list(stuck), chat: list(chat), archive: list(archive), flags: list(flags) };
  }))
    .then((all) => {
      body.replaceChildren(refreshBar(), ...all.map(({ k, res, stuck, chat, archive, flags }) =>
        studentGroup(k.member, res.data || null, stuck, supabase, chat, archive, flags)),
        waiting.length ? waitingGroup(waiting) : '',
        el('p', { class: 'muted small center' },
          'Tap a card for its details. Closed questions are multiple choice (practice and tests); open questions '
          + 'are written answers that came back checked. Effort is the share of the plan done on the days so far; '
          + 'minutes are a daily average, counted while a learning screen is open and in use. '
          + '\uD83D\uDCAC lines count the path\u2019s chat: questions asked, and answers in \u201cpractise me in a conversation\u201d '
          + 'as the tutor judged them; chat minutes run from the first to the last message of each sitting. '
          + 'Once a test day comes, its path moves to Past tests, with its numbers as they were on the test day '
          + 'and a place for the real grade.'));
    });
  return body;
}

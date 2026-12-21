// The student's own snapshot screen (supabase/migrations/0038): a "📋 תמונת מצב" button on a
// student's home screen opens it, to go over together (say, with a parent in the evening).
// Per learning path: what they did yesterday (minutes, questions, yesterday's plan step), today's
// plan step and what's done of it so far, and the next test. Encouraging, like the morning
// message (send-reminders/snapshot.ts): no readiness numbers, and written so it reads the same
// for a boy or a girl.
import { el, run } from './ui.js';

export function minutesHe(seconds) {
  if (!seconds) return '';
  if (seconds < 60) return 'פחות מדקה';
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} דק׳`;
  return `${Math.floor(min / 60)} ש׳${min % 60 ? ` ${min % 60} דק׳` : ''}`;
}

const ddmm = (iso) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;

export function testText(t) {
  if (!t || typeof t.days_left !== 'number' || t.days_left < 0) return '';
  if (t.days_left === 0) return 'המבחן היום! בהצלחה \uD83C\uDF40';
  if (t.days_left === 1) return `המבחן מחר (${ddmm(t.date)})`;
  return `המבחן בעוד ${t.days_left} ימים (${ddmm(t.date)})`;
}

// "25 דק׳ · 18 שאלות", or "" when nothing was practised.
export function effortText(seconds, answers) {
  const parts = [];
  const m = minutesHe(seconds);
  if (m) parts.push(m);
  if (answers) parts.push(answers === 1 ? 'שאלה אחת' : `${answers} שאלות`);
  return parts.join(' \u00B7 ');
}

// One plan step: what it asked and how much of it is done.
// when: 'yesterday' (it's over) or 'today' (still going).
export function stepLines(step, when) {
  if (!step) return [];
  const title = step.title || (step.kind === 'daily' ? 'תרגול' : 'מבחן תרגול');
  const lines = [];
  if (step.kind === 'daily') {
    if (step.rounds_ok || step.done) lines.push(`${title} \u2713`);
    else {
      const of = `${step.answers || 0} מתוך ${step.need || 0} שאלות`;
      lines.push(when === 'today' ? `${title} (עד עכשיו ${of})` : `${title}: ${of}, אפשר להשלים`);
    }
  } else if (step.test_done) {
    lines.push(`${title} \u2713`);
  } else {
    lines.push(when === 'today' ? title : `${title}: עוד לא הוגש, אפשר להשלים`);
  }
  if (step.written_needed) {
    const w = step.written;
    if (w?.state === 'checked') lines.push(`שאלה כתובה \u2713${w.grade != null ? ` (ציון ${w.grade})` : ''}`);
    else if (w) lines.push('שאלה כתובה: נשלחה, מחכה לבדיקה');
    else lines.push(when === 'today' ? 'שאלה כתובה' : 'שאלה כתובה: אפשר להשלים');
  }
  return lines;
}

// The line at the top: praise for yesterday, or a fresh start.
export function headline(subjects) {
  const secs = subjects.reduce((n, s) => n + (s.yesterday_seconds || 0), 0);
  const answers = subjects.reduce((n, s) => n + (s.yesterday_answers || 0), 0);
  const planned = subjects.filter((s) => s.test?.yesterday);
  const allDone = planned.length > 0 && planned.every((s) => s.test.yesterday.done);
  if (secs < 60 && !answers) return allDone ? 'כל הכבוד, התוכנית של אתמול הושלמה \u2713' : 'יום חדש, התחלה חדשה \u2728';
  return `כל הכבוד על ${effortText(secs, answers)} אתמול${allDone ? ', והתוכנית הושלמה \u2713' : '!'}`;
}

// Paths with a test ahead first, nearest first; then the rest by name.
export function orderSubjects(subjects) {
  const key = (s) => (s.test && s.test.days_left >= 0 ? s.test.days_left : 1e9);
  return subjects.slice().sort((a, b) => key(a) - key(b) || String(a.name).localeCompare(String(b.name)));
}

function block(label, lines) {
  return el('div', { class: 'ss-block' },
    el('div', { class: 'ss-label' }, label),
    lines.length ? el('ul', { class: 'ss-lines' }, lines.map((l) => el('li', {}, l))) : el('p', { class: 'muted small ss-none' }, 'אין משימה בתוכנית'));
}

function subjectCard(s) {
  const t = s.test;
  const yEffort = effortText(s.yesterday_seconds, s.yesterday_answers);
  const tEffort = effortText(s.today_seconds, s.today_answers);
  const when = testText(t);
  return el('section', { class: 'panel ss-subject' },
    el('div', { class: 'ss-head' },
      el('h2', { dir: 'auto' }, `\uD83D\uDCDA ${s.name}`),
      when ? el('span', { class: 'pc-when' + (t.days_left <= 2 ? ' soon' : '') }, when) : null),
    block('אתמול', [yEffort || 'בלי תרגול', ...stepLines(t?.yesterday, 'yesterday')]),
    block('היום', [...stepLines(t?.today, 'today'), ...(tEffort ? [`עד עכשיו: ${tEffort}`] : [])]));
}

export async function openStudentSnapshot(view, supabase, onBack) {
  view.replaceChildren(el('p', { class: 'muted center' }, 'טוען\u2026'));
  const data = await run(supabase.rpc('my_snapshot'));
  const backBtn = el('button', { type: 'button', class: 'secondary small back', onclick: onBack }, '\u2192 חזרה');
  if (!data || !Array.isArray(data.subjects)) {
    view.replaceChildren(backBtn, el('section', { class: 'panel', dir: 'rtl', lang: 'he' },
      el('p', { class: 'muted' }, 'לא הצלחנו לטעון את תמונת המצב. אפשר לנסות שוב.')));
    return;
  }
  const name = (data.name || '').trim().split(/\s+/)[0] || '';
  view.replaceChildren(backBtn,
    el('div', { class: 'ss', dir: 'rtl', lang: 'he' },
      el('section', { class: 'panel ss-top' },
        el('h2', {}, `\uD83D\uDCCB תמונת מצב${name ? ` \u00B7 ${name}` : ''}`),
        el('p', { class: 'ss-headline' }, headline(data.subjects))),
      ...orderSubjects(data.subjects).map(subjectCard)));
}

// The button on the student's home screen.
export function studentSnapshotButton(open) {
  return el('section', { class: 'panel ss-entry', dir: 'rtl', lang: 'he' },
    el('button', { type: 'button', onclick: open }, '\uD83D\uDCCB תמונת מצב: אתמול והיום'),
    el('p', { class: 'muted small' }, 'מה עשית אתמול, מה בתוכנית היום ומתי המבחן הבא, במסך אחד.'));
}

// Getting ready for a test, the mathly way (supabase/migrations/0006): the test card on the path's map
// (readiness, days left, today's step), the plan day by day, practice tests and simulations, their
// results, and written questions (the day's, or a topic's), typed or photographed and checked by AI
// (supabase/functions/check-written). A History-style plan can name each day's lessons (0013).
//
// As in learn.js, the page never gets a right answer: a test's result names the mistakes and their tips.
import { el, run, toast, openSheet } from './ui.js';
import { fmt } from './math.js';
import { rich, drawing, shuffled, fill, shrink, deviceId, sendForCheck, flagButton } from './learn-ui.js';

const PLAN_ICON = { practice: '\uD83D\uDCDD', simulation: '\u23F1', daily: '\uD83C\uDFAF' };
const MARK = { done: '\u2713', today: '\uD83D\uDC49', missed: '\u2014', coming: '\u25CB' };
const GO = { done: 'שוב', today: 'להתחיל', missed: 'להשלים', coming: 'להקדים' };

const shortDate = (iso) => { const [, m, d] = iso.split('-'); return `${Number(d)}.${Number(m)}`; };
const daysText = (n) => (n === 0 ? 'היום' : n === 1 ? 'מחר' : `בעוד ${n} ימים`);
const stateOf = (row, today) => (row.done ? 'done' : row.day === today ? 'today' : row.day < today ? 'missed' : 'coming');

function readinessBar(r) {
  return el('div', { class: 'readiness' },
    el('div', { class: 'rnum' }, String(r.number)),
    el('div', { class: 'rbody' },
      el('div', { class: 'rlabel' }, `מוכנות למבחן \u00B7 ${r.label}`),
      el('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(r.number) },
        el('i', { style: `width:${r.number}%` })),
      r.next ? el('div', { class: 'muted small' }, `עוד ${r.next.left} נקודות ל"${r.next.name}"`) : null));
}

// ---- The History answer coach (0015): the question's command verbs, its tasks, opening sentences ----

// Command verbs and source phrases in a History question, longest first so "הביאו שתי דוגמאות" wins.
const VERB_TIP = [
  ['על פי המקור', 'היעזרו בקטע: צטטו או הפנו למשפט מדויק ממנו.'],
  ['על פי הקטע', 'היעזרו בקטע: צטטו או הפנו למשפט מדויק ממנו.'],
  ['על פי הנתונים', 'קחו מספרים ושנים מהנתונים, וכתבו אותם בתשובה.'],
  ['על פי מה שלמדתם', 'הוסיפו עובדה מהספר שאינה כתובה בקטע.'],
  ['על פי ידיעותיכם', 'הוסיפו עובדה מהספר שאינה כתובה בקטע.'],
  ['הביאו שתי דוגמאות', 'שתי דוגמאות נפרדות, כל אחת עם פרט מוחשי (שם, תאריך, חוק).'],
  ['הביאו דוגמה', 'דוגמה מוחשית אחת, עם פרט (שם, תאריך, חוק), ומשפט שקושר אותה לשאלה.'],
  ['הביאו', 'כמה שנדרש, ולכל אחד פרט מוחשי.'],
  ['הסבירו', 'סיבה ותוצאה או קשר: מה קרה, ולמה. מילים שעוזרות: "משום ש...", "ולכן...".'],
  ['תארו', 'פרטים: מי, מה, מתי ואיפה, בסדר ברור.'],
  ['אפיינו', 'שם התכונה במילה או שתיים, ואז דוגמה מהמחזה (מה הדמות אמרה או עשתה) שמראה אותה.'],
  ['הדגימו', 'דוגמה מוחשית מהיצירה (מי אמר או עשה מה), ומשפט שקושר אותה לשאלה.'],
  ['ציינו', 'לכתוב בקצרה ובדיוק, בלי להרחיב.'],
  ['נמקו', 'לתת סיבה, ולבסס אותה בעובדה או בציטוט.'],
  ['השוו', 'מה דומה ומה שונה, לפי אותו קנה מידה.'],
  ['הציגו', 'להציג את העובדות בבירור ובסדר.'],
  ['בססו', 'לתמוך בטענה בעובדה או בציטוט.'],
  ['התייחסו ל', 'לכתוב חלק נפרד על כל אחד מהנושאים שנזכרו.'],
];
const VERB_RE = new RegExp(`(${VERB_TIP.map(([v]) => v).join('|')})`, 'g');

// The question with its command verbs marked.
function markedQuestion(text) {
  return el('div', { class: 'qtext' },
    text.split(VERB_RE).map((part, i) => (i % 2 ? el('mark', { class: 'verb' }, part) : part)));
}

// What each verb in the question asks for, once per verb.
function verbTips(text) {
  const seen = new Set((text.match(VERB_RE) || []));
  return VERB_TIP.filter(([v]) => seen.has(v));
}

// A source passage in sentences, to mark the ones that answer the tasks.
const sentencesOf = (text) => text.split(/\n+/).flatMap((line) => line.match(/[^.!?]+[.!?]+["'״׳]?|[^.!?]+$/g) || [])
  .map((s) => s.trim()).filter(Boolean);

// Puts text at the cursor (on a line of its own) and keeps the cursor after it.
function insertAt(area, text) {
  const start = area.selectionStart ?? area.value.length;
  const end = area.selectionEnd ?? area.value.length;
  const before = area.value.slice(0, start);
  const pad = before && !before.endsWith('\n') ? '\n' : '';
  area.value = `${before}${pad}${text}${area.value.slice(end)}`;
  const at = before.length + pad.length + text.length;
  area.focus();
  area.setSelectionRange(at, at);
}

// The answer's outline: a part per task, each opening with its sentence.
function outline(tasks, know = 'ידע מהספר') {
  return tasks.map((t, i) => [
    `${i + 1}. ${t.lead}`,
    t.quote && !t.lead.includes('"') ? '   (ציטוט מהמקור: "...")' : null,
    t.know ? `   (${know}: ...)` : null,
  ].filter(Boolean).join('\n')).join('\n\n');
}

export function testScreens(ctx) {
  const { view, call, show, load, backButton, drawMap, drawSkill, mistakeBox, supabase, boardFor } = ctx;

  // ---- The card on the map ------------------------------------------------------------

  function card(test) {
    const today = test.plan.find((r) => r.day === test.today);
    const add = test.readiness.can_add || {};
    return el('section', { class: 'panel testcard' },
      el('h2', {}, `\uD83D\uDCC5 המבחן ${daysText(test.days_left)}`),
      el('p', { class: 'muted small' }, `${shortDate(test.date)} \u00B7 ${test.lessons.map((l) => l.name).join(', ')}`),
      readinessBar(test.readiness),
      test.open
        ? el('button', { type: 'button', onclick: () => openAttempt(test.open.id) },
          test.open.kind === 'simulation' ? 'להמשיך את הסימולציה' : 'להמשיך את מבחן התרגול')
        : null,
      today ? todayRow(test, today) : null,
      el('div', { class: 'row tbtns' },
        el('button', { type: 'button', class: 'secondary', onclick: () => choosePractice(test) },
          `${PLAN_ICON.practice} מבחן תרגול`, add.practice ? el('small', {}, ` +${add.practice}`) : null),
        el('button', { type: 'button', class: 'secondary', onclick: () => startSimulation(test) },
          `${PLAN_ICON.simulation} סימולציה`, add.simulation ? el('small', {}, ` +${add.simulation}`) : null)),
      el('button', { type: 'button', class: 'secondary small linkish', onclick: drawPlan }, 'התוכנית למבחן \u2039'));
  }

  function todayRow(test, step) {
    const title = `${PLAN_ICON[step.kind]} היום בתוכנית: ${step.kind === 'daily' ? step.title : step.title}`;
    if (step.done) {
      return el('div', { class: 'today done' }, el('p', {}, `\u2713 היום בתוכנית בוצע: ${step.title}`),
        step.written_needed && canImprove(step) ? el('div', { class: 'row' }, improveButton(step)) : null);
    }
    const testName = (k) => (k === 'simulation' ? 'מבחן סימולציה' : 'מבחן תרגול');
    if (step.kind !== 'daily' && (step.tests || []).length > 1) {
      // Two tests on one day (0058), each with its own tick, in order.
      const nextKind = step.next_kind || step.kind;
      return el('div', { class: 'today' }, el('b', {}, title),
        el('p', { class: 'muted small' }, 'משימת היום גמורה כשכל השלבים מסומנים \u2713.'),
        el('ol', { class: 'daysteps' },
          step.tests.map((x) => el('li', { class: x.done ? 'ok' : '' },
            el('span', { class: 'tick', 'aria-hidden': 'true' }, x.done ? '\u2713' : '\u25CB'),
            el('span', {}, `${PLAN_ICON[x.kind]} ${testName(x.kind)}`),
            x.done || x.kind !== nextKind ? null
              : el('button', { type: 'button', class: 'small', onclick: () => goStep(test, step) }, 'להתחיל'))),
          step.written_needed
            ? el('li', { class: step.written?.state === 'checked' ? 'ok' : '' },
              el('span', { class: 'tick', 'aria-hidden': 'true' }, step.written?.state === 'checked' ? '\u2713' : '\u25CB'),
              el('span', {}, '\u270D\uFE0F שאלה כתובה'), el('span', { class: 'row' }, writtenButton(step)))
            : null));
    }
    if (step.kind !== 'daily') {
      return el('div', { class: 'today' }, el('b', {}, title),
        el('div', { class: 'row' },
          step.test_done
            ? el('span', { class: 'okchip' }, '\u2713 ' + (step.kind === 'simulation' ? 'סימולציה' : 'מבחן תרגול'))
            : el('button', { type: 'button', onclick: () => goStep(test, step) }, 'להתחיל'),
          writtenButton(step)));
    }
    // The day's task step by step (0054): every round, the written question and the short test, so it's
    // clear that one round isn't the whole day.
    const rounds = Math.max(1, Math.round(step.need / 10));
    const roundsDone = Math.min(rounds, Math.floor(Math.min(step.answers, step.need) / 10));
    const stepLine = (done, text, action) => el('li', { class: done ? 'ok' : '' },
      el('span', { class: 'tick', 'aria-hidden': 'true' }, done ? '\u2713' : '\u25CB'),
      el('span', {}, text), action || null);
    return el('div', { class: 'today' },
      el('b', {}, title),
      step.focus ? el('div', { class: 'small' }, `\uD83D\uDCD6 היום לומדים: ${step.focus}`) : null,
      el('p', { class: 'muted small' }, 'משימת היום גמורה כשכל השלבים מסומנים \u2713.'),
      el('ol', { class: 'daysteps' },
        stepLine(step.rounds_ok,
          `${PLAN_ICON.daily} ${rounds === 1 ? 'סבב אחד' : `${rounds} סבבים`} (${step.need} תשובות): עשיתם ${roundsDone} מתוך ${rounds}`
            + (step.rounds_ok ? '' : ` \u00B7 ${Math.min(step.answers, step.need)}/${step.need} תשובות`),
          step.rounds_ok ? null
            : el('button', { type: 'button', class: 'small', onclick: () => goRound(test) },
              rounds > 1 ? `סבב ${roundsDone + 1} מתוך ${rounds}` : 'לסבב')),
        step.written_needed
          ? stepLine(step.written?.state === 'checked', '\u270D\uFE0F שאלה כתובה',
            el('span', { class: 'row' }, writtenButton(step)))
          : null,
        step.quiz
          ? stepLine(step.quiz_done, `${PLAN_ICON.practice} מבחן קצר על החומר של היום (${step.quiz} שאלות)`,
            step.quiz_done ? null
              : el('button', { type: 'button', class: 'small', onclick: () => start('day') }, 'למבחן הקצר'))
          : null));
  }

  // A checked answer below full marks can be improved and sent again (up to 10 checks in all, 0049; the written
  // screen says when none are left), so its button stays.
  const canImprove = (step) => step.written?.state === 'checked' && (step.written.grade ?? 0) < 100;
  const improveButton = (step) => el('button', { type: 'button', class: 'secondary', onclick: () => openWritten(step.day) },
    '\u270D\uFE0F לשפר את התשובה');

  const writtenButton = (step) => (step.written_needed
    ? (step.written?.state === 'checked'
      ? [el('span', { class: 'okchip' }, `\u2713 שאלה כתובה ${step.written.grade ?? ''}`.trim()),
        canImprove(step) ? improveButton(step) : null]
      : el('button', { type: 'button', class: 'secondary', onclick: () => openWritten(step.day) }, '\u270D\uFE0F שאלה כתובה'))
    : null);

  const writtenText = (row) => (row.written?.state === 'checked'
    ? `\u270D\uFE0F שאלה כתובה \u2713 ${row.written.grade ?? ''}`.trim()
    : '\u270D\uFE0F שאלה כתובה: עוד לא');

  function goRound(test) {
    if (test.daily_lesson?.skill) drawSkill(test.daily_lesson.skill);
    else drawMap();
  }
  function goStep(test, step) {
    const kind = step.next_kind || step.kind;   // a day with two tests (0058) starts the one not done yet
    if (kind === 'practice') return choosePractice(test);
    if (kind === 'simulation') return startSimulation(test);
    return goRound(test);
  }

  // ---- The plan ------------------------------------------------------------------------

  async function drawPlan() {
    const test = await load('learn_test_card');
    if (!test) return;
    const rows = test.plan.map((r) => ({ ...r, state: stateOf(r, test.today) }));
    const past = rows.filter((r) => r.day < test.today);
    const ahead = rows.filter((r) => r.day >= test.today);
    const sofar = rows.filter((r) => r.state !== 'coming');
    const done = sofar.filter((r) => r.done).length;
    const add = test.readiness.can_add || {};

    const row = (r) => {
      const sub = r.kind === 'daily'
        ? [r.focus || 'תרגול למבחן', r.state !== 'coming' ? `${Math.min(r.answers, r.need)}/${r.need}` : '',
          r.written_needed && r.state !== 'coming' ? writtenText(r) : '',
          r.quiz && r.state !== 'coming' ? (r.quiz_done ? '\uD83D\uDCDD מבחן קצר \u2713' : '\uD83D\uDCDD מבחן קצר: עוד לא') : '']
          .filter(Boolean).join(' \u00B7 ')
        : r.written_needed && r.state !== 'coming' ? writtenText(r) : '';
      return el('li', { class: 'prow ' + r.state },
        el('span', { class: 'pmark', 'aria-hidden': 'true' }, MARK[r.state]),
        el('div', { class: 'pbody' },
          el('b', {}, `${shortDate(r.day)} \u00B7 ${PLAN_ICON[r.kind]} ${r.title}`),
          sub ? el('div', { class: 'muted small' }, sub) : null),
        r.written_needed && (r.written?.state !== 'checked' || canImprove(r))
          ? el('button', { type: 'button', class: 'secondary small',
            'aria-label': r.written?.state === 'checked' ? `לשפר את התשובה הכתובה של ${shortDate(r.day)}` : `שאלה כתובה של ${shortDate(r.day)}`,
            onclick: () => openWritten(r.day) }, '\u270D\uFE0F')
          : null,
        el('button', { type: 'button', class: 'small' + (r.state === 'today' ? '' : ' secondary'),
          onclick: () => goStep(test, r) }, GO[r.state]));
    };

    show(
      backButton('למפה', drawMap),
      el('section', { class: 'panel' },
        el('h2', {}, `\uD83D\uDCC5 התוכנית למבחן ${daysText(test.days_left)}`),
        el('p', {}, `מוכנות ${test.readiness.number} \u00B7 ${test.readiness.label}`,
          sofar.length ? ` \u00B7 בוצעו ${done} מתוך ${sofar.length} ימים` : ''),
        el('div', { class: 'bar' }, el('i', { style: `width:${rows.length ? Math.round(100 * done / rows.length) : 0}%` })),
        rows.length
          ? el('p', { class: 'muted small' }, rows.some((r) => r.focus)
            ? 'כל יום צעד אחד למבחן: ביום לימוד לומדים את הנושאים של אותו יום (סיכום, ואז סבבים של שאלות; סבב = 10 תשובות) ועונים על שאלה כתובה אחת שהבינה המלאכותית בודקת. ביום האחרון: סימולציה על כל החומר ושאלה כתובה.'
            : ['כל יום צעד אחד למבחן: מבחן תרגול או סימולציה בימים שנקבעו, ובשאר הימים תרגול בחומר המבחן (סבב = 10 תשובות) בשיעור שהכי מעלה את הציון',
              test.written_pool ? ' ועוד שאלה כתובה אחת מדפי העבודה (הוכחה או תרגיל), שהבינה המלאכותית בודקת.' : '.'].join(''))
          : el('p', { class: 'empty' }, 'עוד אין תוכנית למבחן הזה.'),
        past.length
          ? el('details', { class: 'ppast' },
            el('summary', {}, `ימים שעברו: \u2713 ${past.filter((r) => r.done).length} מתוך ${past.length}`),
            el('ol', { class: 'plan' }, past.map(row)))
          : null,
        el('ol', { class: 'plan' }, ahead.map(row)),
        past.some((r) => !r.done) ? el('p', { class: 'muted small' }, 'פספסת יום? אפשר להשלים עכשיו: כל מבחן וכל סבב מעלים את המוכנות.') : null,
        el('div', { class: 'row tbtns' },
          el('button', { type: 'button', class: 'secondary', onclick: () => choosePractice(test) },
            `${PLAN_ICON.practice} מבחן תרגול`, add.practice ? el('small', {}, ` +${add.practice}`) : null),
          el('button', { type: 'button', class: 'secondary', onclick: () => startSimulation(test) },
            `${PLAN_ICON.simulation} סימולציה`, add.simulation ? el('small', {}, ` +${add.simulation}`) : null)),
        el('p', { class: 'muted small' }, `החומר: ${test.lessons.map((l) => l.name).join(', ')}`)));
  }

  // ---- Starting a practice test or a simulation -------------------------------------------

  function choosePractice(test) {
    show(
      backButton('למפה', drawMap),
      el('section', { class: 'panel' },
        el('h2', {}, `${PLAN_ICON.practice} מבחן תרגול`),
        el('p', { class: 'muted' }, `${test.questions} שאלות אמריקאיות מהחומר של המבחן, בלי הגבלת זמן. הטעויות עוברות לרשימת החזרה.`),
        el('div', { class: 'actions col' },
          el('button', { type: 'button', onclick: () => start('balanced') }, 'מאוזן: כל החומר באופן שווה'),
          el('button', { type: 'button', class: 'secondary', disabled: !test.focus_available, onclick: () => start('focus') },
            'ממוקד: 15 שאלות במה שעוד קשה'),
          test.focus_available ? null : el('p', { class: 'muted small' }, 'מבחן ממוקד נפתח אחרי שיש מיומנויות שהתקשיתם בהן.'),
          el('button', { type: 'button', class: 'secondary', onclick: () => pickSkills(test) }, 'בבחירה: אתם בוחרים את המיומנויות'))));
  }

  function pickSkills(test) {
    const picked = new Set();
    const go = el('button', { type: 'button', disabled: true, onclick: () => start('manual', [...picked]) }, 'להתחיל');
    const byLesson = {};
    for (const s of test.skills || []) (byLesson[s.lesson] ||= []).push(s);
    show(
      backButton('חזרה', () => choosePractice(test)),
      el('section', { class: 'panel' },
        el('h2', {}, 'מבחן תרגול בבחירה'),
        el('p', { class: 'muted small' }, 'סמנו מיומנות אחת או יותר.'),
        Object.entries(byLesson).map(([lesson, skills]) => el('div', {},
          el('h3', {}, lesson),
          skills.map((s) => el('label', { class: 'check' },
            el('input', { type: 'checkbox', onchange: (e) => {
              if (e.target.checked) picked.add(s.id); else picked.delete(s.id);
              go.disabled = picked.size === 0;
            } }),
            el('span', {}, s.mastered ? `\uD83D\uDC51 ${s.name}` : s.name))))),
        el('div', { class: 'sheet-foot' }, go)));
  }

  function startSimulation(test) {
    show(
      backButton('למפה', drawMap),
      el('section', { class: 'panel' },
        el('h2', {}, `${PLAN_ICON.simulation} מבחן סימולציה`),
        el('p', {}, `${test.questions} שאלות מכל החומר, יותר שאלות קשות, ו־${test.minutes} דקות כמו במבחן אמיתי.`),
        el('p', { class: 'muted small' }, 'השעון ממשיך לרוץ גם אם יוצאים מהמסך. כשהזמן נגמר המבחן מוגש עם מה שעניתם.'),
        el('button', { type: 'button', onclick: () => start('simulation') }, 'להתחיל את הסימולציה')));
  }

  async function start(mode, skills) {
    const attempt = await load('learn_start_test', { p_mode: mode, p_skills: skills || null });
    if (attempt) drawAttempt(attempt);
  }

  async function openAttempt(id) {
    const attempt = await load('learn_attempt', { p_id: id });
    if (!attempt) return;
    if (attempt.result) drawResult(attempt);
    else drawAttempt(attempt);
  }

  // ---- Taking a test ------------------------------------------------------------------------

  function drawAttempt(attempt) {
    const seq = ctx.current();
    const answers = { ...attempt.answers };
    const order = {};                // each question's shuffled choices, kept while the test is open
    let index = attempt.questions.findIndex((q) => answers[q.key] === undefined);
    if (index < 0) index = 0;
    let timer = null;
    const clock = el('span', { class: 'clock' });

    function tick() {
      if (seq !== ctx.current()) { clearInterval(timer); return; }
      const left = Math.max(0, Math.round((new Date(attempt.due_at) - Date.now()) / 1000));
      clock.textContent = `\u23F1 ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
      clock.classList.toggle('low', left < 300);
      if (left === 0) { clearInterval(timer); submit(true); }
    }

    async function choose(q, choice, button) {
      const before = answers[q.key];
      answers[q.key] = choice.index;
      draw();
      const { error } = await call('learn_attempt_answer', { p_id: attempt.id, p_key: q.key, p_choice: choice.index });
      if (seq !== ctx.current()) return;
      if (error) {
        toast(error.message, true);
        if (before === undefined) delete answers[q.key]; else answers[q.key] = before;
        if (/handed in/.test(error.message)) { openAttempt(attempt.id); return; }
        draw();
      }
    }

    async function submit(auto = false) {
      const missing = attempt.questions.filter((q) => answers[q.key] === undefined).length;
      if (!auto && missing && !window.confirm(`נשארו ${missing} שאלות בלי תשובה. להגיש בכל זאת?`)) return;
      clearInterval(timer);
      const done = await load('learn_attempt_submit', { p_id: attempt.id });
      if (done) drawResult(done);
    }

    function draw() {
      const q = attempt.questions[index];
      order[q.key] ||= shuffled(q.choices);
      const answered = attempt.questions.filter((x) => answers[x.key] !== undefined).length;
      const panel = el('section', { class: 'panel question' },
        el('div', { class: 'qhead' },
          el('b', {}, attempt.title),
          attempt.due_at ? clock : null,
          attempt.questions.length > 1 ? flagButton(call, supabase, q.key, { attempt: attempt.id, onDone: () => {
            if (seq !== ctx.current()) return;
            attempt.questions = attempt.questions.filter((x) => x.key !== q.key);
            delete answers[q.key];
            index = Math.min(index, attempt.questions.length - 1);
            draw();
          } }) : null),
        el('div', { class: 'qnav', role: 'tablist' }, attempt.questions.map((x, i) => el('button', {
          type: 'button', class: 'qpill' + (i === index ? ' at' : '') + (answers[x.key] !== undefined ? ' answered' : ''),
          'aria-label': `שאלה ${i + 1}`, onclick: () => { index = i; draw(); },
        }, String(i + 1)))),
        el('div', { class: 'muted small' }, `שאלה ${index + 1} מתוך ${attempt.questions.length} \u00B7 נענו ${answered}`),
        el('div', { class: 'qbody' }, rich('div', 'qtext', q.question), drawing(q)),
        el('div', { class: 'choices' }, order[q.key].map((c) => {
          const b = el('button', { type: 'button', class: 'choice' + (answers[q.key] === c.index ? ' picked' : '') });
          b.innerHTML = fmt(c.text);
          b.addEventListener('click', () => choose(q, c, b));
          return b;
        })),
        el('div', { class: 'row' },
          el('button', { type: 'button', class: 'secondary', disabled: index === 0, onclick: () => { index -= 1; draw(); } }, '\u2192 הקודמת'),
          el('button', { type: 'button', class: 'secondary', disabled: index === attempt.questions.length - 1,
            onclick: () => { index += 1; draw(); } }, 'הבאה \u2190')),
        el('button', { type: 'button', class: 'submit', onclick: () => submit() }, 'להגיש את המבחן'));
      show(backButton('למפה (המבחן נשמר)', drawMap), panel);
      boardFor?.(q, `attempt:${attempt.id}:${q.key}`, panel);
      if (attempt.due_at) tick();
    }

    draw();
    if (attempt.due_at) timer = setInterval(tick, 1000);
  }

  // ---- A test's result ------------------------------------------------------------------------

  function drawResult(attempt) {
    const r = attempt.result;
    const ready = attempt.readiness;
    show(
      backButton('למפה', drawMap),
      el('section', { class: 'panel center' },
        el('h2', {}, attempt.title),
        el('p', { class: 'grade' }, String(r.grade ?? 0)),
        el('p', {}, `${r.right} מתוך ${r.total} נכונות`, r.timed_out ? ' \u00B7 הזמן נגמר' : ''),
        ready
          ? el('p', { class: 'score' }, `מוכנות: ${ready.before} \u2190 ${ready.after}`, ready.gain > 0 ? ` (+${ready.gain})` : '')
          : null,
        ready?.level_up ? el('p', { class: 'crown-now' }, `\uD83C\uDF89 עליתם לרמה "${ready.label}"`) : null,
        r.missed.length ? el('p', { class: 'muted small' }, 'השאלות שטעיתם בהן עברו לרשימת החזרה.') : null),
      r.lost_skills.length
        ? el('section', { class: 'panel' },
          el('h3', {}, 'מיומנויות שכדאי לתרגל'),
          el('ul', { class: 'list' }, r.lost_skills.map((s) => el('li', {
            class: 'item tap', tabindex: '0', role: 'button', onclick: () => drawSkill(s.id),
            onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drawSkill(s.id); } },
          }, el('div', { class: 'body' }, el('div', { class: 'title' }, s.name),
            el('div', { class: 'sub' }, `${s.missed} ${s.missed === 1 ? 'טעות' : 'טעויות'}`))))))
        : null,
      r.missed.length
        ? el('section', { class: 'panel' },
          el('h3', {}, 'הטעויות'),
          el('ul', { class: 'list' }, r.missed.map((m) => el('li', { class: 'item missed' },
            el('div', { class: 'body' },
              el('div', { class: 'muted small' }, m.skill_name),
              rich('div', 'qtext small', m.question),
              m.picked ? el('div', { class: 'small' }, 'בחרתם: ', rich('span', '', m.picked)) : el('div', { class: 'small' }, 'לא עניתם'),
              m.mistake ? mistakeBox(m.mistake, null) : null)))))
        : null,
      el('div', { class: 'actions col' },
        el('button', { type: 'button', onclick: drawPlan }, 'לתוכנית למבחן'),
        el('button', { type: 'button', class: 'secondary', onclick: drawMap }, 'חזרה למפה')));
  }

  // ---- The day's written question ---------------------------------------------------------------

  async function openWritten(day) {
    const work = await load('learn_written_day', { p_day: day });
    if (work) drawWritten(work);
  }

  // A topic's written question, outside the plan. back: { label, go } to return to the topic.
  async function openTopicWritten(key, back) {
    const work = await load('learn_written_open', { p_key: key });
    if (work) drawWritten(work, back);
  }

  const KIND = { explain: 'הסבירו', describe: 'תארו', example: 'הביאו דוגמה', source: 'שאלת מקור' };

  function drawWritten(work, back = { label: 'לתוכנית', go: drawPlan }) {
    const seq = ctx.current();
    // Literature, Bible and data science are checked and coached like History (typed answers, tasks, a review);
    // 'history' means any of them.
    const literature = work.subject === 'literature';
    const data = work.subject === 'data';
    const bible = work.subject === 'bible';
    const history = work.subject === 'history' || literature || data || bible;
    const know = literature ? 'ידע מהמחזה' : bible ? 'פרטים מהפרק' : data ? 'דוגמה או ידע משלכם' : 'ידע מהספר';
    const checked = work.state === 'checked';
    const status = el('p', { class: 'msg', role: 'status' });
    const preview = el('img', { class: 'preview', alt: 'הצילום שלכם', hidden: true });
    let photo = null;
    const send = el('button', { type: 'button', disabled: true }, 'לשלוח לבדיקה');
    const input = el('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'photo-input',
      onchange: async () => {
        const file = input.files?.[0];
        if (!file) return;
        try {
          photo = await shrink(file);
          preview.src = `data:image/jpeg;base64,${photo}`;
          preview.hidden = false;
          send.disabled = false;
        } catch (e) {
          toast(e.message, true);
        }
      } });

    send.addEventListener('click', async () => {
      send.disabled = true;
      status.classList.remove('error');
      status.textContent = 'בודקים את הפתרון… זה לוקח עד דקה.';
      const { data, error } = await sendForCheck(supabase, work.id, photo);
      if (seq !== ctx.current()) return;
      if (error) {
        status.textContent = error;
        status.classList.add('error');
        send.disabled = false;
        return;
      }
      drawWritten(data, back);
    });

    // A typed answer (the main way for History; Math answers are photographed).
    const typedStatus = el('p', { class: 'msg', role: 'status' });
    const typed = el('textarea', { class: 'typed', rows: '7', maxlength: '6000', dir: 'rtl',
      placeholder: 'כתבו כאן את התשובה, במשפטים מלאים.' });
    typed.value = work.answer_text || '';
    const sendTyped = el('button', { type: 'button' }, 'לשלוח לבדיקה');
    sendTyped.addEventListener('click', async () => {
      const text = typed.value.trim();
      if (text.length < 15) {
        typedStatus.textContent = 'כתבו תשובה קצת יותר מלאה לפני שליחה.';
        typedStatus.classList.add('error');
        return;
      }
      sendTyped.disabled = true;
      typedStatus.classList.remove('error');
      typedStatus.textContent = 'בודקים את התשובה… זה לוקח עד דקה.';
      const { data, error } = await sendForCheck(supabase, work.id, null, text);
      if (seq !== ctx.current()) return;
      if (error) {
        typedStatus.textContent = error;
        typedStatus.classList.add('error');
        sendTyped.disabled = false;
        return;
      }
      drawWritten(data, back);
    });

    // The coach for a History question: the tasks first, then the source to mark, an outline on request.
    const tasks = history ? (work.coach?.tasks || []) : [];
    const coaching = tasks.length > 0 && work.checks_left > 0;
    const taskList = tasks.length
      ? el('ol', { class: 'tasks' }, tasks.map((t) => el('li', {},
        el('div', {}, el('b', { class: 'verb' }, t.v), ' ', t.t,
          t.quote ? el('span', { class: 'tag' }, '\uD83D\uDCDC ציטוט מהמקור') : null,
          t.know ? el('span', { class: 'tag' }, `\uD83D\uDCD8 ${know}`) : null),
        el('div', { class: 'lead' },
          el('span', { class: 'muted small' }, 'פתיחה מוצעת: '), el('span', {}, t.lead),
          coaching ? el('button', { type: 'button', class: 'link small', onclick: () => insertAt(typed, t.lead) }, 'להתחיל כך') : null))))
      : null;
    const tips = tasks.length ? verbTips(work.question) : [];

    const marked = new Set();
    const addQuotes = el('button', { type: 'button', class: 'secondary small', disabled: true }, 'להכניס את המסומן לתשובה כציטוט');
    const sourceLines = work.source && tasks.length
      ? sentencesOf(work.source).map((line) => el('span', { class: 'sline', role: 'button', tabindex: '0', 'aria-pressed': 'false',
        onclick: (e) => toggleLine(e.currentTarget, line),
        onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleLine(e.currentTarget, line); } } }, line, ' '))
      : [];
    function toggleLine(node, line) {
      if (marked.has(line)) marked.delete(line); else marked.add(line);
      node.classList.toggle('on', marked.has(line));
      node.setAttribute('aria-pressed', String(marked.has(line)));
      addQuotes.disabled = marked.size === 0;
    }
    addQuotes.addEventListener('click', () => {
      const quotes = sourceLines.filter((n) => n.classList.contains('on')).map((n) => `"${n.textContent.trim()}"`);
      if (quotes.length) insertAt(typed, `על פי המקור, ${quotes.join(' ')}`);
    });
    const outlineButton = el('button', { type: 'button', class: 'secondary' }, '\uD83E\uDDF1 שלד לתשובה');
    outlineButton.addEventListener('click', () => {
      insertAt(typed, outline(tasks, know));
      typed.setSelectionRange(0, 0);
      typed.scrollIntoView({ block: 'center' });
    });

    // Photographing with the phone (as in mathly): a request with a 4-digit code that the phone,
    // signed in to the same account, picks up (phone.js). This screen waits for the grade.
    const phoneBox = el('div', { class: 'phonebox', 'aria-live': 'polite' });
    const WORDS = { waiting: 'ממתינים לטלפון…', uploading: 'הטלפון שלח את התמונה. בודקים את הפתרון…',
      received: 'התשובה התקבלה', failed: 'ההעלאה או הבדיקה לא הצליחו. אפשר לבקש שוב.',
      expired: 'הבקשה פגה. אפשר לבקש שוב.', superseded: 'הוחלפה בבקשה חדשה' };
    async function askPhone(button) {
      button.disabled = true;
      const request = await run(supabase.rpc('learn_photo_request', { p_path: ctx.pathId, p_work: work.id, p_device: deviceId() }));
      button.disabled = false;
      if (!request) return;
      const draw = (state) => fill(phoneBox,
        el('p', {}, 'הקוד של הבקשה: ', el('b', { class: 'code', dir: 'ltr' }, request.code)),
        el('p', { class: 'muted small' }, 'פתחו את flawless בטלפון, באותו חשבון. אם הקוד שם זהה, צלמו את הפתרון.'),
        el('p', { class: 'status' }, el('b', {}, WORDS[state] || state)));
      draw(request.state);
      for (;;) {
        await new Promise((done) => setTimeout(done, 2000));
        if (seq !== ctx.current() || !phoneBox.isConnected) return;
        const now = await supabase.rpc('learn_photo_state', { p_id: request.id });
        if (seq !== ctx.current()) return;
        if (now.error) continue;
        draw(now.data.state);
        if (now.data.state === 'received') {
          const fresh = await run(call('learn_written', { p_id: work.id }));
          if (fresh && seq === ctx.current()) drawWritten(fresh, back);
          return;
        }
        if (['failed', 'expired', 'superseded'].includes(now.data.state)) return;
      }
    }
    const phoneButton = el('button', { type: 'button', onclick: (e) => askPhone(e.currentTarget) }, '\uD83D\uDCF1 לצלם בטלפון');

    // Math: the main way to answer is the sketch board beside the question. This button sends it (on a phone it
    // opens the board full screen, where its own send button hands it in). A page photo is the other way.
    const wideScreen = window.matchMedia?.('(min-width:1000px) and (any-pointer:fine)').matches;
    const boardStatus = el('p', { class: 'muted small', role: 'status' });
    const boardButton = el('button', { type: 'button', onclick: async (e) => {
      const b = e.currentTarget;
      const B = window.MathlyBoard;
      if (!B?.handIn) { boardStatus.textContent = 'הלוח עוד נטען. נסו שוב בעוד רגע.'; return; }
      b.disabled = true;
      boardStatus.textContent = wideScreen ? 'שולחים את הלוח\u2026' : '';
      let r;
      try { r = await B.handIn(); } catch (err) { r = { error: err.message }; }
      if (!b.isConnected) return;   // checked: the screen was drawn again with the result
      b.disabled = false;
      boardStatus.textContent = r?.empty ? 'הלוח ריק. פתרו עליו, ואז שלחו.'
        : r?.error ? r.error
          : r?.opened ? (wideScreen ? 'הלוח פתוח ליד השאלה. פתרו עליו, ואז שלחו.' : '') : '';
    } }, wideScreen ? '\u270F\uFE0F לשלוח את הלוח לבדיקה' : '\u270F\uFE0F לפתור על הלוח ולשלוח');

    const verdictText = { correct: 'נכון ומלא', partial: 'נכון בחלקו', incorrect: 'לא נכון',
      unreadable: 'לא הצלחנו לקרוא את הצילום', needs_review: 'לא היה אפשר לבדוק בוודאות' };

    const qpanel = el('section', { class: 'panel question' },
      el('div', { class: 'qhead' },
        el('b', {}, work.is_proof ? '\u270D\uFE0F הוכחה'
          : `\u270D\uFE0F ${KIND[work.kind] ? `שאלה כתובה \u00B7 ${KIND[work.kind]}` : 'שאלה כתובה'}`),
        el('span', { class: 'muted small' }, [work.day ? shortDate(work.day) : '', work.lesson || ''].filter(Boolean).join(' \u00B7 '))),
      tasks.length
        ? [markedQuestion(work.question),
          el('h4', { class: 'tasks-title' }, 'מה השאלה מבקשת'),
          taskList,
          tips.length
            ? el('details', { class: 'here' }, el('summary', {}, 'מה דורשות מילות ההוראה'),
              el('ul', { class: 'small' }, tips.map(([v, tip]) => el('li', {}, el('b', {}, v), ': ', tip))))
            : null,
          drawing(work)]
        : [work.source
          ? el('blockquote', { class: 'source' },
            el('div', { class: 'small muted' }, '\uD83D\uDCDC קטע המקור'),
            rich('div', 'qtext small', work.source),
            work.source_note ? el('div', { class: 'muted small' }, work.source_note) : null)
          : null,
        el('div', { class: 'qbody' }, rich('div', 'qtext', work.question), drawing(work))]);
    show(
      backButton(back.label, back.go),
      qpanel,
      tasks.length && work.source
        ? el('section', { class: 'panel' },
          el('h3', {}, '\uD83D\uDCDC קטע המקור'),
          el('p', { class: 'muted small' }, coaching
            ? 'קראו קודם את המשימות למעלה, ורק אז את הקטע. סמנו את המשפטים שעונים על המשימות, והכניסו אותם לתשובה כציטוט.'
            : 'הקטע שהשאלה עוסקת בו.'),
          el('blockquote', { class: 'source marking' }, sourceLines),
          work.source_note ? el('div', { class: 'muted small' }, work.source_note) : null,
          coaching ? addQuotes : null)
        : null,
      work.feedback
        ? el('section', { class: 'panel' },
          checked ? el('p', { class: 'grade' }, String(work.grade)) : null,
          el('p', { class: 'verdict' }, verdictText[work.verdict] || ''),
          work.verdict === 'unreadable' && !checked
            ? el('p', { class: 'muted small' }, 'צילום שלא הצלחנו לקרוא לא נספר כניסיון, עד 3 פעמים לשאלה.')
            : null,
          work.review?.checklist?.length
            ? el('div', { class: 'review' },
              el('h4', {}, 'בדיקה מול המשימות'),
              el('ul', { class: 'checklist' }, work.review.checklist.map((item) => el('li', { class: item.done ? 'ok' : 'miss' },
                el('span', { class: 'tick', 'aria-label': item.done ? 'בוצע' : 'חסר' }, item.done ? '\u2714' : '\u2718'),
                el('div', {}, el('b', {}, item.task), item.note ? el('div', { class: 'small muted' }, item.note) : null)))))
            : null,
          rich('p', '', work.feedback),
          work.review?.improvements?.length
            ? el('div', { class: 'mistake' }, el('div', { class: 'mname' }, 'איך לשפר'),
              el('ul', { class: 'small' }, work.review.improvements.map((tip) => el('li', {}, tip))))
            : null,
          work.next_step ? el('div', { class: 'mistake' }, el('div', { class: 'mname' }, 'הצעד הבא'), rich('div', 'tip', work.next_step)) : null,
          work.solution
            ? el('details', {}, el('summary', {}, history ? 'תשובה לדוגמה' : 'פתרון לדוגמה'), rich('div', 'qtext small', work.solution))
            : null)
        : null,
      work.checks_left > 0
        ? el('section', { class: 'panel' },
          el('h3', {}, checked ? 'לשפר ולהגיש שוב' : (history ? 'לענות ולשלוח' : 'לפתור ולשלוח')),
          el('p', { class: 'muted small' },
            literature
              ? 'כתבו תשובה מלאה, כמו בבוחן: טענה, דוגמה מהמחזה (מי אמר או עשה מה) והסבר, ומושג ספרותי כשמתאים. בשאלה על קטע, היעזרו בקטע.'
              : data
              ? 'כתבו תשובה מלאה: בחישוב הראו את הדרך, בקטע באנגלית ענו בעברית וצטטו מהקטע, ובשאלת ראיון פתחו בתשובה ישירה ותנו דוגמה מוחשית מהחיים שלכם.'
              : bible
              ? 'כתבו תשובה מלאה, כמו במבחן: טענה, ציטוט או פרט מהפסוקים (עם פרק ופסוק) והסבר. בשאלת השוואה, כתבו מה דומה ומה שונה לפי אותו קריטריון.'
              : history
              ? 'כתבו תשובה מלאה, כמו בבחינה: עובדות (שמות, תאריכים, מושגים) והסבר. בשאלת מקור, היעזרו בקטע.'
              : work.is_proof
                ? 'כתבו את ההוכחה על הלוח, בטבלה של טענה ונימוק, ושלחו את הלוח לבדיקה. אפשר גם לכתוב על דף ולצלם.'
                : 'פתרו על הלוח, הראו את כל הדרך, ושלחו את הלוח לבדיקה. אפשר גם לפתור על דף ולצלם.',
            ` אפשר לשלוח עוד ${work.checks_left} ${work.checks_left === 1 ? 'פעם' : 'פעמים'}.`),
          ...(history
            ? [tasks.length
              ? el('p', { class: 'muted small' }, 'כתבו חלק לכל משימה, לפי הסדר, וכל חלק פותח במשפט שעונה ישר על המשימה. לא בטוחים איך להתחיל? בקשו שלד לתשובה, ומלאו אותו.')
              : null,
            tasks.length ? outlineButton : null,
            typed, sendTyped, typedStatus,
              el('details', { class: 'here' },
                el('summary', {}, 'או לכתוב על דף ולצלם'),
                phoneButton, phoneBox,
                el('label', { class: 'photo' }, '\uD83D\uDCF7 לצלם במכשיר הזה', input),
                preview, send, status)]
            : [boardButton, boardStatus,
              el('details', { class: 'here' },
                el('summary', {}, 'או לפתור על דף ולצלם'),
                phoneButton, phoneBox,
                el('label', { class: 'photo' }, '\uD83D\uDCF7 לצלם במכשיר הזה', input),
                preview, send, status)]))
        : el('section', { class: 'panel' },
          el('h3', {}, 'נגמרו הניסיונות לשאלה הזו'),
          el('p', { class: 'muted small' },
            `השאלה נשלחה לבדיקה ${work.checks} ${work.checks === 1 ? 'פעם' : 'פעמים'}, וזה המספר המרבי. `
            + 'ההורים רואים את זה בלשונית ההורים, ויכולים לתת עוד ניסיונות.')),
      el('button', { type: 'button', class: 'secondary', onclick: back.go },
        `חזרה ${back.label}`));

    // A Math question: the sketch board beside it (board.js), and its send button hands the board in as
    // the answer's picture, checked like a photo of a page.
    if (!history) {
      const handIn = work.checks_left > 0 ? async (picture) => {
        let image;
        try { image = await shrink(new File([picture], 'board.png', { type: 'image/png' })); } catch (e) { return { error: e.message }; }
        const { data, error } = await sendForCheck(supabase, work.id, image);
        if (error) return { error };
        if (seq === ctx.current()) drawWritten(data, back);
        return { close: true };   // a phone's full-screen board closes back to the result
      } : null;
      ctx.boardFor?.(work, `written:${work.id}`, qpanel, { math: true, submit: handIn, sendLabel: 'לשלוח לבדיקה' });
    }
  }

  return { card, drawPlan, openTopicWritten, openWritten, openAttempt, goStep };
}

// ---- The admin: set the path's test ---------------------------------------------------------------

export async function openTestSettings(supabase, pathId, onDone) {
  const [mapRes, cardRes] = await Promise.all([
    supabase.rpc('learn_map', { p_path: pathId }),
    supabase.rpc('learn_test_card', { p_path: pathId }),
  ]);
  if (mapRes.error) { toast(mapRes.error.message, true); return; }
  const test = cardRes.data;
  const chosen = new Set((test?.lessons || []).map((l) => l.id));
  const { body, close } = openSheet('Test for this path', onDone);
  const date = el('input', { id: 'test-date', type: 'date', required: true, value: test?.date || '' });
  const questions = el('input', { id: 'test-questions', type: 'number', min: '1', max: '40', value: String(test?.questions || 12) });
  const minutes = el('input', { id: 'test-minutes', type: 'number', min: '5', max: '180', value: String(test?.minutes || 45) });
  const save = el('button', { type: 'submit' }, test ? 'Save and remake the plan' : 'Set the test');
  const form = el('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      if (!chosen.size) { toast('Pick at least one lesson', true); return; }
      save.disabled = true;
      const ok = await run(supabase.rpc('learn_set_test', {
        p_path: pathId, p_date: date.value, p_lessons: [...chosen],
        p_questions: Number(questions.value) || 12, p_minutes: Number(minutes.value) || 45,
      }), 'Test saved');
      save.disabled = false;
      if (ok) close();
    },
  },
    el('p', { class: 'muted' },
      'Pick the test date and the lessons it covers. The plan is made for you: practice tests and simulations on set days, daily practice and a written question on the others.'),
    el('label', { class: 'field', for: 'test-date' }, 'Test date'), date,
    el('div', { class: 'row' },
      el('div', {}, el('label', { class: 'field', for: 'test-questions' }, 'Questions per test'), questions),
      el('div', {}, el('label', { class: 'field', for: 'test-minutes' }, 'Simulation minutes'), minutes)),
    el('h3', {}, 'Lessons on the test'),
    el('div', { dir: 'rtl', lang: 'he' }, mapRes.data.lessons.map((l) => el('label', { class: 'check' },
      el('input', { type: 'checkbox', checked: chosen.has(l.id), onchange: (e) => {
        if (e.target.checked) chosen.add(l.id); else chosen.delete(l.id);
      } }),
      el('span', {}, `${l.number}. ${l.name}`)))),
    el('div', { class: 'sheet-foot' }, save,
      test
        ? el('button', { type: 'button', class: 'bad', style: 'margin-top:8px', onclick: async () => {
          if (!window.confirm('Remove this test? Its practice tests, simulations and written answers go with it.')) return;
          const ok = await run(supabase.rpc('learn_remove_test', { p_path: pathId }), 'Test removed');
          if (ok) close();
        } }, 'Remove the test')
        : null));
  if (test) body.append(el('p', { class: 'msg' }, `Now: ${test.date}, ${test.days_left} days left.`));
  body.append(form);
}

// A learning path you can practise, the mathly way (supabase/migrations/0004):
// a map of lessons and skills, practice on one skill from easy to hard, a crown
// after 3 right answers in a row, and the review list (חזרה) of wrong answers.
//
// Everything is checked in the database: the page never gets a question's
// right answer, only "right" or "wrong" and, when wrong, the mistake and a tip.
// The bank is in Hebrew, so these screens are right to left.
//
// A topic can come with study notes (summary, key terms, dates, people) and written questions,
// as the History path does (0013): the notes open above the first question, and the written
// questions are answered (typed or photographed) and checked by AI.
//
// The path's own page (the map) has a chat box at the bottom, "שאלו על החומר" (path-ask.js), and
// a + beside it that adds photos or PDFs to the path's materials (path-files.js, 0047), listed in
// a "חומרים" panel on the same page. The chat answers from the topics' notes and the materials.
//
// A Math question has a sketch board for working it out (board.js, mathly's board): beside the
// question on a desktop screen, full screen on a phone.
import { el, run, toast } from './ui.js';
import { fmt } from './math.js';
import { rich, drawing, shuffled, fill, flagButton } from './learn-ui.js';
import { testScreens } from './testplan.js';
import { startTiming } from './timer.js';
import { loadBoard, isMath, attachBoard } from './board.js';
import { pathAskBar } from './path-ask.js';
import { loadPathFiles, uploadPathFiles, materialsPanel } from './path-files.js';

// 17 -> י״ז, for chapters and verses (up to 99).
export function hebrewNumber(n) {
  const letters = n === 15 ? 'טו' : n === 16 ? 'טז'
    : ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'][Math.floor(n / 10)] + ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'][n % 10];
  return letters.length === 1 ? `${letters}\u05F3` : `${letters[0]}\u05F4${letters[1]}`;
}

const STATE_ICON = { mastered: '\uD83D\uDC51', learning: '\u25D0', not_started: '\u25CB' };

// start (optional) opens a step straight away, from the learner's home (today.js):
// { go: 'skill', skill } | { go: 'review' } | { go: 'written', day } | { go: 'attempt', id }
// | { go: 'plan' } | { go: 'practice' | 'simulation', test }. Back from it leads to the map.
export function openPath(view, supabase, pathId, onBack, start = null) {
  const call = (name, args = {}) => supabase.rpc(name, { p_path: pathId, ...args });
  let drawSeq = 0; // a slower, older draw must not paint over a newer one

  function show(...nodes) {
    // mx-sheet: the screen the sketch board sits beside (board.css)
    view.replaceChildren(el('div', { class: 'learn mx-sheet', dir: 'rtl', lang: 'he' }, ...nodes));
    window.scrollTo(0, 0);
  }
  // Count the time spent on this path's screens, for the parents' school dashboard.
  startTiming(supabase, pathId, view);
  loadBoard(); // ready before the first Math question
  const backButton = (label, onClick) =>
    el('button', { type: 'button', class: 'secondary small back', onclick: onClick }, `\u2192 ${label}`);

  async function load(name, args) {
    const seq = ++drawSeq;
    show(el('p', { class: 'muted center' }, 'טוען…'));
    const data = await run(call(name, args));
    if (seq !== drawSeq) return null;
    if (!data) {
      show(backButton('חזרה לדף הבית', onBack),
        el('p', { class: 'empty' }, 'לא הצלחנו לטעון את מסלול הלמידה.'));
      return null;
    }
    return data;
  }

  // The sketch board's button for a Math question, at the top of its panel (board.js).
  // Call after show(): it needs the question on the page. A written question passes { math: true }
  // and submit (board.js) to hand the board in as its answer.
  function boardFor(question, key, panel, { math = false, submit = null, sendLabel = '' } = {}) {
    if (!math && !isMath(question)) return;
    const slot = el('div', { class: 'board-row' });
    panel.prepend(slot);
    attachBoard(view, slot, key, panel.querySelector('.qbody') || panel, { submit, sendLabel });
  }

  // ---- The map ---------------------------------------------------------------

  // Who is looking, for the materials' delete buttons (the database checks it again).
  let whoPromise = null;
  const whoAmI = () => (whoPromise ||= Promise.all([supabase.auth.getSession(), supabase.rpc('whoami')])
    .then(([s, w]) => ({ me: s.data?.session?.user?.id || null, isAdmin: !!w.data?.is_admin }))
    .catch(() => ({ me: null, isAdmin: false })));

  async function drawMap() {
    const seq = ++drawSeq;
    show(el('p', { class: 'muted center' }, 'טוען…'));
    // The test card and the materials are extra: if they can't load, the map still shows.
    const [mapRes, cardRes, filesRes, who] = await Promise.all([
      call('learn_map'), call('learn_test_card'), loadPathFiles(supabase, pathId), whoAmI()]);
    if (seq !== drawSeq) return;
    const map = mapRes.data;
    if (!map) {
      toast(mapRes.error?.message || 'Something went wrong', true);
      show(backButton('חזרה לדף הבית', onBack), el('p', { class: 'empty' }, 'לא הצלחנו לטעון את מסלול הלמידה.'));
      return;
    }
    const nextId = map.next?.id;
    // a lesson whose topics are all off the coming test (0056) has nothing to show until after it
    const lessons = map.lessons.filter((l) => l.skills.length).map((lesson) => {
      const hasNext = lesson.skills.some((s) => s.id === nextId);
      const done = lesson.total > 0 && lesson.mastered === lesson.total;
      return el('details', { class: 'lesson panel', open: hasNext },
        el('summary', {},
          el('span', { class: 'num' }, String(lesson.number)),
          el('span', { class: 'lname' }, lesson.name,
            lesson.when ? el('span', { class: 'when' }, lesson.when) : null),
          el('span', { class: 'count' + (done ? ' done' : '') }, `${lesson.mastered}/${lesson.total} \uD83D\uDC51`)),
        el('ul', { class: 'list' }, lesson.skills.map((s) => el('li', {
          class: 'item tap skill ' + s.state, tabindex: '0', role: 'button',
          onclick: () => drawSkill(s.id),
          onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); drawSkill(s.id); } },
        },
          el('span', { class: 'state', 'aria-hidden': 'true' }, STATE_ICON[s.state] || ''),
          el('div', { class: 'body' }, el('div', { class: 'title' }, s.name))))));
    });

    const extra = askParts(map, filesRes, who);
    show(
      backButton('חזרה לדף הבית', onBack),
      el('section', { class: 'panel' },
        el('h2', {}, map.path.name),
        el('p', { class: 'crowns' }, `\uD83D\uDC51 ${map.crowns} כתרים מתוך ${map.skills}`),
        el('p', { class: 'muted small' }, 'כתר מקבלים על 3 תשובות נכונות ברצף במיומנות.'),
        el('div', { class: 'actions col' },
          map.next ? el('button', { type: 'button', onclick: () => drawSkill(map.next.id) }, `להמשיך: ${map.next.name}`) : null,
          map.review_count
            ? el('button', { type: 'button', class: 'secondary', onclick: drawReview }, `חזרה על טעויות (${map.review_count})`)
            : null)),
      cardRes.data ? tests.card(cardRes.data) : null,
      ...lessons,
      ...extra);
    if (extra.length) view.firstElementChild?.classList.add('with-ask');
  }

  // The materials panel and the chat box (with its +), once 0047 has run.
  function askParts(map, filesRes, who) {
    if (!filesRes.ok) return [];
    const topics = new Map(map.lessons.flatMap((l) => l.skills.map((s) => [s.id, s.name])));
    const bar = pathAskBar({
      supabase, pathId, topics,
      onOpenTopic: (id) => drawSkill(id),
      onUpload: async (picked) => {
        const n = await uploadPathFiles(supabase, pathId, picked);
        if (n) {
          toast(n === 1 ? 'החומר נוסף. אפשר לשאול עליו בצ׳אט.' : `${n} חומרים נוספו. אפשר לשאול עליהם בצ׳אט.`);
          redrawKeepingScroll();
        }
      },
    });
    return [
      materialsPanel({
        supabase, files: filesRes.files, me: who.me, isAdmin: who.isAdmin,
        onAdd: () => bar.openAdd(), onChange: redrawKeepingScroll,
      }),
      bar,
    ];
  }

  async function redrawKeepingScroll() {
    const y = window.scrollY;
    await drawMap();
    window.scrollTo(0, y);
  }

  // ---- Practising one skill ------------------------------------------------------

  function runDots(run) {
    return el('span', { class: 'run', 'aria-label': `${run} מתוך 3 ברצף` },
      [0, 1, 2].map((i) => el('span', { class: 'dot' + (i < run ? ' on' : '') })));
  }
  function roundDots(round) {
    return el('div', { class: 'rounddots', 'aria-hidden': 'true' },
      Array.from({ length: round.total }, (_, i) => el('span', {
        class: 'dot' + (i < round.results.length ? (round.results[i] ? ' right' : ' wrong') : ''),
      })));
  }
  function mistakeBox(mistake, skillId) {
    if (!mistake) return el('p', { class: 'muted' }, 'נסו לחשוב שוב על הדרך.');
    return el('div', { class: 'mistake' },
      el('div', { class: 'mname' }, mistake.name),
      mistake.tip ? rich('div', 'tip', mistake.tip) : null,
      mistake.back && mistake.back !== skillId && mistake.back_name
        ? el('button', { type: 'button', class: 'secondary small', onclick: () => drawSkill(mistake.back) },
          `לתרגל: ${mistake.back_name}`)
        : null);
  }

  async function drawSkill(skillId, opener = 'learn_skill') {
    const data = await load(opener, { p_skill: skillId });
    if (!data) return;
    if (!data.question) return drawRoundResult(data.skill, data.round, data.state);
    drawQuestion(data.skill, data.question, data.round, data.run, data.state);
  }

  // A topic's study notes: the summary, then key terms, dates and people (History), or characters and
// key lines (Literature, the lines in free translation).
  function notesBox(notes, open) {
    const part = (title, rows) => (rows?.length
      ? el('div', { class: 'npart' }, el('h4', {}, title), el('ul', { class: 'nlist' }, rows))
      : null);
    return el('details', { class: 'notes', open },
      el('summary', {}, `\uD83D\uDCD6 סיכום הנושא${notes.pages ? ` \u00B7 עמ׳ ${notes.pages}` : ''}`),
      el('ul', { class: 'nsum' }, (notes.summary || []).map((p) => rich('li', '', p))),
      part('מושגים', (notes.terms || []).map((t) => el('li', {}, el('b', {}, t.term), ` \u2013 ${t.meaning}`))),
      part('תאריכים', (notes.dates || []).map((d) => el('li', {}, el('b', { dir: 'ltr' }, d.date), ` \u2013 ${d.event}`))),
      part('אישים', (notes.people || []).map((p) => el('li', {}, el('b', {}, p.name), ` \u2013 ${p.role}`))),
      part('דמויות', (notes.characters || []).map((c) => el('li', {}, el('b', {}, c.name), ` \u2013 ${c.role}`))),
      part('משפטים חשובים', (notes.lines || []).map((l) => el('li', {}, el('b', {}, l.who), `: \u201C${l.text}\u201D`))),
      notes.passages?.length ? versesBox(notes.passages) : null);
  }

  // A Bible topic's verses, with vowels and a plain explanation under each. passages: [[chapter, from, to]].
  // The text is a file of its own (kings2-verses.js), read only when the box is opened.
  function versesBox(passages) {
    const list = el('div', { class: 'verses' });
    const box = el('details', { class: 'versebox' }, el('summary', {}, '\uD83D\uDCDC הפסוקים עם ניקוד והסבר'), list);
    box.addEventListener('toggle', async () => {
      if (!box.open || list.childElementCount) return;
      try {
        const { VERSES } = await import('./kings2-verses.js');
        list.replaceChildren(...passages.flatMap(([chapter, from, to]) => [
          el('h4', {}, `פרק ${hebrewNumber(chapter)}`),
          ...Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => el('div', { class: 'verse' },
            el('p', { class: 'vtext' }, el('b', {}, `${hebrewNumber(n)} `), VERSES[chapter][n][0]),
            el('p', { class: 'muted small' }, VERSES[chapter][n][1])))]));
      } catch {
        list.replaceChildren(el('p', { class: 'muted small' }, 'לא הצלחנו לטעון את הפסוקים. סגרו ופתחו שוב.'));
        setTimeout(() => list.replaceChildren(), 4000);
      }
    });
    return box;
  }

  function skillHeader(skill, state, run, openNotes = false) {
    return [
      backButton('למפה', drawMap),
      el('section', { class: 'panel skill-head' },
        el('div', { class: 'muted small' }, `שיעור ${skill.lesson.number}: ${skill.lesson.name}`),
        el('h2', {}, skill.name),
        skill.notes ? notesBox(skill.notes, openNotes) : skill.description ? rich('p', 'muted', skill.description) : null,
        skill.written
          ? el('button', { type: 'button', class: 'secondary small', onclick: () => drawTopicWritten(skill) },
            `\u270D\uFE0F שאלות כתובות על הנושא (${skill.written})`)
          : null,
        state === 'mastered'
          ? el('p', { class: 'crowned' }, '\uD83D\uDC51 יש לך כתר במיומנות הזו')
          : el('p', { class: 'streak' }, 'רצף לכתר: ', runDots(run))),
    ];
  }

  // ---- A topic's written questions ---------------------------------------------------------

  const KIND = { explain: 'הסבירו', describe: 'תארו', example: 'הביאו דוגמה', source: 'שאלת מקור' };

  async function drawTopicWritten(skill) {
    const data = await load('learn_written_topic', { p_skill: skill.id });
    if (!data) return;
    const back = { label: 'לשאלות הכתובות', go: () => drawTopicWritten(skill) };
    show(
      backButton('לנושא', () => drawSkill(skill.id)),
      el('section', { class: 'panel' },
        el('h2', {}, `\u270D\uFE0F ${skill.name}`),
        el('p', { class: 'muted small' }, data.can_check
          ? 'שאלות כמו בבחינה. כתבו תשובה מלאה, והבינה המלאכותית בודקת ומסבירה מה חסר. אפשר לשלוח כל שאלה עד 10 פעמים.'
          : 'אפשר לענות על השאלות הכתובות אחרי שנקבע מבחן למסלול.'),
        el('ul', { class: 'list' }, data.items.map((w) => el('li', {
          class: 'item' + (data.can_check ? ' tap' : ''), tabindex: data.can_check ? '0' : null,
          role: data.can_check ? 'button' : null,
          onclick: data.can_check ? () => tests.openTopicWritten(w.key, back) : null,
          onkeydown: data.can_check ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); tests.openTopicWritten(w.key, back); } } : null,
        },
        el('span', { class: 'state', 'aria-hidden': 'true' }, w.state === 'checked' ? '\u2713' : '\u25CB'),
        el('div', { class: 'body' },
          el('div', { class: 'muted small' }, (w.has_source ? '\uD83D\uDCDC ' : '') + (KIND[w.kind] || 'שאלה כתובה'),
            w.state === 'checked' ? ` \u00B7 ציון ${w.grade ?? ''}` : ''),
          rich('div', 'title', w.question)))))));
  }

  function drawQuestion(skill, question, round, run, state) {
    const seq = drawSeq;
    const feedback = el('div', { class: 'feedback', 'aria-live': 'polite' });
    const buttons = shuffled(question.choices).map((c) => {
      const b = el('button', { type: 'button', class: 'choice' });
      b.innerHTML = fmt(c.text);
      b.addEventListener('click', () => answer(c.index, b));
      return b;
    });

    async function answer(index, button) {
      buttons.forEach((b) => { b.disabled = true; });
      const { data, error } = await call('learn_answer', { p_skill: skill.id, p_key: question.key, p_choice: index });
      if (seq !== drawSeq) return;
      if (error) {
        toast(error.message.includes('no longer on the screen') ? 'השאלה התחלפה, טוענים מחדש' : error.message, true);
        drawSkill(skill.id);
        return;
      }
      button.classList.add(data.correct ? 'right' : 'wrong');
      const goOn = data.next_question
        ? () => drawQuestion(skill, data.next_question, data.round, data.run, data.state)
        : () => drawRoundResult(skill, data.round, data.state);
      fill(feedback, 
        data.correct
          ? el('p', { class: 'verdict right' }, '\u2714 נכון!')
          : el('p', { class: 'verdict wrong' }, '\u2718 לא נכון'),
        data.mastered_now ? el('p', { class: 'crown-now' }, '\uD83D\uDC51 קיבלת כתר!') : null,
        data.correct ? null : mistakeBox(data.mistake, skill.id),
        data.correct ? null : el('p', { class: 'muted small' }, 'השאלה נוספה לרשימת החזרה.'),
        el('button', { type: 'button', onclick: goOn }, data.next_question ? 'לשאלה הבאה' : 'לסיכום הסבב'));
      const streak = view.querySelector('.streak');
      if (streak) streak.replaceChildren('רצף לכתר: ', runDots(data.run));
      if (data.state === 'mastered' && streak) streak.replaceWith(el('p', { class: 'crowned' }, '\uD83D\uDC51 יש לך כתר במיומנות הזו'));
      const dots = view.querySelector('.rounddots');
      if (dots) dots.replaceWith(roundDots(data.round));
      feedback.querySelector('button:last-child')?.focus();
    }

    const panel = el('section', { class: 'panel question' },
      el('div', { class: 'qhead' },
        el('span', { class: 'muted small' }, `שאלה ${round.answered + 1} מתוך ${round.total}`),
        roundDots(round),
        flagButton(call, supabase, question.key, { onDone: () => { if (seq === drawSeq) drawSkill(skill.id); } })),
      el('div', { class: 'qbody' }, rich('div', 'qtext', question.question), drawing(question)),
      el('div', { class: 'choices' }, buttons),
      feedback);
    show(...skillHeader(skill, state, run, state === 'not_started' && round.answered === 0), panel);
    boardFor(question, `practice:${question.key}`, panel);
  }

  function drawRoundResult(skill, round, state) {
    const result = round.result || { right: 0, total: round.total, missed: [] };
    // Where the day's task stands (0054), so one round isn't taken for the whole day.
    const dayLine = el('p', { class: 'msg center', role: 'status' });
    const seq = drawSeq;
    call('learn_test_card').then(({ data }) => {
      const step = data?.plan?.find((r) => r.day === data.today);
      if (seq !== drawSeq || !step || step.kind !== 'daily' || step.done) return;
      const rounds = Math.max(1, Math.round(step.need / 10));
      const done = Math.min(rounds, Math.floor(Math.min(step.answers, step.need) / 10));
      const left = [done < rounds ? `עוד ${rounds - done === 1 ? 'סבב אחד' : `${rounds - done} סבבים`}` : null,
        step.written_needed && step.written?.state !== 'checked' ? 'השאלה הכתובה' : null,
        step.quiz && !step.quiz_done ? 'המבחן הקצר' : null].filter(Boolean);
      if (left.length) dayLine.textContent = `משימת היום: עשיתם ${done} מתוך ${rounds} סבבים. נשאר: ${left.join(', ')}.`;
    }, () => {});
    show(
      ...skillHeader(skill, state, 0).slice(0, 1),
      el('section', { class: 'panel center' },
        el('h2', {}, skill.name),
        el('p', { class: 'score' }, `סיימת את הסבב: ${result.right} מתוך ${result.total} נכונות`),
        state === 'mastered' ? el('p', { class: 'crowned' }, '\uD83D\uDC51 יש לך כתר במיומנות הזו') : null,
        roundDots(round)),
      result.missed.length
        ? el('section', { class: 'panel' },
          el('h3', {}, 'על מה כדאי לחזור'),
          el('ul', { class: 'list' }, result.missed.map((m) => el('li', { class: 'item missed' },
            el('div', { class: 'body' },
              rich('div', 'qtext small', m.question),
              mistakeBox(m.mistake && { ...m.mistake, back: m.back?.id, back_name: m.back?.name }, skill.id))))))
        : null,
      el('div', { class: 'actions col' },
        el('button', { type: 'button', onclick: () => drawSkill(skill.id, 'learn_new_round') }, 'סבב חדש'),
        el('button', { type: 'button', class: 'secondary', onclick: drawMap }, 'חזרה למפה'),
        dayLine));
  }

  // ---- The review list (חזרה) -----------------------------------------------------

  async function drawReview() {
    const data = await load('learn_review');
    if (!data) return;
    const queue = data.groups.flatMap((g) => g.cards.map((card) => ({ card, skill: g.skill, lesson: g.lesson })));
    let count = data.count;

    function drawCard() {
      const seq = drawSeq;
      if (!queue.length) {
        show(backButton('למפה', drawMap),
          el('section', { class: 'panel center' },
            el('h2', {}, 'חזרה על טעויות'),
            el('p', {}, '\uD83C\uDF89 אין שאלות שמחכות לחזרה.'),
            el('button', { type: 'button', class: 'secondary', onclick: drawMap }, 'חזרה למפה')));
        return;
      }
      const { card, skill, lesson } = queue[0];
      const feedback = el('div', { class: 'feedback', 'aria-live': 'polite' });
      const buttons = shuffled(card.choices).map((c) => {
        const b = el('button', { type: 'button', class: 'choice' });
        b.innerHTML = fmt(c.text);
        b.addEventListener('click', async () => {
          buttons.forEach((x) => { x.disabled = true; });
          const { data: res, error } = await call('learn_review_answer', { p_key: card.key, p_choice: c.index });
          if (seq !== drawSeq) return;
          if (error) { toast(error.message, true); queue.shift(); drawCard(); return; }
          b.classList.add(res.correct ? 'right' : 'wrong');
          count = res.count;
          queue.shift();
          if (!res.correct) queue.push({ card, skill, lesson }); // it stays on the list; try it again later
          fill(feedback, 
            res.correct
              ? el('p', { class: 'verdict right' }, '\u2714 נכון! השאלה ירדה מהרשימה.')
              : el('p', { class: 'verdict wrong' }, '\u2718 לא נכון'),
            res.correct ? null : mistakeBox(res.mistake, skill.id),
            el('button', { type: 'button', onclick: drawCard }, queue.length ? 'לשאלה הבאה' : 'סיום'));
        });
        return b;
      });
      const panel = el('section', { class: 'panel question' },
        el('div', { class: 'qhead' },
          el('span', { class: 'muted small' }, `חזרה על טעויות \u00B7 ${count} שאלות ברשימה`),
          flagButton(call, supabase, card.key, { onDone: () => {
            if (seq !== drawSeq) return;
            for (let i = queue.length - 1; i >= 0; i -= 1) if (queue[i].card.key === card.key) queue.splice(i, 1);
            count = Math.max(0, count - 1);
            drawCard();
          } })),
        el('div', { class: 'muted small' }, `${lesson.name} \u00B7 ${skill.name}`),
        el('div', { class: 'qbody' }, rich('div', 'qtext', card.question), drawing(card)),
        el('div', { class: 'choices' }, buttons),
        feedback);
      show(backButton('למפה', drawMap), panel);
      boardFor(card, `review:${card.key}`, panel);
    }
    drawCard();
  }

  const tests = testScreens({ view, call, show, load, backButton, pathId, bump: () => ++drawSeq, current: () => drawSeq,
                               drawMap, drawSkill, mistakeBox, supabase, boardFor });

  function jump(s) {
    if (s.go === 'skill' && s.skill) return drawSkill(s.skill);
    if (s.go === 'review') return drawReview();
    if (s.go === 'written' && s.day) return tests.openWritten(s.day);
    if (s.go === 'attempt' && s.id) return tests.openAttempt(s.id);
    if (s.go === 'plan') return tests.drawPlan();
    if ((s.go === 'practice' || s.go === 'simulation') && s.test) return tests.goStep(s.test, { kind: s.go });
    return drawMap();
  }
  if (start) jump(start); else drawMap();
}

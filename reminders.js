// Reminders (supabase/migrations/0022, supabase/functions/send-reminders).
//
// - The admin: in People, each person's sheet has a "תזכורות" section. A reminder has a time
//   (Israel time), the days of the week, a message, and which of the person's activities it is
//   about (or all of them). It can add a line on what is left today in those activities.
// - The person: "היום שלי" shows their reminders and a switch that turns them on for this phone.
// A notification opens the app at "היום שלי".
import { el, toast } from './ui.js';
import { pushSupport, remindersAreOn, turnRemindersOn, turnRemindersOff } from './push.js';

const DAY = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'ש׳']; // 0 = Sunday
const WEEKDAYS = [0, 1, 2, 3, 4];

export function daysText(days) {
  const d = [...new Set(days || [])].map(Number).sort((a, b) => a - b);
  if (d.length === 7) return 'כל יום';
  if (d.join() === WEEKDAYS.join()) return 'א׳–ה׳';
  if (d.join() === '0,1,2,3,4,5') return 'א׳–ו׳';
  return d.map((x) => DAY[x]).join(' ');
}

const hhmm = (t) => String(t || '').slice(0, 5);

// Hebrew messages for the error texts the database sends (0022).
function errorText(error) {
  const m = error?.message || '';
  if (/pick at least one day/.test(m)) return 'צריך לבחור לפחות יום אחד';
  if (/pick a time/.test(m)) return 'צריך לבחור שעה';
  if (/message/.test(m)) return 'צריך לכתוב את תוכן ההודעה';
  if (/approved people/.test(m)) return 'אפשר להגדיר תזכורות רק לאנשים שאושרו';
  if (/reminder_save|reminder_delete|does not exist|schema cache/.test(m)) return 'התזכורות עוד לא הותקנו במסד הנתונים (0022_reminders.sql)';
  return m || 'משהו השתבש. אפשר לנסות שוב.';
}

// ---- The admin ------------------------------------------------------------

// The "תזכורות" section of a person's sheet. activities: all activities; isOn(activityId): is
// this person on it. Draws itself and reloads after every change.
export function remindersSection(supabase, member, activities, isOn) {
  const wrap = el('section', { class: 'rem', dir: 'rtl', lang: 'he' }, el('p', { class: 'muted small' }, 'טוען תזכורות…'));
  const name = member.full_name || member.email;
  const theirs = activities.filter((a) => isOn(a.id));

  async function load() {
    const [rs, ras, sends, phones] = await Promise.all([
      supabase.from('reminders').select('id, at_time, days, message, with_summary, active')
        .eq('user_id', member.user_id).order('at_time'),
      supabase.from('reminder_activities').select('reminder_id, activity_id'),
      supabase.from('reminder_sends').select('reminder_id, local_date, phones, delivered')
        .order('local_date', { ascending: false }).limit(200),
      supabase.rpc('reminder_phone_count', { p_user: member.user_id }),
    ]);
    if (rs.error) {
      wrap.replaceChildren(el('h3', {}, 'תזכורות'), el('p', { class: 'msg' }, errorText(rs.error)));
      return;
    }
    const acts = new Map();
    for (const r of ras.data || []) acts.set(r.reminder_id, [...(acts.get(r.reminder_id) || []), r.activity_id]);
    const last = new Map();
    for (const s of sends.data || []) if (!last.has(s.reminder_id)) last.set(s.reminder_id, s);
    drawList((rs.data || []).map((r) => ({ ...r, activity_ids: acts.get(r.id) || [], last: last.get(r.id) })),
      phones.error ? null : phones.data);
  }

  const actName = (id) => activities.find((a) => a.id === id)?.name || 'פעילות שנמחקה';

  function drawList(list, phones) {
    const add = el('button', { type: 'button', class: 'secondary small', onclick: () => drawForm(null) }, '＋ תזכורת חדשה');
    const phonesLine = phones == null ? null
      : phones === 0
        ? el('p', { class: 'muted small' }, `\uD83D\uDCF5 עוד אין טלפון של ${name} שמקבל התראות. אפשר להפעיל ב"היום שלי" בטלפון שלהם (באייפון: מהאפליקציה שבמסך הבית).`)
        : el('p', { class: 'muted small' }, `\uD83D\uDCF1 ${phones === 1 ? 'טלפון אחד יקבל' : `${phones} טלפונים יקבלו`} את התזכורות.`);
    wrap.replaceChildren(
      el('h3', {}, 'תזכורות'),
      list.length
        ? el('ul', { class: 'rem-list' }, list.map((r) => el('li', { class: 'rem-item' + (r.active ? '' : ' off') },
          el('div', { class: 'rem-when' }, `${hhmm(r.at_time)} \u00B7 ${daysText(r.days)}`, r.active ? '' : ' \u00B7 מושהית'),
          el('div', { class: 'rem-msg', dir: 'auto' }, r.message),
          el('div', { class: 'muted small' },
            r.activity_ids.length ? r.activity_ids.map(actName).join(', ') : 'כל הפעילויות',
            r.with_summary ? ' \u00B7 עם מה שנשאר להיום' : '',
            r.last ? ` \u00B7 נשלחה ${r.last.local_date.split('-').reverse().slice(0, 2).map(Number).join('.')}${r.last.phones != null ? ` (${r.last.delivered ?? 0}/${r.last.phones})` : ''}` : ''),
          el('div', { class: 'rem-btns' },
            el('button', { type: 'button', class: 'secondary small', onclick: () => drawForm(r) }, 'לערוך'),
            el('button', { type: 'button', class: 'bad small', onclick: (e) => remove(r, e.currentTarget) }, 'למחוק')))))
        : el('p', { class: 'empty' }, 'אין תזכורות עדיין.'),
      phonesLine,
      add);
  }

  async function remove(r, button) {
    if (!window.confirm(`למחוק את התזכורת של ${hhmm(r.at_time)}?`)) return;
    button.disabled = true;
    const { error } = await supabase.rpc('reminder_delete', { p_id: r.id });
    if (error) { button.disabled = false; toast(errorText(error), true); return; }
    toast('התזכורת נמחקה');
    load();
  }

  function drawForm(r) {
    const days = new Set(r ? r.days.map(Number) : WEEKDAYS);
    const time = el('input', { type: 'time', id: 'rem-time', value: r ? hhmm(r.at_time) : '17:00', required: true, step: '60' });
    const message = el('textarea', { id: 'rem-msg', maxlength: '300', required: true, dir: 'auto', placeholder: 'למשל: הגיע הזמן לתרגל! 💪' });
    message.value = r ? r.message : '';
    const summary = el('input', { type: 'checkbox' });
    summary.checked = r ? r.with_summary : true;
    const active = el('input', { type: 'checkbox' });
    active.checked = r ? r.active : true;

    const dayBtns = DAY.map((label, i) => el('button', {
      type: 'button', class: 'rem-day', 'aria-pressed': String(days.has(i)), 'aria-label': `יום ${label}`,
      onclick: (e) => { if (days.has(i)) days.delete(i); else days.add(i); e.currentTarget.setAttribute('aria-pressed', String(days.has(i))); },
    }, label));
    const setDays = (list) => { days.clear(); list.forEach((d) => days.add(d)); dayBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(days.has(i)))); };

    // Which activities: all, or some of the ones this person is on (plus any already picked).
    const picked = new Set(r ? r.activity_ids : []);
    const choices = [...theirs, ...activities.filter((a) => picked.has(a.id) && !isOn(a.id))];
    let all = picked.size === 0;
    const allBtn = el('button', { type: 'button', role: 'radio' }, 'כל הפעילויות');
    const someBtn = el('button', { type: 'button', role: 'radio', disabled: !choices.length }, 'פעילויות מסוימות');
    const boxes = el('div', { class: 'rem-acts' }, choices.map((a) => {
      const box = el('input', { type: 'checkbox' });
      box.checked = picked.has(a.id);
      box.addEventListener('change', () => { if (box.checked) picked.add(a.id); else picked.delete(a.id); });
      return el('label', { class: 'check' }, box, el('span', { dir: 'auto' }, a.name));
    }));
    const drawWhich = () => {
      allBtn.setAttribute('aria-checked', String(all));
      someBtn.setAttribute('aria-checked', String(!all));
      boxes.hidden = all;
    };
    allBtn.addEventListener('click', () => { all = true; drawWhich(); });
    someBtn.addEventListener('click', () => { all = false; drawWhich(); });
    drawWhich();

    const save = el('button', { type: 'submit', class: 'ok' }, r ? 'לשמור' : 'להוסיף תזכורת');
    const form = el('form', {
      class: 'rem-form',
      onsubmit: async (e) => {
        e.preventDefault();
        if (!days.size) { toast('צריך לבחור לפחות יום אחד', true); return; }
        if (!all && !picked.size) { toast('צריך לסמן לפחות פעילות אחת, או לבחור "כל הפעילויות"', true); return; }
        save.disabled = true;
        const { error } = await supabase.rpc('reminder_save', {
          p_id: r ? r.id : null, p_user: member.user_id, p_time: time.value, p_days: [...days].sort(),
          p_message: message.value, p_activities: all ? [] : [...picked],
          p_with_summary: summary.checked, p_active: active.checked,
        });
        save.disabled = false;
        if (error) { toast(errorText(error), true); return; }
        toast(r ? 'התזכורת נשמרה' : 'התזכורת נוספה');
        load();
      },
    },
    el('h3', {}, r ? 'עריכת תזכורת' : `תזכורת חדשה ל${name}`),
    el('label', { class: 'field', for: 'rem-time' }, 'שעה (שעון ישראל)'), time,
    el('label', { class: 'field' }, 'ימים'),
    el('div', { class: 'rem-days' }, dayBtns),
    el('div', { class: 'rem-quick' },
      el('button', { type: 'button', class: 'linkish small', onclick: () => setDays([0, 1, 2, 3, 4, 5, 6]) }, 'כל יום'),
      el('button', { type: 'button', class: 'linkish small', onclick: () => setDays(WEEKDAYS) }, 'א׳–ה׳'),
      el('button', { type: 'button', class: 'linkish small', onclick: () => setDays([5, 6]) }, 'סוף שבוע')),
    el('label', { class: 'field', for: 'rem-msg' }, 'תוכן ההודעה'), message,
    el('label', { class: 'field' }, 'על אילו פעילויות'),
    el('div', { class: 'segmented', role: 'radiogroup', 'aria-label': 'על אילו פעילויות' }, allBtn, someBtn),
    boxes,
    el('label', { class: 'check' }, summary, el('span', {}, 'להוסיף להודעה מה נשאר להיום בפעילויות האלה')),
    r ? el('label', { class: 'check' }, active, el('span', {}, 'התזכורת פעילה')) : null,
    el('p', { class: 'muted small' }, 'התזכורת יכולה להגיע עד כ־10 דקות אחרי השעה. לחיצה עליה פותחת את "היום שלי".'),
    el('div', { class: 'rem-btns' }, save,
      el('button', { type: 'button', class: 'secondary', onclick: () => load() }, 'ביטול')));
    wrap.replaceChildren(form);
    message.focus();
  }

  load();
  return wrap;
}

// ---- The person -------------------------------------------------------------

// Why this phone can't get notifications yet, and what to do (pushSupport().why). Also used by the
// parents' morning snapshot card (snapshot-card.js).
export const PUSH_HELP = {
  'ios-install': 'כדי לקבל התראות באייפון: לשתף ← "הוספה למסך הבית", לפתוח את flawless משם ולהפעיל כאן. צריך iOS 16.4 ומעלה.',
  'ios-old': 'התראות באייפון צריכות iOS 16.4 ומעלה. אחרי העדכון, לפתוח את flawless ממסך הבית.',
  blocked: 'ההתראות של flawless חסומות בטלפון הזה. אפשר להתיר אותן בהגדרות האתר בדפדפן (או בהגדרות הטלפון) ולחזור לכאן.',
  unsupported: 'הדפדפן הזה לא יכול להציג התראות. באנדרואיד: Chrome. באייפון: האפליקציה ממסך הבית.',
};

// "Your reminders" and the switch for this phone. Shows nothing when the admin set none.
export function myRemindersCard(supabase) {
  const card = el('section', { class: 'panel rem rem-mine', dir: 'rtl', lang: 'he', hidden: true });

  supabase.rpc('my_reminders').then(async ({ data, error }) => {
    if (error || !Array.isArray(data) || !data.length) return;
    const list = el('ul', { class: 'rem-list' }, data.map((r) => el('li', { class: 'rem-item' },
      el('div', { class: 'rem-when' }, `${r.at_time} \u00B7 ${daysText(r.days)}`),
      el('div', { class: 'rem-msg', dir: 'auto' }, r.message))));
    const bar = el('div', { class: 'rem-switch' });
    card.replaceChildren(el('h2', {}, '\uD83D\uDD14 התזכורות שלי'), list, bar);
    card.hidden = false;

    async function drawSwitch(state) {
      const support = pushSupport();
      if (!support.ok) {
        bar.replaceChildren(el('p', { class: 'muted small' }, PUSH_HELP[support.why]));
        return;
      }
      const on = state ?? await remindersAreOn(supabase).catch(() => false);
      const btn = el('button', {
        type: 'button', class: on ? 'secondary small' : 'small',
        onclick: async () => {
          btn.disabled = true;
          try {
            if (on) { await turnRemindersOff(supabase); toast('התזכורות כבויות בטלפון הזה'); drawSwitch(false); }
            else { await turnRemindersOn(supabase); toast('התזכורות מופעלות בטלפון הזה'); drawSwitch(true); }
          } catch (e) {
            btn.disabled = false;
            if (e?.message === 'blocked') { drawSwitch(); return; }
            toast(e?.message === 'not-allowed' ? 'ההתראות לא אושרו' : 'לא הצלחנו לשנות. אפשר לנסות שוב.', true);
          }
        },
      }, on ? 'התזכורות מופעלות בטלפון הזה \u00B7 לכבות' : 'להפעיל תזכורות בטלפון הזה');
      bar.replaceChildren(btn);
    }
    drawSwitch();
  });
  return card;
}

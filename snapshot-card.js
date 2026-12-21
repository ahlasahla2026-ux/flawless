// The parents' morning snapshot (supabase/migrations/0035, supabase/functions/send-reminders/snapshot.ts):
// a card at the top of the Parent tab that says what comes each morning at 07:00, turns
// notifications on for this phone (the same switch as reminders), and sends one now to try it.
import { el, toast } from './ui.js';
import { pushSupport, remindersAreOn, turnRemindersOn, turnRemindersOff } from './push.js';
import { PUSH_HELP } from './reminders.js';

// What the edge function's answer to "send me one now" means, in a few Hebrew words.
export function testResultText(res) {
  if (!res || res.error === 'sign-in') return 'צריך להתחבר מחדש ולנסות שוב.';
  if (res.error === 'wait') return 'אפשר לשלוח שוב בעוד דקה.';
  if (res.error) return 'משהו השתבש. אפשר לנסות שוב.';
  if (!res.text) return 'עוד אין ילד לדווח עליו.';
  if (!res.phones) return 'אין טלפון שההתראות מופעלות בו, אז לא נשלח כלום. זה מה שהיה נשלח:';
  if (!res.delivered) return 'שירות ההתראות לא קיבל את ההודעה. זה מה שהיה נשלח:';
  return res.delivered === 1 ? 'נשלח לטלפון אחד. זה מה שנשלח:' : `נשלח ל-${res.delivered} טלפונים. זה מה שנשלח:`;
}

async function sendTest(supabase) {
  try {
    const { data, error } = await supabase.functions.invoke('send-reminders', { body: { snapshot_test: true } });
    if (!error) return data;
    const status = error.context?.status;
    if (status === 429) return { error: 'wait' };
    if (status === 401) return { error: 'sign-in' };
    return { error: 'failed' };
  } catch {
    return { error: 'failed' };
  }
}

export function parentSnapshotCard(supabase) {
  const bar = el('div', { class: 'rem-switch' });
  const result = el('div', { class: 'snap-result', hidden: true });
  const card = el('section', { class: 'panel rem snap', dir: 'rtl', lang: 'he' },
    el('h2', {}, '\u2600\uFE0F תמונת מצב בכל בוקר'),
    el('p', { class: 'muted small', style: 'margin-top:-6px' },
      'כל בוקר ב-7:00 מגיעה לטלפון התראה עם מצב הילדים: כמה תרגלו אתמול, מה בתוכנית היום, מתי המבחן הבא ומה המוכנות. לחיצה עליה פותחת את המסך הזה.'),
    bar, result);

  const tryBtn = () => el('button', {
    type: 'button', class: 'secondary small',
    onclick: async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = 'שולח\u2026';
      const res = await sendTest(supabase);
      btn.disabled = false;
      btn.textContent = 'לשלוח לי אחת עכשיו';
      const preview = res?.text ? el('div', { class: 'snap-preview', dir: 'rtl' },
        el('div', { class: 'snap-title' }, res.text.title), el('div', { class: 'snap-body' }, res.text.body)) : '';
      result.replaceChildren(el('p', { class: 'small' }, testResultText(res)), preview);
      result.hidden = false;
    },
  }, 'לשלוח לי אחת עכשיו');

  async function drawSwitch(state) {
    const support = pushSupport();
    if (!support.ok) {
      bar.replaceChildren(el('p', { class: 'muted small' }, PUSH_HELP[support.why]), tryBtn());
      return;
    }
    const on = state ?? await remindersAreOn(supabase).catch(() => false);
    const btn = el('button', {
      type: 'button', class: on ? 'secondary small' : 'small',
      onclick: async () => {
        btn.disabled = true;
        try {
          if (on) { await turnRemindersOff(supabase); toast('ההתראות כבויות בטלפון הזה'); drawSwitch(false); }
          else { await turnRemindersOn(supabase); toast('ההתראות מופעלות בטלפון הזה'); drawSwitch(true); }
        } catch (err) {
          btn.disabled = false;
          if (err?.message === 'blocked') { drawSwitch(); return; }
          toast(err?.message === 'not-allowed' ? 'ההתראות לא אושרו' : 'לא הצלחנו לשנות. אפשר לנסות שוב.', true);
        }
      },
    }, on ? 'ההתראות מופעלות בטלפון הזה \u00B7 לכבות' : 'להפעיל התראות בטלפון הזה');
    bar.replaceChildren(btn, tryBtn());
  }
  drawSwitch();
  return card;
}

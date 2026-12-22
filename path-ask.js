// "שאלו על החומר": a chat box at the bottom of a learning path's page, like the trip's
// (trip-ask.js), for everyone on the path: students, parents and the admin (0047). A question
// goes to the edge function path-ask, which answers from this path's topics, study notes and the
// materials added to it (supabase/functions/path-ask). The + on the side adds photos, camera
// shots or PDFs to the path's materials (path-files.js).
//
// The conversation lives on this page while it is open (kept when the page is drawn again, gone
// on reload); the server keeps no questions or answers.
import { el } from './ui.js';
import { attachInputs } from './trip-files.js';

const chats = new Map();   // path id -> { turns: [{ role, text, topic_ids }], open, left }
const HISTORY = 6;         // earlier turns sent along, for follow-up questions

export const ADD_WORDS = {
  title: 'להוסיף חומר', cancel: 'ביטול', photos: 'תמונות', camera: 'מצלמה', files: 'קבצים (PDF או תמונות)', dir: 'rtl',
};

function chatOf(pathId) {
  if (!chats.has(pathId)) chats.set(pathId, { turns: [], open: true, left: null });
  return chats.get(pathId);
}

// The answer, or the server's own words when it said no.
async function ask(supabase, body) {
  const { data, error } = await supabase.functions.invoke('path-ask', { body });
  if (!error) return data;
  let info = { error: 'failed', message: 'לא הגיעה תשובה. כדאי לבדוק את החיבור ולנסות שוב.' };
  try {
    const res = await error.context?.json?.();
    if (res && typeof res.error === 'string') info = { error: res.error, message: String(res.message || info.message) };
  } catch { /* not JSON */ }
  throw Object.assign(new Error(info.message), { code: info.error });
}

// ctx: { supabase, pathId, topics: Map(id -> name), onOpenTopic(id), onUpload(files) -> Promise<void> }.
// Returns the bar (fixed at the bottom of the screen).
export function pathAskBar(ctx) {
  const { supabase, pathId } = ctx;
  const chat = chatOf(pathId);
  const topics = ctx.topics || new Map();

  const log = el('div', { class: 'ask-turns', 'aria-live': 'polite' });
  const panel = el('div', { class: 'ask-log' },
    el('div', { class: 'ask-head' },
      el('span', {}, '\uD83D\uDCAC שאלו על החומר'),
      el('button', {
        type: 'button', class: 'secondary small', 'aria-label': 'להסתיר את התשובות',
        onclick: () => { chat.open = false; drawLog(); },
      }, 'הסתרה'),
      el('button', {
        type: 'button', class: 'secondary small', 'aria-label': 'להתחיל מחדש',
        onclick: () => { chat.turns = []; drawLog(); },
      }, 'ניקוי')),
    log);

  const input = el('input', {
    type: 'text', class: 'ask-input', maxlength: '500', enterkeyhint: 'send', autocomplete: 'off', dir: 'auto',
    placeholder: 'שאלו על החומר\u2026', 'aria-label': 'שאלו על החומר',
    onfocus: () => { if (!chat.open && chat.turns.length) { chat.open = true; drawLog(); } },
  });
  const send = el('button', { type: 'submit', class: 'ask-send', 'aria-label': 'שליחה' }, '\u2191');
  const add = el('button', { type: 'button', class: 'secondary ask-add', 'aria-label': 'להוסיף חומר: תמונות, מצלמה או קבצים' }, '+');
  const picker = attachInputs(async (picked) => {
    add.disabled = true;
    add.textContent = '\u2026';
    try { await ctx.onUpload(picked); } finally { add.disabled = false; add.textContent = '+'; }
  }, ADD_WORDS);
  add.addEventListener('click', () => picker.open());

  function bubble(t) {
    if (t.role === 'user') return el('div', { class: 'ask-q', dir: 'auto' }, t.text);
    const chips = (t.topic_ids || []).filter((id) => topics.has(id)).map((id) => el('button', {
      type: 'button', class: 'tchip ask-item', onclick: () => ctx.onOpenTopic?.(id),
    }, `\uD83C\uDFAF ${topics.get(id)}`));
    return el('div', { class: `ask-a${t.error ? ' ask-err' : ''}${t.wait ? ' ask-wait' : ''}`, dir: 'auto' },
      el('div', { class: 'ask-text' }, t.text),
      chips.length ? el('div', { class: 'ask-items' }, ...chips) : null);
  }

  function drawLog() {
    const show = chat.open && chat.turns.length > 0;
    panel.hidden = !show;
    const fewLeft = chat.left !== null && chat.left <= 5 && chat.turns.length > 0;
    log.replaceChildren(...chat.turns.map(bubble), ...(fewLeft
      ? [el('p', { class: 'ask-left muted' }, chat.left === 0 ? 'לא נשארו היום שאלות במסלול הזה.'
        : chat.left === 1 ? 'נשארה היום שאלה אחת במסלול הזה.' : `נשארו היום ${chat.left} שאלות במסלול הזה.`)]
      : []));
    if (show) log.scrollTop = log.scrollHeight;
  }

  async function onSubmit(e) {
    e.preventDefault();
    const question = input.value.trim();
    if (!question || send.disabled) return;
    const history = chat.turns.filter((t) => !t.error && !t.wait)
      .map((t) => ({ role: t.role, text: t.text })).slice(-HISTORY);
    chat.turns.push({ role: 'user', text: question });
    const waiting = { role: 'assistant', text: 'מחפשים בחומר\u2026', wait: true };
    chat.turns.push(waiting);
    chat.open = true;
    input.value = '';
    send.disabled = true;
    drawLog();
    try {
      const out = await ask(supabase, {
        path_id: pathId, question, history,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      Object.assign(waiting, { text: out.answer, topic_ids: out.topic_ids || [], wait: false });
      if (typeof out.left === 'number') chat.left = out.left;
    } catch (err) {
      Object.assign(waiting, { text: err.message, wait: false, error: true });
      if (err.code === 'limit') chat.left = 0;
      if (!input.value) input.value = question;
    } finally {
      send.disabled = false;
      drawLog();
    }
  }

  drawLog();
  const root = el('div', { class: 'ask path-ask', dir: 'rtl', lang: 'he' },
    panel,
    el('form', { class: 'ask-bar', onsubmit: onSubmit }, add, input, send),
    picker.inputs);
  // The materials panel's own "+ להוסיף חומר" opens the same menu.
  root.openAdd = () => picker.open();
  return root;
}

// For tests.
export const _chats = chats;

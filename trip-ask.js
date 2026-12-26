// "Ask about the trip": a chat box at the bottom of the trip screen, for the trip's
// planners (0029). A question goes to the edge function trip-ask, which answers from
// this trip's plan and confirmations only (supabase/functions/trip-ask). The + on the
// left adds photos, camera shots or files to the trip, like a chat's attach button.
//
// The conversation lives on this page while it is open (kept across redraws of the trip,
// gone on reload); the server keeps no questions or answers.
import { el } from './ui.js';
import { attachInputs } from './trip-files.js';

const chats = new Map();   // trip id -> { turns: [{ role, text, item_ids }], open, left }
const HISTORY = 6;         // earlier turns sent along, for follow-up questions

function chatOf(tripId) {
  if (!chats.has(tripId)) chats.set(tripId, { turns: [], open: true, left: null });
  return chats.get(tripId);
}

// The answer's message, or the server's own words when it said no.
async function ask(supabase, body) {
  const { data, error } = await supabase.functions.invoke('trip-ask', { body });
  if (!error) return data;
  let info = { error: 'failed', message: 'No answer came back. Check the connection and try again.' };
  try {
    const res = await error.context?.json?.();
    if (res && typeof res.error === 'string') info = { error: res.error, message: String(res.message || info.message) };
  } catch { /* not JSON */ }
  throw Object.assign(new Error(info.message), { code: info.error });
}

// ctx: { supabase, trip, items, onOpenItem(item), onUpload(files) -> Promise<void>,
//        onTodosAdded(), onShowTodos() }: the chat can add to the trip's to-do list.
// Returns the bar (fixed at the bottom of the screen).
export function askBar(ctx) {
  const { supabase, trip } = ctx;
  const chat = chatOf(trip.id);
  const titleOf = (id) => (ctx.items || []).find((i) => i.id === id);

  const log = el('div', { class: 'ask-turns', 'aria-live': 'polite' });
  const panel = el('div', { class: 'ask-log' },
    el('div', { class: 'ask-head' },
      el('span', {}, '\uD83D\uDCAC Ask about the trip'),
      el('button', {
        type: 'button', class: 'secondary small', 'aria-label': 'Hide the answers',
        onclick: () => { chat.open = false; drawLog(); },
      }, 'Hide'),
      el('button', {
        type: 'button', class: 'secondary small', 'aria-label': 'Start over',
        onclick: () => { chat.turns = []; drawLog(); },
      }, 'Clear')),
    log);

  // A box that wraps long text and grows as you type, up to about five lines, like a
  // messaging app. On a phone, Enter is a new line and the ↑ button sends; with a
  // keyboard, Enter sends and Shift+Enter is a new line.
  const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const input = el('textarea', {
    class: 'ask-input', maxlength: '1500', enterkeyhint: touch ? 'enter' : 'send', autocomplete: 'off',
    dir: 'auto', rows: 1, placeholder: 'Ask about the trip\u2026', 'aria-label': 'Ask about the trip',
    onfocus: () => { if (!chat.open && chat.turns.length) { chat.open = true; drawLog(); } },
    oninput: () => fit(),
    onkeydown: (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !touch) { e.preventDefault(); form.requestSubmit(); }
    },
  });
  const fit = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 132)}px`; };
  const send = el('button', { type: 'submit', class: 'ask-send', 'aria-label': 'Send' }, '\u2191');
  const add = el('button', { type: 'button', class: 'secondary ask-add', 'aria-label': 'Add photos, camera or files to the trip' }, '+');
  const picker = attachInputs(async (picked) => {
    add.disabled = true;
    add.textContent = '\u2026';
    try { await ctx.onUpload(picked); } finally { add.disabled = false; add.textContent = '+'; }
  });
  add.addEventListener('click', () => picker.open());

  function bubble(t) {
    if (t.role === 'user') return el('div', { class: 'ask-q', dir: 'auto' }, t.text);
    const chips = (t.item_ids || []).map(titleOf).filter(Boolean).map((i) => el('button', {
      type: 'button', class: 'tchip ask-item', onclick: () => ctx.onOpenItem(i),
    }, `${i.day ? `${i.day.slice(8)}/${i.day.slice(5, 7)} \u00b7 ` : ''}${i.title}`));
    const added = (t.added || []).map((a) => el('button', {
      type: 'button', class: 'tchip ask-todo', disabled: !ctx.onShowTodos,
      onclick: () => ctx.onShowTodos?.(),
    }, `\u2705 ${a.title}`));
    return el('div', { class: `ask-a${t.error ? ' ask-err' : ''}${t.wait ? ' ask-wait' : ''}`, dir: 'auto' },
      el('div', { class: 'ask-text' }, t.text),
      chips.length ? el('div', { class: 'ask-items' }, ...chips) : null,
      added.length ? el('div', { class: 'ask-items' },
        el('span', { class: 'ask-added' }, 'Added to the to-do list:'), ...added) : null,
      t.changes?.length && ctx.onApplyChange ? changesBox(t) : null);
  }

  // The plan changes the chat suggests. Nothing changes until the planner taps Approve: then the
  // page writes it, as them. Each can be approved or skipped on its own.
  function changesBox(t) {
    const rows = t.changes.map((c) => {
      const what = describe(c);
      const status = c.state === 'done' ? el('span', { class: 'ask-ch-state ok' }, '\u2713 Done')
        : c.state === 'skipped' ? el('span', { class: 'ask-ch-state' }, 'Skipped')
          : c.state === 'busy' ? el('span', { class: 'ask-ch-state' }, 'Saving\u2026')
            : el('span', { class: 'ask-ch-btns' },
              el('button', { type: 'button', class: 'small ask-ch-ok', onclick: () => apply(t, [c]) },
                c.state === 'failed' ? 'Try again' : 'Approve'),
              el('button', { type: 'button', class: 'secondary small ask-ch-skip', onclick: () => { c.state = 'skipped'; drawLog(); } }, 'Skip'));
      return el('li', { class: `ask-ch ask-ch-${c.action}${c.state ? ` is-${c.state}` : ''}`, dir: 'ltr' },
        el('span', { class: 'ask-ch-what' }, el('b', {}, what.verb), ' ', what.text), status);
    });
    const open = t.changes.filter((c) => !c.state || c.state === 'failed');
    return el('div', { class: 'ask-changes' },
      el('div', { class: 'ask-ch-head' }, t.changes.length === 1 ? 'Suggested change' : 'Suggested changes'),
      el('ul', {}, ...rows),
      open.length > 1 ? el('button', { type: 'button', class: 'small ask-ch-all', onclick: () => apply(t, open) },
        `Approve all ${open.length}`) : null);
  }

  // One line per change, in plain words.
  function describe(c) {
    const item = titleOf(c.item_id);
    const name = item ? `\u201c${item.title}\u201d` : 'an item';
    const when = (day, at) => [day ? `${day.slice(8)}/${day.slice(5, 7)}` : '', at ? at.slice(0, 5) : ''].filter(Boolean).join(' ');
    const itemWhen = item ? when(item.day, item.at) : '';
    if (c.action === 'remove') return { verb: 'Remove', text: `${name}${itemWhen ? ` (${itemWhen})` : ''}` };
    const parts = [];
    if (c.title) parts.push(`\u201c${c.title}\u201d`);
    if (c.place) parts.push(`\uD83D\uDCCD ${c.place}`);
    const w = when(c.day, c.at);
    if (w) parts.push(c.day ? `on ${w}` : `at ${w}`);
    if (c.notes === '-') parts.push('notes cleared');
    else if (c.notes) parts.push(`note: ${c.notes}`);
    if (c.action === 'add') return { verb: 'Add', text: parts.join(', ') };
    return { verb: 'Change', text: `${name}${itemWhen ? ` (${itemWhen})` : ''} \u2192 ${parts.join(', ')}` };
  }

  async function apply(t, list) {
    list.forEach((c) => { c.state = 'busy'; });
    drawLog();
    let changed = 0;
    for (const c of list) {
      let ok = false;
      try { ok = await ctx.onApplyChange(c); } catch { ok = false; }
      c.state = ok ? 'done' : 'failed';
      if (ok) changed += 1;
      drawLog();
    }
    if (changed) ctx.onPlanChanged?.();
  }

  function drawLog() {
    const show = chat.open && chat.turns.length > 0;
    panel.hidden = !show;
    const fewLeft = chat.left !== null && chat.left <= 5 && chat.turns.length > 0;
    log.replaceChildren(...chat.turns.map(bubble), ...(fewLeft
      ? [el('p', { class: 'ask-left muted' }, chat.left === 0 ? 'No questions left today for this trip.'
        : `${chat.left} ${chat.left === 1 ? 'question' : 'questions'} left today for this trip.`)]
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
    const waiting = { role: 'assistant', text: 'Looking at the trip\u2026', wait: true };
    chat.turns.push(waiting);
    chat.open = true;
    input.value = '';
    fit();
    send.disabled = true;
    drawLog();
    try {
      const out = await ask(supabase, {
        trip_id: trip.id, question, history,
        tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      Object.assign(waiting, {
        text: out.answer, item_ids: out.item_ids || [], added: out.added || [], wait: false,
        changes: (Array.isArray(out.changes) ? out.changes : []).map((c) => ({ ...c, state: '' })),
      });
      if (typeof out.left === 'number') chat.left = out.left;
      if (out.added?.length) ctx.onTodosAdded?.();
    } catch (err) {
      Object.assign(waiting, { text: err.message, wait: false, error: true });
      if (err.code === 'limit') chat.left = 0;
      // Let them send the same question again.
      if (!input.value) { input.value = question; fit(); }
    } finally {
      send.disabled = false;
      drawLog();
    }
  }

  drawLog();
  const form = el('form', { class: 'ask-bar', onsubmit: onSubmit }, add, input, send);
  return el('div', { class: 'ask' }, panel, form, picker.inputs);
}

// For tests.
export const _chats = chats;

// The trip's To-do list (table trip_todos, supabase/migrations/0032): things to do before
// or during the trip. Everyone on the trip sees it; a planner adds, ticks, changes and
// deletes (the database enforces that). The trip chat can add to it too (trip-ask.js).
import { el, run, toast, openSheet } from './ui.js';

const COLS = 'id, title, notes, due_on, plan_id, done, done_at, source, added_by, created_at';
const dueFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtDue = (iso) => dueFmt.format(new Date(`${iso}T12:00:00`));

// { todos, ok }: ok is false before 0032 ran (no table), and the tab then stays away.
export async function loadTodos(supabase, tripId) {
  const { data, error } = await supabase.from('trip_todos').select(COLS).eq('activity_id', tripId)
    .order('created_at', { ascending: true });
  if (error) return { todos: [], ok: false };
  return { todos: data || [], ok: true };
}

// Open ones first, by due date (no date last), then the order they were added.
export function sortTodos(todos) {
  const key = (t) => [t.done ? 1 : 0, t.due_on || '9999-99-99', t.created_at || ''];
  return [...todos].sort((a, b) => {
    const ka = key(a); const kb = key(b);
    for (let i = 0; i < ka.length; i += 1) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1;
    return 0;
  });
}

export const openCount = (todos) => todos.filter((t) => !t.done).length;

// ctx: { supabase, trip, todos, items, canEdit, today, onChange, onOpenItem }
export function todoTab(ctx) {
  const { supabase, trip, todos, items = [], canEdit, today, onChange, onOpenItem } = ctx;
  const itemOf = (id) => items.find((i) => i.id === id) || null;
  const sorted = sortTodos(todos);
  const open = sorted.filter((t) => !t.done);
  const done = sorted.filter((t) => t.done);

  async function save(t, change, okText) {
    const ok = await run(supabase.from('trip_todos').update(change).eq('id', t.id), okText);
    if (ok) onChange?.();
    return ok;
  }

  function row(t) {
    const item = itemOf(t.plan_id);
    const late = !t.done && t.due_on && today && t.due_on < today;
    const box = el('input', {
      type: 'checkbox', class: 'todo-box', checked: t.done, disabled: !canEdit,
      'aria-label': t.done ? `Mark \u201c${t.title}\u201d as not done` : `Mark \u201c${t.title}\u201d as done`,
    });
    box.addEventListener('change', async () => {
      box.disabled = true;
      if (!(await save(t, { done: box.checked }))) { box.checked = t.done; box.disabled = false; }
    });
    const sub = [
      t.due_on ? el('span', { class: 'todo-due' + (late ? ' late' : '') }, `${late ? 'Was due' : 'By'} ${fmtDue(t.due_on)}`) : null,
      item ? el('button', {
        type: 'button', class: 'tchip todo-item', onclick: () => onOpenItem?.(item),
      }, item.title) : null,
      t.source === 'chat' ? el('span', { class: 'todo-chat' }, '\uD83D\uDCAC from the chat') : null,
    ].filter(Boolean);
    return el('li', { class: 'todo' + (t.done ? ' done' : '') },
      el('label', { class: 'todo-main' }, box, el('span', { class: 'todo-title', dir: 'auto' }, t.title)),
      sub.length ? el('div', { class: 'todo-sub' }, ...sub) : null,
      t.notes ? el('div', { class: 'todo-notes', dir: 'auto' }, t.notes) : null,
      canEdit ? el('button', {
        type: 'button', class: 'secondary small fmore todo-more', 'aria-label': `Change \u201c${t.title}\u201d`,
        onclick: () => editSheet(t),
      }, '\u22EF') : null);
  }

  function itemSelect(id, current) {
    return el('select', { id },
      el('option', { value: '' }, 'No plan item'),
      items.map((i) => el('option', { value: i.id, selected: i.id === current },
        `${i.day ? `${i.day.slice(8)}/${i.day.slice(5, 7)} ` : ''}${i.title}`)));
  }

  function editSheet(t) {
    const { body, close } = openSheet('Change the to-do', null, 'Cancel');
    const title = el('input', { id: 'todo-title', required: true, maxlength: '200', value: t.title });
    const due = el('input', { id: 'todo-due', type: 'date', value: t.due_on || '' });
    const notes = el('textarea', { id: 'todo-notes', maxlength: '1000', placeholder: 'Optional' });
    notes.value = t.notes || '';
    const item = itemSelect('todo-plan', t.plan_id);
    body.append(el('form', {
      onsubmit: async (e) => {
        e.preventDefault();
        if (!title.value.trim()) return;
        if (await save(t, { title: title.value.trim(), due_on: due.value || null, notes: notes.value.trim() || null, plan_id: item.value || null }, 'Saved')) close();
      },
    },
      el('label', { class: 'field', for: 'todo-title' }, 'To-do'), title,
      el('label', { class: 'field', for: 'todo-due' }, 'By when (optional)'), due,
      el('label', { class: 'field', for: 'todo-plan' }, 'About which plan item (optional)'), item,
      el('label', { class: 'field', for: 'todo-notes' }, 'Notes'), notes,
      el('button', { type: 'submit' }, 'Save')),
    el('div', { class: 'actions' }, el('button', {
      type: 'button', class: 'bad',
      onclick: async () => {
        if (!window.confirm(`Delete \u201c${t.title}\u201d? It goes for everyone on the trip.`)) return;
        if (await run(supabase.from('trip_todos').delete().eq('id', t.id), 'Deleted')) { close(); onChange?.(); }
      },
    }, 'Delete')));
  }

  function addForm() {
    const title = el('input', {
      class: 'todo-new', maxlength: '200', placeholder: 'Add a to-do\u2026', 'aria-label': 'New to-do', enterkeyhint: 'done',
    });
    const due = el('input', { type: 'date', class: 'todo-new-due', 'aria-label': 'By when (optional)' });
    const add = el('button', { type: 'submit', class: 'todo-add' }, 'Add');
    return el('form', {
      class: 'todo-form',
      onsubmit: async (e) => {
        e.preventDefault();
        const text = title.value.trim();
        if (!text) return;
        add.disabled = true;
        const ok = await run(supabase.from('trip_todos').insert({ activity_id: trip.id, title: text, due_on: due.value || null }));
        add.disabled = false;
        if (ok) { title.value = ''; due.value = ''; onChange?.(); }
        else toast('That to-do couldn\u2019t be added', true);
      },
    }, title, due, add);
  }

  return el('div', { class: 'ttodo-tab' },
    el('section', { class: 'panel tday' },
      el('div', { class: 'tday-head' }, el('div', {},
        el('div', { class: 'tday-num' }, '\u2705 To-do'),
        el('div', { class: 'tday-date' }, open.length ? `${open.length} to do` : todos.length ? 'All done' : 'Nothing yet'))),
      canEdit ? addForm() : null,
      open.length ? el('ul', { class: 'todos' }, open.map(row))
        : el('p', { class: 'tempty' }, canEdit
          ? 'Nothing to do yet. Add one here, or ask in the chat: \u201cadd buying the JR pass to our to-do list\u201d.'
          : 'Nothing to do yet.')),
    done.length ? el('details', { class: 'panel tday todo-done' },
      el('summary', {}, `Done (${done.length})`),
      el('ul', { class: 'todos' }, done.map(row))) : null);
}

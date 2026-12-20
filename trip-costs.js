// "Usage and cost" on a trip: an estimate of what its paid services used (0031,
// public.trip_costs), for planners and the admin. The real bill is in the Claude Console
// and the ElevenLabs dashboard; this is the same usage at list prices.
import { el, openSheet } from './ui.js';

// List prices in US dollars (December 2026). Change them here; nothing else stores them.
export const PRICES = {
  haikuIn: 0.10 / 1e6,        // Claude Haiku 5.5, per input token (cache reads cost less: an overestimate)
  haikuOut: 0.50 / 1e6,       // per output token
  listenHour: 0.22,           // ElevenLabs Scribe v2 Realtime, per hour of sound
  trInGuess: 1400,            // a translation logged before tokens were kept (0031): input tokens
  trOutGuess: 120,            // and output tokens
};

// One period's counts (today, week or total) -> dollars per service.
export function estimate(c = {}, p = PRICES) {
  const n = (x) => Number(x) || 0;
  const chat = n(c.chat_in) * p.haikuIn + n(c.chat_out) * p.haikuOut;
  const listen = (n(c.listen_seconds) / 3600) * p.listenHour;
  const tr = (n(c.tr_in) + n(c.tr_untracked) * p.trInGuess) * p.haikuIn
    + (n(c.tr_out) + n(c.tr_untracked) * p.trOutGuess) * p.haikuOut;
  return { chat, listen, tr, total: chat + listen + tr };
}

// $0.0009 -> "under $0.01"; $0 -> "$0"; otherwise two decimals.
export function money(x) {
  if (!x) return '$0';
  if (x < 0.01) return 'under $0.01';
  return `$${x.toFixed(2)}`;
}

const minutes = (s) => {
  const m = Math.round((Number(s) || 0) / 60);
  return m === 1 ? '1 min' : `${m} min`;
};

export async function openCosts(supabase, trip) {
  const { body } = openSheet('Usage and cost', null, 'Close');
  body.append(el('p', { class: 'muted' }, 'Loading\u2026'));
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data, error } = await supabase.rpc('trip_costs', { p_trip: trip.id, p_tz: tz });
  if (error || !data) {
    body.replaceChildren(el('p', { class: 'empty' }, 'The costs couldn\u2019t be loaded. Try again in a moment.'));
    return;
  }
  const periods = [['today', 'Today'], ['week', 'Last 7 days'], ['total', 'Whole trip']];
  const est = Object.fromEntries(periods.map(([k]) => [k, estimate(data[k])]));
  const row = (label, sub, key) => el('tr', {},
    el('th', { scope: 'row' }, label, sub ? el('div', { class: 'cost-sub' }, sub) : null),
    ...periods.map(([k]) => el('td', {}, money(est[k][key]))));
  const t = data.total || {};
  body.replaceChildren(
    el('p', { class: 'cost-lead' }, `About ${money(est.total.total)} so far for ${trip.name}, at list prices.`),
    el('div', { class: 'cost-wrap' }, el('table', { class: 'cost' },
      el('thead', {}, el('tr', {}, el('th', {}, ''), ...periods.map(([, label]) => el('th', { scope: 'col' }, label)))),
      el('tbody', {},
        row('Ask about the trip', `${t.chat_questions || 0} questions`, 'chat'),
        row('Translator: listening', minutes(t.listen_seconds), 'listen'),
        row('Translator: translations', `${t.tr_calls || 0} lines`, 'tr'),
        el('tr', { class: 'cost-total' }, el('th', { scope: 'row' }, 'Total'),
          ...periods.map(([k]) => el('td', {}, money(est[k].total))))))),
    el('p', { class: 'cost-note muted' },
      'Estimated from what flawless counted, at list prices: Claude Haiku $0.10 per million tokens in and $0.50 out; '
      + 'ElevenLabs speech to text $0.22 an hour of sound.'
      + (t.tr_untracked ? ` ${t.tr_untracked} older translations are counted at about 1,400 tokens in and 120 out each.` : '')),
    el('p', { class: 'cost-note muted' },
      'The real bill is in the Claude Console (Usage and Cost) and the ElevenLabs dashboard. '
      + 'They also include anything else that uses the same keys, like the AI check of written answers.'));
}

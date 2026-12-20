// The planner's "Email confirmations to this trip" sheet: makes the trip's secret
// email key (public.trip_inbox_new_key, 0025) and shows how to connect it, with the
// Gmail script filled in. Forwarded confirmations reach the edge function trip-mail,
// which places them on the right plan item (supabase/functions/trip-mail).
import { el, run, toast, openSheet, fmtTime } from './ui.js';

const KIND_ICON = { flight: '\u2708\uFE0F', hotel: '\uD83C\uDFE8', train: '\uD83D\uDE86', cruise: '\uD83D\uDEA2', car: '\uD83D\uDE97', ticket: '\uD83C\uDFAB', other: '\uD83D\uDCE7' };

// The Gmail script (Google Apps Script). It runs in the family's own Gmail account:
// nothing else is signed up for, and it uses only Gmail and one web address.
export function gmailScript(address, tag = 'trip') {
  return `// flawless: sends trip confirmations from this Gmail to the trip in flawless.
// Forward a confirmation to YOUR-ADDRESS+${tag}@gmail.com, or put the Gmail label
// "flawless" on it. Every 10 minutes this script sends new ones to the trip, and
// marks them with the label "flawless-sent".
// Set up: paste this into a new project at script.google.com, choose setUp and
// press Run once, and allow it to read your Gmail.

const FLAWLESS_URL = ${JSON.stringify(address)}; // the trip's secret address: keep it private
const TAG = ${JSON.stringify(tag)};
const LABEL = 'flawless';
const DONE_LABEL = 'flawless-sent';
const MAX_FILE = 15 * 1024 * 1024;

function sendToFlawless() {
  const me = Session.getActiveUser().getEmail();
  const at = me.indexOf('@');
  const plus = (me.slice(0, at) + '+' + TAG + me.slice(at)).toLowerCase();
  const done = GmailApp.getUserLabelByName(DONE_LABEL) || GmailApp.createLabel(DONE_LABEL);
  const threads = GmailApp.search('(to:' + plus + ' OR label:' + LABEL + ') -label:' + DONE_LABEL + ' newer_than:90d', 0, 20);
  threads.forEach(function (thread) {
    const labelled = thread.getLabels().some(function (l) { return l.getName() === LABEL; });
    let ok = true;
    thread.getMessages().forEach(function (m) {
      const toPlus = (m.getTo() + ',' + m.getCc()).toLowerCase().indexOf(plus) >= 0;
      if (!toPlus && !labelled) return;
      const files = m.getAttachments({ includeInlineImages: true, includeAttachments: true })
        .filter(function (a) { return a.getSize() <= MAX_FILE; })
        .slice(0, 15)
        .map(function (a) {
          return { Name: a.getName(), ContentType: a.getContentType(), ContentLength: a.getSize(),
                   Content: Utilities.base64Encode(a.getBytes()) };
        });
      const res = UrlFetchApp.fetch(FLAWLESS_URL, {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        payload: JSON.stringify({
          Via: 'gmail-script', Labeled: labelled && !toPlus, From: m.getFrom(), Subject: m.getSubject(),
          Date: m.getDate().toISOString(), TextBody: m.getPlainBody(), HtmlBody: m.getBody(), Attachments: files,
        }),
      });
      const code = res.getResponseCode();
      if (code >= 300) console.log(code + ' ' + res.getContentText());
      // A wrong key (401) or a server problem (5xx): try again next time.
      if (code === 401 || code >= 500) ok = false;
    });
    if (ok) thread.addLabel(done);
  });
}

function setUp() {
  ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('sendToFlawless').timeBased().everyMinutes(10).create();
  sendToFlawless();
}
`;
}

function supabaseUrl(supabase) {
  return (supabase.supabaseUrl || supabase.rest?.url?.replace(/\/rest\/v1\/?$/, '') || '').replace(/\/$/, '');
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Couldn\u2019t copy. Select the text and copy it instead.', true);
  }
}

export async function openTripEmail(supabase, trip) {
  const { body } = openSheet('Email confirmations to this trip', null, 'Close');
  body.append(el('p', { class: 'muted center' }, 'Loading\u2026'));
  await draw();

  async function draw(newKey = null) {
    const [status, mails] = await Promise.all([
      run(supabase.rpc('trip_inbox_status', { p_activity: trip.id })),
      run(supabase.from('trip_mail').select('id, received_at, subject, kind, booking_ref, matched, note, trip_plan(title)')
        .eq('activity_id', trip.id).order('received_at', { ascending: false }).limit(10)),
    ]);
    if (!status || status === true) { body.replaceChildren(el('p', { class: 'empty' }, 'This couldn\u2019t be loaded.')); return; }

    const intro = el('p', { class: 'muted' },
      'Forward a booking confirmation (flight, hotel, train, tickets) and flawless puts it on the right plan item, ' +
      'with its PDF and QR codes. One it can\u2019t place waits at the top of the trip as \u201cnot placed yet\u201d. ' +
      'It\u2019s read by simple rules on our own server, with no AI.');

    const parts = [intro];
    if (newKey) {
      const address = `${supabaseUrl(supabase)}/functions/v1/trip-mail?key=${newKey}`;
      const script = gmailScript(address);
      parts.push(
        el('div', { class: 'tmail-key' },
          el('p', {}, el('strong', {}, 'The trip\u2019s secret address is ready. '),
            'It\u2019s shown only now: copy the script before you close this. Anyone with the address can add files to the trip, so keep it private.'),
          el('h3', {}, 'With Gmail (free, nothing to sign up for)'),
          el('ol', { class: 'tmail-steps' },
            el('li', {}, 'On a computer, open script.google.com in the Gmail account that will get the confirmations, and make a New project.'),
            el('li', {}, 'Replace what\u2019s there with this script, and save.'),
            el('li', {}, 'Choose setUp at the top, press Run, and allow it to read and label your Gmail.'),
            el('li', {}, 'Then forward confirmations to that Gmail address with +trip before the @ (for example name+trip@gmail.com), or put the Gmail label \u201cflawless\u201d on them. They show up in the trip within 10 minutes.')),
          el('button', { type: 'button', onclick: () => copy(script, 'The script') }, 'Copy the Gmail script'),
          el('h3', {}, 'Or with Postmark'),
          el('p', { class: 'muted' }, 'In Postmark\u2019s inbound settings, set this as the webhook address. Postmark then gives you an address to forward to.'),
          el('button', { type: 'button', class: 'secondary', onclick: () => copy(address, 'The address') }, 'Copy the address')));
    } else if (status.has_key) {
      parts.push(el('p', {}, `\u2713 On since ${fmtTime(status.key_made)}. ${status.emails === 1 ? '1 email' : `${status.emails} emails`} so far.`));
    }

    const make = el('button', {
      type: 'button', class: status.has_key ? 'secondary' : '',
      onclick: async () => {
        if (status.has_key && !window.confirm('Make a new address? The old one, and the script that uses it, stop working.')) return;
        make.disabled = true;
        const key = await run(supabase.rpc('trip_inbox_new_key', { p_activity: trip.id }));
        make.disabled = false;
        if (typeof key === 'string') draw(key);
      },
    }, status.has_key ? 'Make a new address' : 'Turn it on');
    const off = status.has_key ? el('button', {
      type: 'button', class: 'bad',
      onclick: async () => {
        if (!window.confirm('Turn off email to this trip? Files already here stay.')) return;
        if (await run(supabase.rpc('trip_inbox_remove_key', { p_activity: trip.id }), 'Turned off')) draw();
      },
    }, 'Turn it off') : null;
    if (!newKey) parts.push(el('div', { class: 'actions' }, make, off));

    if (Array.isArray(mails) && mails.length) {
      parts.push(el('div', { class: 'field' }, 'Last emails'),
        el('ul', { class: 'flist' }, mails.map((m) => el('li', { class: 'fitem' },
          el('span', { class: 'ficon', 'aria-hidden': 'true' }, KIND_ICON[m.kind] || KIND_ICON.other),
          el('span', { class: 'fbody' },
            el('span', { class: 'fname' }, m.subject || '(no subject)'),
            el('span', { class: 'fsub' }, [
              fmtTime(m.received_at),
              m.trip_plan?.title ? `on \u201c${m.trip_plan.title}\u201d` : 'not placed yet',
              m.booking_ref,
            ].filter(Boolean).join(' \u00b7 ')))))));
    }
    body.replaceChildren(...parts);
  }
}

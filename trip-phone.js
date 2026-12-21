// "Share to this trip from your phone": how a planner sends a PDF, a picture or some
// text into the trip from another app.
//   * Android: flawless is in the Share menu (manifest share_target, sw.js, share.js).
//   * iPhone: web apps can't be in its Share menu, so the planner builds a small
//     Shortcut once. It posts to the edge function trip-mail with a personal phone key
//     (public.trip_phone_new_key, 0042), shown here only when it's made.
//   * A whole email: print it to a PDF, then share the PDF (steps below).
import { el, run, toast, openSheet, fmtTime } from './ui.js';

function supabaseUrl(supabase) {
  return (supabase.supabaseUrl || supabase.rest?.url?.replace(/\/rest\/v1\/?$/, '') || '').replace(/\/$/, '');
}

export function phoneAddress(base, key) {
  return `${base}/functions/v1/trip-mail?phone=${encodeURIComponent(key)}`;
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied`);
  } catch {
    toast('Couldn\u2019t copy. Select the text and copy it instead.', true);
  }
}

const steps = (...lines) => el('ol', { class: 'tmail-steps' }, lines.map((l) => el('li', {}, l)));

function shortcutSteps(address) {
  return el('div', { class: 'tmail-key' },
    el('p', {}, el('strong', {}, 'Your iPhone address is ready. '),
      'It\u2019s shown only now, so copy it and finish the steps before you close this. ' +
      'Anything sent to it is added to this trip as you, so keep it private and don\u2019t share the Shortcut once it\u2019s set up.'),
    el('button', { type: 'button', onclick: () => copy(address, 'The address') }, 'Copy the address'),
    el('h3', {}, 'Make the Shortcut (once, about 2 minutes)'),
    steps(
      'Open the Shortcuts app, tap +, and name the shortcut \u201cSend to flawless\u201d.',
      'Tap the shortcut\u2019s name at the top, then Details (\u24D8), and turn on \u201cShow in Share Sheet\u201d.',
      'Add the action \u201cRepeat with Each\u201d, and set it to repeat with Shortcut Input.',
      'Inside the repeat, add \u201cBase64 Encode\u201d. It encodes the Repeat Item.',
      'Still inside the repeat, add \u201cGet Contents of URL\u201d and paste the address you copied as its URL.',
      'Tap the arrow on that action to show more. Set Method to POST and Request Body to JSON. Add a Text field, name it File, and set its value to Base64 Encoded.',
      'Done. Shortcuts may ask the first time whether it can connect to supabase.co: allow it.'),
    el('p', { class: 'muted' }, 'To check it, share any PDF or picture to \u201cSend to flawless\u201d. It shows up in the trip in a few seconds.'));
}

export async function openPhoneShare(supabase, trip) {
  const { body } = openSheet('Share to this trip from your phone', null, 'Close');
  body.append(el('p', { class: 'muted center' }, 'Loading\u2026'));
  await draw();

  async function draw(newKey = null) {
    const status = await run(supabase.rpc('trip_phone_status', { p_activity: trip.id }));
    if (!status || status === true) { body.replaceChildren(el('p', { class: 'empty' }, 'This couldn\u2019t be loaded.')); return; }

    const parts = [
      el('p', { class: 'muted' },
        'Send a booking PDF, a ticket picture or some text from another app, and flawless puts it on the right plan item, ' +
        'just like an emailed confirmation. One it can\u2019t place waits at the top of the trip as \u201cnot placed yet\u201d.'),
      el('h3', {}, 'Android'),
      el('p', {}, 'Share it and pick flawless, then this trip. If flawless isn\u2019t in the Share menu, remove it from the home screen and install it again from Chrome.'),
      el('h3', {}, 'iPhone'),
    ];

    if (newKey) {
      parts.push(shortcutSteps(phoneAddress(supabaseUrl(supabase), newKey)));
    } else {
      if (status.has_key) {
        parts.push(el('p', {}, `\u2713 Set up on ${fmtTime(status.key_made)}.`,
          status.last_used ? ` Last used ${fmtTime(status.last_used)}.` : ' Not used yet.'));
      } else {
        parts.push(el('p', {}, 'iPhone doesn\u2019t let web apps into its Share menu, so you make a small Shortcut once. It gets an address that only you have.'));
      }
      const make = el('button', {
        type: 'button', class: status.has_key ? 'secondary' : '',
        onclick: async () => {
          if (status.has_key && !window.confirm('Make a new address? The Shortcut that uses the old one stops working until you paste the new one in.')) return;
          make.disabled = true;
          const key = await run(supabase.rpc('trip_phone_new_key', { p_activity: trip.id }));
          make.disabled = false;
          if (typeof key === 'string') draw(key);
        },
      }, status.has_key ? 'Make a new address' : 'Set up iPhone sharing');
      const off = status.has_key ? el('button', {
        type: 'button', class: 'bad',
        onclick: async () => {
          if (!window.confirm('Turn off iPhone sharing? Files already in the trip stay.')) return;
          if (await run(supabase.rpc('trip_phone_remove_key', { p_activity: trip.id }), 'Turned off')) draw();
        },
      }, 'Turn it off') : null;
      parts.push(el('div', { class: 'actions' }, make, off));
    }

    parts.push(
      el('h3', {}, 'A whole email'),
      el('p', { class: 'muted' }, 'Apps can\u2019t share a whole email, but you can print it to a PDF and share that:'),
      steps(
        'iPhone, Gmail: open the email, tap \u22EE, Print. On the print screen tap the Share button at the top, then \u201cSend to flawless\u201d.',
        'iPhone, Mail: tap the reply arrow, Print, then the Share button at the top, then \u201cSend to flawless\u201d.',
        'Android, Gmail: open the email, tap \u22EE, Print, and choose \u201cSave as PDF\u201d. Then open the PDF in Files (Downloads), share it, and pick flawless.'),
      el('p', { class: 'muted' }, 'You can also forward the email to the trip\u2019s email address, if it\u2019s set up.'));
    body.replaceChildren(...parts);
  }
}

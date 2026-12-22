// A phrasebook for the trip's language (phrases-ja.js): useful phrases by situation, each
// in the language, how to say it, Hebrew and English, with ▶ to hear it and ⤢ to show it
// big to the person you're talking to.
//
// Nothing here calls the AI or the network: the phrases are written once, kept in the
// repository and on the phone (sw.js), and spoken by the phone's own voice
// (speechSynthesis), so it costs nothing and works offline.
import { el, openSheet } from './ui.js';
import { JA } from './phrases-ja.js';

const BOOKS = { ja: JA };
const SLOW_KEY = 'flawless.phrasebook.slow';

// The phrasebooks for a trip's languages (e.g. ['ja'] -> [JA]).
export const phrasebooksFor = (languages) => (languages || []).map((l) => BOOKS[l]).filter(Boolean);

// Phrases as objects, with their group.
export function allPhrases(book) {
  return book.groups.flatMap((g) => g.phrases.map(([text, say, he, en, note]) => ({ group: g.id, text, say, he, en, note: note || '' })));
}

// Phrases matching a search, in any of its forms; romaji matches without its long marks (ō -> o).
const plain = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
export function search(phrases, query) {
  const q = plain(query).trim();
  if (!q) return phrases;
  return phrases.filter((p) => [p.text, p.say, p.he, p.en, p.note].some((f) => plain(f).includes(q)));
}

function slowGet() { try { return localStorage.getItem(SLOW_KEY) === '1'; } catch { return false; } }
function slowSet(on) { try { if (on) localStorage.setItem(SLOW_KEY, '1'); else localStorage.removeItem(SLOW_KEY); } catch { /* fine */ } }

// The phone's voice for a language tag such as 'ja-JP', or null.
function voiceFor(synth, tag) {
  const voices = synth?.getVoices?.() || [];
  const want = tag.toLowerCase();
  const base = want.split('-')[0];
  return voices.find((v) => v.lang?.toLowerCase().replace('_', '-') === want)
    || voices.find((v) => v.lang?.toLowerCase().startsWith(base)) || null;
}

// The phrasebook in a sheet (kept for places outside a trip's tabs).
export function openPhrasebook(book) {
  const synth = phoneVoice();
  const { body } = openSheet(`\uD83D\uDDE3\uFE0F ${book.name} phrases`, () => synth?.cancel());
  fillPhrasebook(body, book, synth);
}

// The phrasebook as a page of its own (the trip's Phrases tab). stop() silences it on leaving.
export function phrasebookPage(book) {
  const synth = phoneVoice();
  const node = el('section', { class: 'tphrases', 'aria-label': `${book.name} phrases` },
    el('h2', { class: 'tphrases-title' }, `\uD83D\uDCAC ${book.name} phrases`));
  const body = el('div', {});
  node.append(body);
  fillPhrasebook(body, book, synth);
  return { node, stop: () => { synth?.cancel(); node.querySelectorAll('.pbig').forEach((b) => b.remove()); } };
}

function phoneVoice() {
  return typeof window !== 'undefined' && typeof window.SpeechSynthesisUtterance === 'function' ? window.speechSynthesis : null;
}

function fillPhrasebook(body, book, synth) {
  const phrases = allPhrases(book);
  let group = 'all';
  let query = '';
  let slow = slowGet();
  body.classList.add('pbook');

  function speak(p, button) {
    if (!synth) return;
    synth.cancel();
    const u = new window.SpeechSynthesisUtterance(p.text);
    u.lang = book.voice;
    const v = voiceFor(synth, book.voice);
    if (v) u.voice = v;
    u.rate = slow ? 0.6 : 0.9;
    if (button) {
      button.classList.add('playing');
      u.onend = u.onerror = () => button.classList.remove('playing');
    }
    synth.speak(u);
  }

  // Big, for showing the phone to someone.
  function show(p) {
    const close = () => { synth?.cancel(); big.remove(); };
    const big = el('div', { class: 'pbig', role: 'dialog', 'aria-label': p.en, onclick: close },
      el('div', { class: 'pbig-text', lang: book.lang }, p.text),
      el('div', { class: 'pbig-say' }, p.say),
      el('div', { class: 'pbig-he', dir: 'rtl', lang: 'he' }, p.he),
      el('div', { class: 'pbig-acts' },
        synth ? el('button', { type: 'button', onclick: (e) => { e.stopPropagation(); speak(p, e.currentTarget); } }, '\u25B6 Play') : null,
        el('button', { type: 'button', class: 'secondary', onclick: close }, 'Close')));
    (body.closest('dialog') || body).append(big);
  }

  function card(p) {
    return el('li', { class: 'pcard' },
      el('div', { class: 'ptexts' },
        el('div', { class: 'ptext-ja', lang: book.lang }, p.text),
        el('div', { class: 'ptext-say' }, p.say),
        el('div', { class: 'ptext-he', dir: 'rtl', lang: 'he' }, p.he),
        el('div', { class: 'ptext-en' }, p.en),
        p.note ? el('div', { class: 'ptext-note', dir: 'rtl', lang: 'he' }, p.note) : null),
      el('div', { class: 'pacts' },
        synth ? el('button', { type: 'button', class: 'pplay', 'aria-label': `Play \u201c${p.en}\u201d`, onclick: (e) => speak(p, e.currentTarget) }, '\u25B6') : null,
        el('button', { type: 'button', class: 'secondary pshow', 'aria-label': `Show \u201c${p.en}\u201d big`, onclick: () => show(p) }, '\u2922')));
  }

  const list = el('div', { class: 'plists' });
  const voiceNote = el('p', { class: 'pvoice', role: 'status' });
  function drawList() {
    const found = search(phrases, query).filter((p) => group === 'all' || p.group === group || query);
    const groups = book.groups.filter((g) => found.some((p) => p.group === g.id));
    list.replaceChildren(...(groups.length ? groups.map((g) => el('section', { class: 'pgroup' },
      el('h3', {}, g.icon, ' ', el('span', { dir: 'rtl', lang: 'he' }, g.he), el('span', { class: 'pgroup-en' }, ` \u00b7 ${g.en}`)),
      g.note ? el('p', { class: 'pgroup-note', dir: 'rtl', lang: 'he' }, g.note) : null,
      el('ul', { class: 'pcards' }, found.filter((p) => p.group === g.id).map(card))))
      : [el('p', { class: 'tempty' }, 'No phrase matches.')]));
  }
  function checkVoice() {
    if (!synth) { voiceNote.textContent = 'This browser can\u2019t read phrases aloud. You can still show them.'; return; }
    voiceNote.textContent = voiceFor(synth, book.voice) ? ''
      : `This phone has no ${book.name} voice yet, so playback may sound wrong. iPhone: Settings \u203A Accessibility \u203A Spoken Content \u203A Voices. Android: Settings \u203A Text-to-speech.`;
  }

  const chips = el('div', { class: 'pchips', role: 'group', 'aria-label': 'Situations' });
  function drawChips() {
    const chip = (id, label) => el('button', {
      type: 'button', class: 'pchip', 'aria-pressed': String(group === id),
      onclick: () => { group = id; drawChips(); drawList(); },
    }, label);
    chips.replaceChildren(chip('all', 'All'), ...book.groups.map((g) => chip(g.id, `${g.icon} ${g.he}`)));
  }
  const slowBtn = el('button', {
    type: 'button', class: 'secondary small pslow', 'aria-pressed': String(slow),
    onclick: () => { slow = !slow; slowSet(slow); slowBtn.setAttribute('aria-pressed', String(slow)); },
  }, '\uD83D\uDC22 Slow');

  body.append(
    el('div', { class: 'ptop' },
      el('input', { type: 'search', class: 'psearch', placeholder: 'Search (Hebrew, English or Japanese)', 'aria-label': 'Search phrases',
        oninput: (e) => { query = e.target.value; drawList(); } }),
      synth ? slowBtn : null),
    chips, voiceNote, list);
  drawChips();
  drawList();
  checkVoice();
  synth?.addEventListener?.('voiceschanged', checkVoice);
}

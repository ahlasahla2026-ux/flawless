// Live Guide translator: the parts that don't touch the page, the microphone or
// the network, so tests can run them in Node (tests/translator.test.mjs).
//
// How a session flows (see the README, "Live translator"):
//   host phone: microphone -> 16 kHz PCM -> ElevenLabs Scribe (speech to text)
//   -> Japanese text -> one translation per segment into Hebrew and English
//   (edge function `translator`) -> Supabase Realtime broadcast on the trip's
//   private channel -> every family member's phone shows it in their language.
// Audio is processed once, each segment is translated once, and listeners only
// receive text, so the cost doesn't grow with the number of listeners.

export const TARGETS = ['he', 'en'];
export const DEFAULT_SOURCE = 'ja';

// Languages a trip can list and the translator can listen to (ISO 639-1).
// The same list is in supabase/migrations/0026_trip_languages.sql and
// supabase/functions/translator/translate.ts; tests check they match.
export const LANGUAGES = [
  ['ja', 'Japanese', '\u65E5\u672C\u8A9E'], ['ko', 'Korean', '\uD55C\uAD6D\uC5B4'], ['zh', 'Chinese', '\u4E2D\u6587'],
  ['th', 'Thai', '\u0E44\u0E17\u0E22'], ['vi', 'Vietnamese', 'Ti\u1EBFng Vi\u1EC7t'], ['id', 'Indonesian', 'Bahasa Indonesia'],
  ['hi', 'Hindi', '\u0939\u093F\u0928\u094D\u0926\u0940'], ['ar', 'Arabic', '\u0627\u0644\u0639\u0631\u0628\u064A\u0629'], ['tr', 'Turkish', 'T\u00FCrk\u00E7e'],
  ['el', 'Greek', '\u0395\u03BB\u03BB\u03B7\u03BD\u03B9\u03BA\u03AC'], ['ru', 'Russian', '\u0420\u0443\u0441\u0441\u043A\u0438\u0439'], ['pl', 'Polish', 'Polski'],
  ['cs', 'Czech', '\u010Ce\u0161tina'], ['hu', 'Hungarian', 'Magyar'], ['fr', 'French', 'Fran\u00E7ais'],
  ['es', 'Spanish', 'Espa\u00F1ol'], ['pt', 'Portuguese', 'Portugu\u00EAs'], ['it', 'Italian', 'Italiano'],
  ['de', 'German', 'Deutsch'], ['nl', 'Dutch', 'Nederlands'], ['en', 'English', 'English'],
].map(([code, name, own]) => ({ code, name, own }));

export const languageName = (code) => LANGUAGES.find((l) => l.code === code)?.name || code;

// The trip's languages first (in its order), then the rest; the default is the trip's first.
export function sourceChoices(tripLanguages = []) {
  const known = (tripLanguages || []).filter((c) => LANGUAGES.some((l) => l.code === c));
  const first = known.map((c) => LANGUAGES.find((l) => l.code === c));
  const rest = LANGUAGES.filter((l) => !known.includes(l.code));
  return { trip: first, other: rest, default: known[0] || DEFAULT_SOURCE };
}
export const SAMPLE_RATE = 16000;     // what Scribe gets (pcm_16000)
export const CHUNK_SAMPLES = 1600;    // 100 ms of audio per message
export const BUFFER_SECONDS = 10;     // audio kept while the connection is back up

// The trip's channel. Only people who can open the trip may use it
// (supabase/migrations/0024_translator.sql).
export const topicFor = (tripId) => `trip-tr:${tripId}`;

// ---------------------------------------------------------------------------
// Audio

// Float samples (-1..1) to 16-bit PCM.
export function floatTo16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
  }
  return out;
}

// Linear resampling: good enough for speech, and cheap on a phone.
export function resample(samples, fromRate, toRate) {
  if (fromRate === toRate) return samples;
  const ratio = fromRate / toRate;
  const length = Math.floor(samples.length / ratio);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i += 1) {
    const pos = i * ratio;
    const left = Math.floor(pos);
    const right = Math.min(left + 1, samples.length - 1);
    const frac = pos - left;
    out[i] = samples[left] * (1 - frac) + samples[right] * frac;
  }
  return out;
}

// Base64 of bytes, without building one huge string argument.
export function bytesToBase64(bytes) {
  let text = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    text += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  }
  return btoa(text);
}

export const pcmToBase64 = (int16) => bytesToBase64(new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength));

// Collects 16 kHz samples and hands them out in equal chunks.
export class Chunker {
  constructor(size = CHUNK_SAMPLES) {
    this.size = size;
    this.parts = [];
    this.count = 0;
  }

  push(int16) {
    this.parts.push(int16);
    this.count += int16.length;
    const ready = [];
    while (this.count >= this.size) {
      const chunk = new Int16Array(this.size);
      let filled = 0;
      while (filled < this.size) {
        const head = this.parts[0];
        const take = Math.min(head.length, this.size - filled);
        chunk.set(head.subarray(0, take), filled);
        filled += take;
        if (take === head.length) this.parts.shift();
        else this.parts[0] = head.subarray(take);
      }
      this.count -= this.size;
      ready.push(chunk);
    }
    return ready;
  }
}

// Root mean square of a block, for the microphone level meter.
export function level(samples) {
  if (!samples.length) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length);
}

// ---------------------------------------------------------------------------
// Segments: one per stretch of speech that Scribe commits.
// { sid (which session), seq, rev, lang (spoken language), src (what was said),
//   he, en, final (src settled),
//   done (translation of the final Japanese arrived), at (host clock, ms) }
// `rev` grows with every change on the host, so a phone that gets the same
// segment twice, or out of order, keeps the newest.

export class SegmentStore {
  constructor(max = 300) {
    this.max = max;
    this.bySeq = new Map();
  }

  // Returns true when the segment changed what's on screen.
  upsert(seg) {
    if (!seg || !Number.isSafeInteger(seg.seq) || seg.seq < 0) return false;
    const old = this.bySeq.get(seg.seq);
    if (old && (seg.rev ?? 0) <= (old.rev ?? 0)) return false;
    this.bySeq.set(seg.seq, { ...old, ...seg });
    if (this.bySeq.size > this.max) {
      const oldest = Math.min(...this.bySeq.keys());
      this.bySeq.delete(oldest);
    }
    return true;
  }

  get(seq) { return this.bySeq.get(seq); }

  list() { return [...this.bySeq.values()].sort((a, b) => a.seq - b.seq); }

  last(n) { return this.list().slice(-n); }

  clear() { this.bySeq.clear(); }
}

// Clean text from a message before it goes on screen or to the server.
export function cleanText(value, max = 2000) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim().slice(0, max);
}

// A segment as received from the channel, or null when it isn't one.
export function readSegment(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const seq = Number(payload.seq);
  const rev = Number(payload.rev);
  if (!Number.isSafeInteger(seq) || seq < 0 || !Number.isSafeInteger(rev) || rev < 0) return null;
  return {
    sid: cleanText(payload.sid, 20),
    seq, rev,
    lang: LANGUAGES.some((l) => l.code === payload.lang) ? payload.lang : DEFAULT_SOURCE,
    src: cleanText(payload.src),
    he: cleanText(payload.he),
    en: cleanText(payload.en),
    final: payload.final === true,
    done: payload.done === true,
    at: Number.isFinite(payload.at) ? payload.at : 0,
  };
}

// ---------------------------------------------------------------------------
// Translating while the guide is still talking.
// Japanese (and Korean, Turkish, Hindi...) often puts the point, and the "not", at the end of a sentence, so
// an early translation is shown faded and replaced when the sentence ends.
// It's asked for at most every `gap` ms, once enough new words came in.

export const PROVISIONAL = { minChars: 12, newChars: 6, gap: 1500 };

export function wantsProvisional(text, last, now, rules = PROVISIONAL) {
  if (!text || text.length < rules.minChars) return false;
  if (last && now - last.at < rules.gap) return false;
  if (last && text.length - last.text.length < rules.newChars && text.startsWith(last.text)) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Timing, for the numbers on the host's screen.

export class Stats {
  constructor(keep = 200) { this.keep = keep; this.samples = {}; }

  add(name, ms) {
    if (!Number.isFinite(ms) || ms < 0) return;
    const list = (this.samples[name] ||= []);
    list.push(ms);
    if (list.length > this.keep) list.shift();
  }

  summary(name) {
    const list = [...(this.samples[name] || [])].sort((a, b) => a - b);
    if (!list.length) return null;
    const pick = (p) => list[Math.min(list.length - 1, Math.ceil(p * list.length) - 1)];
    return { count: list.length, median: pick(0.5), p95: pick(0.95) };
  }
}

// ---------------------------------------------------------------------------
// Demo mode: a made-up guide at the Hamaoka Nuclear Power Museum, so the whole
// flow can be tried with no microphone and no paid service. The translations
// below are written by hand for the demo only; a live session never uses them.

export const DEMO_PLACE = 'Hamaoka Nuclear Power Museum (demo)';

export const DEMO_SCRIPT = [
  {
    ja: '皆さん、浜岡原子力館へようこそ。私は今日のガイドの田中です。',
    he: 'ברוכים הבאים למוזיאון האנרגיה הגרעינית בהמאוקה. אני טנאקה, המדריך שלכם היום.',
    en: 'Welcome, everyone, to the Hamaoka Nuclear Power Museum. I\u2019m Tanaka, your guide today.',
  },
  {
    ja: 'この模型は原子炉の実物大の模型で、高さは約二十メートルあります。',
    he: 'הדגם הזה הוא דגם בגודל טבעי של כור גרעיני, וגובהו כעשרים מטר.',
    en: 'This is a full-size model of a nuclear reactor, about twenty meters tall.',
  },
  {
    ja: '二〇一一年の地震のあと、海岸に高さ二十二メートルの防波壁を作りました。',
    he: 'אחרי רעידת האדמה של 2011 בנו על החוף חומת מגן מפני גלים בגובה 22 מטר.',
    en: 'After the 2011 earthquake, a 22-meter seawall was built along the coast.',
  },
  {
    ja: '現在、発電所は運転していませんが、安全対策の工事は続いています。',
    he: 'כרגע תחנת הכוח לא פועלת, אבל עבודות הבטיחות עדיין נמשכות.',
    en: 'The power plant isn\u2019t running right now, but the safety work is still going on.',
  },
  {
    ja: '二階の展望台からは御前崎の海がよく見えますので、ぜひ行ってみてください。',
    he: 'מתצפית הקומה השנייה רואים היטב את הים של אומאזאקי, אז כדאי מאוד לעלות.',
    en: 'You can see the Omaezaki sea well from the second-floor lookout, so do go up.',
  },
  {
    ja: '見学は十一時までです。トイレは入口の右側にあります。',
    he: 'הביקור נמשך עד 11:00. השירותים נמצאים מימין לכניסה.',
    en: 'The visit runs until 11:00. The restrooms are to the right of the entrance.',
  },
];

// The steps the demo plays for one line: the Japanese (src) growing a few characters
// at a time, a faded early translation partway, then the settled line.
export function demoSteps(line, { charsPerStep = 3 } = {}) {
  const steps = [];
  const total = line.ja.length;
  const early = Math.floor(total * 0.6);
  let shownEarly = false;
  for (let n = charsPerStep; n < total; n += charsPerStep) {
    const step = { src: line.ja.slice(0, n), final: false };
    if (!shownEarly && n >= early) {
      shownEarly = true;
      step.he = cutWords(line.he, 0.55);
      step.en = cutWords(line.en, 0.55);
    }
    steps.push(step);
  }
  steps.push({ src: line.ja, final: true });
  steps.push({ src: line.ja, final: true, done: true, he: line.he, en: line.en });
  return steps;
}

function cutWords(text, share) {
  const words = text.split(' ');
  return words.slice(0, Math.max(1, Math.round(words.length * share))).join(' ') + '\u2026';
}

// Reading a booking confirmation email by rules, with no AI: what kind of booking
// it is, its booking number, its dates and flight numbers, and which plan item of
// the trip it belongs to. Used by index.ts; tested by tests/trip-mail.test.mjs.
//
// It reads English, Hebrew and Japanese date and label formats that booking sites
// commonly use. When it isn't sure which item an email is for, it says so, and the
// email waits on the trip as "not placed yet" for someone to place it.

export type Item = { id: string; day: string | null; at?: string | null; title: string; place?: string | null };
export type Trip = { starts_on?: string | null; ends_on?: string | null };
export type Kind = "flight" | "hotel" | "train" | "cruise" | "car" | "ticket" | "other";
export type Reading = {
  kind: Kind;
  booking_ref: string | null;
  dates: string[];
  flights: string[];
  plan_id: string | null;
  note: string | null;
  score?: number;
};

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const ENTITIES: Record<string, string> = { nbsp: " ", amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'" };

export function htmlToText(html: string): string {
  return (html || "")
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table|section)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " \t ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(#\d+|#x[0-9a-f]+|[a-z0-9]+);/gi, (m, e: string) => {
      const k = e.toLowerCase();
      if (k in ENTITIES) return ENTITIES[k];
      if (k.startsWith("#x")) return String.fromCodePoint(parseInt(k.slice(2), 16));
      if (k.startsWith("#")) return String.fromCodePoint(parseInt(k.slice(1), 10));
      return m;
    })
    .replace(/[ \t\u00a0]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

export function cleanSubject(subject: string): string {
  return (subject || "").replace(/^\s*((fwd?|fw|re|הועבר|השב)\s*:\s*)+/i, "").trim();
}

const fold = (s: string) => (s || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
const HE_MONTHS: Record<string, number> = {
  "ינואר": 1, "פברואר": 2, "מרץ": 3, "מרס": 3, "אפריל": 4, "מאי": 5, "יוני": 6, "יולי": 7,
  "אוגוסט": 8, "ספטמבר": 9, "אוקטובר": 10, "נובמבר": 11, "דצמבר": 12,
};
const MON = "(jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec)[a-z]*\\.?";

function iso(y: number, m: number, d: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1) return null;
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function shift(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

// A year for a date written without one: the trip's, or the next one after it starts.
function guessYear(m: number, trip: Trip): number {
  const start = trip.starts_on || trip.ends_on;
  if (!start) return new Date().getUTCFullYear();
  const [y, sm] = start.split("-").map(Number);
  return m < sm - 1 ? y + 1 : y;
}

// Every date in the text, in the order they appear, each once. With trip dates,
// only dates from two days before the trip to two days after it are kept.
export function findDates(text: string, trip: Trip = {}): string[] {
  const found: { at: number; date: string }[] = [];
  const add = (at: number, date: string | null) => { if (date) found.push({ at, date }); };
  const t = text || "";
  const inTrip = (d: string) => !trip.starts_on || !trip.ends_on ||
    (d >= shift(trip.starts_on, -2) && d <= shift(trip.ends_on, 2));
  let m: RegExpExecArray | null;

  const ymd = /\b(20\d\d)[-/.](\d{1,2})[-/.](\d{1,2})\b/g;
  while ((m = ymd.exec(t))) add(m.index, iso(+m[1], +m[2], +m[3]));

  const ja = /(?:(20\d\d)\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
  while ((m = ja.exec(t))) add(m.index, iso(m[1] ? +m[1] : guessYear(+m[2], trip), +m[2], +m[3]));

  const dmy = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[\\s\\-.]*(?:of\\s+)?${MON}(?:[\\s\\-.,']*(20\\d\\d|\\d\\d)(?![\\d:]))?`, "gi");
  while ((m = dmy.exec(t))) {
    const mon = MONTHS[m[2].toLowerCase()];
    add(m.index, iso(m[3] ? +m[3] : guessYear(mon, trip), mon, +m[1]));
  }

  const mdy = new RegExp(`\\b${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?![:.]\\d)(?:,?\\s*(20\\d\\d))?`, "gi");
  while ((m = mdy.exec(t))) {
    const mon = MONTHS[m[1].toLowerCase()];
    add(m.index, iso(m[3] ? +m[3] : guessYear(mon, trip), mon, +m[2]));
  }

  const he = new RegExp(`(\\d{1,2})\\s*(?:ב|ל)?\\s*(${Object.keys(HE_MONTHS).join("|")})(?:\\s*,?\\s*(20\\d\\d))?`, "g");
  while ((m = he.exec(t))) {
    const mon = HE_MONTHS[m[2]];
    add(m.index, iso(m[3] ? +m[3] : guessYear(mon, trip), mon, +m[1]));
  }
  // Hebrew text taken out of a PDF can come out letter by letter backwards
  // ("2027 לירפאב 8" for "8 באפריל 2027").
  const reversed = Object.keys(HE_MONTHS).map((k) => [...k].reverse().join(""));
  const heBack = new RegExp(`(?:(20\\d\\d)\\s*,?\\s*)?(${reversed.join("|")})(?:ב|ל)?\\s*(\\d{1,2})(?!\\d)`, "g");
  while ((m = heBack.exec(t))) {
    const mon = HE_MONTHS[[...m[2]].reverse().join("")];
    add(m.index, iso(m[1] ? +m[1] : guessYear(mon, trip), mon, +m[3]));
  }

  // 08/04/2027: day first (as in Israel and Europe), unless that can't be a date,
  // or only the month-first reading falls in the trip.
  const num = /\b(\d{1,2})[/.](\d{1,2})[/.](20\d\d|\d\d)\b/g;
  while ((m = num.exec(t))) {
    const a = +m[1], b = +m[2], y = +m[3];
    const dayFirst = iso(y, b, a);
    const monthFirst = iso(y, a, b);
    if (dayFirst && (inTrip(dayFirst) || !monthFirst || !inTrip(monthFirst))) add(m.index, dayFirst);
    else add(m.index, monthFirst);
  }

  const seen = new Set<string>();
  return found.sort((x, y) => x.at - y.at).map((f) => f.date)
    .filter((d) => inTrip(d) && !seen.has(d) && (seen.add(d), true));
}

// ---------------------------------------------------------------------------
// Booking number, flights, kind
// ---------------------------------------------------------------------------

const REF_LABELS = [
  /(?:booking|confirmation|reservation|order|itinerary|trip)\s*(?:ref(?:erence)?|code|number|no\.?|nr\.?|#|id)\s*(?:is)?\s*[:#.\-]?\s*([A-Za-z0-9][A-Za-z0-9-]{4,19})/gi,
  /(?:pnr|record\s+locator|airline\s+(?:booking\s+)?ref(?:erence)?|e-?ticket\s+(?:number|no\.?))\s*[:#.\-]?\s*([A-Za-z0-9][A-Za-z0-9-]{4,19})/gi,
  /(?:מספר\s+הזמנה|מס['׳]?\s*הזמנה|קוד\s+הזמנה|מספר\s+אישור|אסמכתא)\s*[:#.\-]?\s*([A-Za-z0-9][A-Za-z0-9-]{3,19})/g,
  /(?:予約番号|予約コード|確認番号|お申込番号)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9-]{3,19})/g,
];
const NOT_REFS = new Set(["NUMBER", "DETAILS", "CONFIRMED", "CONFIRMATION", "REFERENCE", "BELOW", "ABOVE", "PLEASE", "YOUR"]);

export function findRef(text: string): string | null {
  const t = text || "";
  let best: { at: number; ref: string } | null = null;
  for (const re of REF_LABELS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(t))) {
      const ref = m[1].replace(/-+$/, "");
      // A booking number is in capitals or digits, and has a digit unless it's a 6-letter PNR.
      if (!/^[A-Z0-9-]+$/.test(ref) || NOT_REFS.has(ref)) continue;
      if (!/\d/.test(ref) && !/^[A-Z]{6}$/.test(ref)) continue;
      if (!best || m.index < best.at) best = { at: m.index, ref };
    }
  }
  return best?.ref || null;
}

// Flight numbers like EY 871 or LY081 (two-character airline code, then 1-4 digits).
export function findFlights(text: string): string[] {
  const out = new Set<string>();
  const re = /\b(?:flight|flt|טיסה|便)?\s*\b([A-Z][A-Z0-9]|[A-Z0-9][A-Z])\s?(\d{2,4})\b/g;
  let m: RegExpExecArray | null;
  const t = text || "";
  while ((m = re.exec(t))) {
    const code = m[1];
    if (!/[A-Z]/.test(code) || /^(NO|TO|AT|ON|IN|OF|ID|PM|AM|UP|OR|BY|MY|IS|IT|GO|JR|RM|NR|PO|ST|TV|US|UK|EU|CO|MR|MS)$/.test(code)) continue;
    // Only when it looks like a flight: next to the word flight, or among flight words.
    const around = t.slice(Math.max(0, m.index - 40), m.index + m[0].length + 40);
    if (!/flight|flt|depart|arriv|boarding|gate|terminal|טיסה|便|航空/i.test(around)) continue;
    out.add(`${code}${m[2]}`);
  }
  return [...out];
}

const KIND_WORDS: Record<Exclude<Kind, "other">, RegExp> = {
  flight: /\b(flights?|airlines?|airways|boarding pass|e-?ticket|itinerary receipt|departure|arrival|pnr|baggage|airport)\b|טיסה|טיסות|航空|搭乗/gi,
  hotel: /\b(hotels?|check-?in|check-?out|rooms?|nights?|guests?|booking\.com|agoda|ryokan|accommodation|property|apartment|suites?)\b|מלון|לינה|חדר|לילות|אורחים|צ['׳]ק[-\s]?(?:אין|אאוט)|ןיא[-\s]?ק['׳]צ|ホテル|宿泊|旅館|チェックイン/gi,
  train: /\b(trains?|rail(?:way)?|shinkansen|jr pass|platform|seat reservation|car no|smart ex|ekinet|station)\b|רכבת|新幹線|列車|乗車/gi,
  cruise: /\b(cruises?|ship|cabin|stateroom|embark\w*|disembark\w*|sail(?:ing)?|holland america|princess cruises|royal caribbean)\b|שייט|קרוז|クルーズ/gi,
  car: /\b(car rental|rent(?:al)? a car|pick-?up location|drop-?off|vehicle)\b|השכרת רכב|レンタカー/gi,
  ticket: /\b(tickets?|admission|entry|museum|tour|attraction|qr code|voucher|event)\b|כרטיס|כרטיסים|入場|チケット/gi,
};

export function findKind(subject: string, text: string): Kind {
  let best: Kind = "other";
  let bestScore = 1;
  for (const [kind, re] of Object.entries(KIND_WORDS) as [Exclude<Kind, "other">, RegExp][]) {
    const count = (s: string) => (s.match(re) || []).length;
    // The subject says the most; a generic "ticket" counts for less than a specific kind.
    let score = count(subject) * 4 + Math.min(count(text), 8);
    if (kind === "ticket") score = Math.floor(score / 2);
    if (score > bestScore) { best = kind; bestScore = score; }
  }
  return best;
}

// What a plan item looks like, from its own words.
export function itemKind(item: Item): Kind | null {
  const s = fold(`${item.title} ${item.place || ""}`);
  if (/\b(flight|landing|fly|airport)\b|טיסה/.test(s)) return "flight";
  if (/\b(hotel|ryokan|hostel|check-?in|airbnb)\b|מלון/.test(s)) return "hotel";
  if (/\b(train|shinkansen|rail)\b|רכבת/.test(s)) return "train";
  if (/\b(cruise|ship|board the|westerdam|docking|sails)\b|שייט|קרוז/.test(s)) return "cruise";
  if (/\b(car rental|rent a car)\b/.test(s)) return "car";
  return null;
}

// ---------------------------------------------------------------------------
// Which plan item
// ---------------------------------------------------------------------------

const STOP = new Set(["from", "with", "until", "visit", "hotel", "train", "flight", "station", "street", "park",
  "market", "the", "and", "japan", "tokyo", "osaka", "kyoto", "board", "leave", "back", "drive", "head", "towards",
  "free", "time", "late", "lunch", "near", "area", "international", "terminal", "airport", "shopping", "little"]);

function words(item: Item): string[] {
  const out = new Set<string>();
  for (const w of fold(`${item.title} ${item.place || ""}`).split(/[^\p{L}\p{N}]+/u)) {
    if (w.length >= 4 && !STOP.has(w) && !/^\d+$/.test(w)) out.add(w);
  }
  return [...out];
}

export function scoreItem(item: Item, r: { kind: Kind; dates: string[]; flights: string[] }, hay: string): number {
  let score = 0;
  if (item.day && r.dates.includes(item.day)) score += 3;
  if (item.day && r.dates[0] === item.day) score += 1;
  const k = itemKind(item);
  if (k && r.kind !== "other") score += k === r.kind ? 3 : -2;
  const titleCodes = fold(item.title).toUpperCase().replace(/\s+/g, "");
  if (r.flights.some((f) => titleCodes.includes(f))) score += 6;
  let hits = 0;
  for (const w of words(item)) if (hits < 3 && hay.includes(w)) hits += 1;
  score += hits * 2;
  return score;
}

const MIN_SCORE = 6;

export function readConfirmation(
  mail: { subject: string; text: string },
  trip: Trip,
  items: Item[],
): Reading {
  const subject = cleanSubject(mail.subject);
  const text = mail.text || "";
  const all = `${subject}\n${text}`;
  const kind = findKind(subject, text);
  const dates = findDates(all, trip);
  const flights = kind === "flight" ? findFlights(all) : [];
  const booking_ref = findRef(all);
  const hay = fold(all);
  const scored = items
    .map((item) => ({ item, score: scoreItem(item, { kind, dates, flights }, hay) }))
    .filter((s) => s.score >= MIN_SCORE)
    .sort((a, b) => b.score - a.score || (a.item.day || "9").localeCompare(b.item.day || "9"));

  const base = { kind, booking_ref, dates, flights };
  if (!scored.length) return { ...base, plan_id: null, note: "No plan item matched" };
  const [top, second] = scored;
  // A round trip or a rail pass: several legs of the same kind, each on a day the
  // email names. The email goes on the first leg, and says which others it covers.
  const legs = ["flight", "train", "cruise"].includes(kind)
    ? scored.filter((s) => itemKind(s.item) === kind && s.item.day && dates.includes(s.item.day))
    : [];
  if (legs.length >= 2 && new Set(legs.map((s) => s.item.day)).size === legs.length) {
    legs.sort((a, b) => (a.item.day || "").localeCompare(b.item.day || ""));
    return {
      ...base, plan_id: legs[0].item.id, score: legs[0].score,
      note: `Also covers: ${legs.slice(1).map((s) => s.item.title).join("; ")}`.slice(0, 300),
    };
  }
  if (!second || top.score - second.score >= 2) {
    return { ...base, plan_id: top.item.id, note: null, score: top.score };
  }
  return { ...base, plan_id: null, note: `Could be: ${top.item.title} or ${second.item.title}`.slice(0, 300) };
}

// ---------------------------------------------------------------------------
// Attachments: which to keep, and which look like a QR code
// ---------------------------------------------------------------------------

// Width and height of a PNG, GIF or JPEG, from its first bytes.
export function imageSize(bytes: Uint8Array): { w: number; h: number } | null {
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return { w: v.getUint32(16), h: v.getUint32(20) };
  }
  if (bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { w: bytes[6] | (bytes[7] << 8), h: bytes[8] | (bytes[9] << 8) };
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1];
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { h: (bytes[i + 5] << 8) | bytes[i + 6], w: (bytes[i + 7] << 8) | bytes[i + 8] };
      }
      i += 2 + len;
    }
  }
  return null;
}

export type Attachment = { name: string; mime: string; bytes: Uint8Array; inline: boolean };
export type Keep = { name: string; mime: string; bytes: Uint8Array; show_as: "pass" | "doc" };

const KEEP_MIME = new Set(["application/pdf", "image/png", "image/jpeg", "image/gif", "image/webp", "image/heic", "image/heif"]);
const MAX_FILE = 15 * 1024 * 1024;

// PDFs and pictures that are attached; pictures in the email's body only when they
// are square, like a QR code (logos and banners are left out).
export function pickAttachments(list: Attachment[], max = 10): Keep[] {
  const out: Keep[] = [];
  let total = 0;
  for (const a of list) {
    let mime = (a.mime || "").toLowerCase().split(";")[0].trim();
    if (mime === "image/jpg") mime = "image/jpeg";
    if (mime === "application/octet-stream" && /\.pdf$/i.test(a.name)) mime = "application/pdf";
    if (!KEEP_MIME.has(mime) || a.bytes.length > MAX_FILE || a.bytes.length < 200) continue;
    let show_as: "pass" | "doc" = "doc";
    if (mime.startsWith("image/")) {
      const size = imageSize(a.bytes);
      const square = !!size && size.w >= 90 && size.h >= 90 && Math.abs(size.w - size.h) <= Math.max(size.w, size.h) * 0.15;
      const named = /qr|barcode|ticket|pass|boarding/i.test(a.name);
      if (a.inline && !square && !named) continue;
      show_as = square || named ? "pass" : "doc";
    }
    if (total + a.bytes.length > 25 * 1024 * 1024) break;
    total += a.bytes.length;
    out.push({ name: (a.name || "file").slice(0, 200), mime, bytes: a.bytes, show_as });
    if (out.length >= max) break;
  }
  return out;
}

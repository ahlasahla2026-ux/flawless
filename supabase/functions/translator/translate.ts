// What the translator asks of the translation model, and how its answer is checked.
// Kept apart from index.ts so the prompt can be read on its own.

export const TRANSLATE_PROMPT = `You translate a Japanese tour guide, live, for an Israeli family travelling in Japan.
The Japanese text comes from speech recognition, a sentence or part of one at a time.

Translate it into natural spoken Hebrew and into natural English, the way a good human interpreter would say it.

Rules:
- Translate only what was said. Never add facts, explanations or politeness that aren't in the Japanese.
- Keep numbers, prices, dates, times, measurements, names and negations exactly right. Write numbers as digits.
- Keep proper names of places and people as they are usually written in English (e.g. Omaezaki, Hamaoka), and in Hebrew letters in the Hebrew.
- Use the context (where the family is, what the guide said just before) only to choose the right words and to fix an obvious speech-recognition mistake. If a word is unclear, translate what you hear rather than guess.
- When "partial" is true the guide is still mid-sentence: translate the fragment as it stands, don't guess how it ends, and end it with "…".
- Hebrew: modern, everyday, gender-neutral where you can (plural "you"). English: plain and short.
- If the text is only a filler sound or noise, return empty strings.`;

export const TRANSLATE_SCHEMA = {
  type: "object",
  properties: {
    he: { type: "string" },
    en: { type: "string" },
  },
  required: ["he", "en"],
  additionalProperties: false,
};

export const MAX_TEXT = 600;      // characters of Japanese in one request
export const MAX_RECENT = 4;      // earlier lines sent as context

export type Recent = { ja: string; he?: string; en?: string };
export type Place = { trip?: string | null; destination?: string | null; title?: string | null; place?: string | null; notes?: string | null; day?: string | null };

const clip = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "";

export function cleanRecent(value: unknown): Recent[] {
  if (!Array.isArray(value)) return [];
  return value.slice(-MAX_RECENT).map((r) => ({
    ja: clip(r?.ja, 300), he: clip(r?.he, 400), en: clip(r?.en, 400),
  })).filter((r) => r.ja);
}

// The user turn: context first, the line to translate last.
export function buildRequest(text: string, partial: boolean, place: Place, recent: Recent[]) {
  return JSON.stringify({
    context: {
      trip: clip(place.trip, 120) || undefined,
      country_or_destination: clip(place.destination, 120) || undefined,
      current_stop: clip(place.title, 200) || undefined,
      address_or_place: clip(place.place, 200) || undefined,
      notes_about_stop: clip(place.notes, 500) || undefined,
      guide_said_just_before: recent.length ? recent : undefined,
    },
    partial,
    japanese: text,
  });
}

export function readTranslation(raw: unknown): { he: string; en: string } {
  if (!raw || typeof raw !== "object") throw new Error("not an object");
  const { he, en } = raw as { he?: unknown; en?: unknown };
  if (typeof he !== "string" || typeof en !== "string") throw new Error("missing fields");
  return { he: clip(he, 2000), en: clip(en, 2000) };
}

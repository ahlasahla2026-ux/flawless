// flawless: Live Guide translator (server side).
//
// The page calls this with the signed-in person's token and { action, trip_id, ... }:
//   status    -> what is switched on, and how many minutes are left today for this trip
//   start     -> a single-use ElevenLabs token, so the host phone can stream the speaker's
//                voice straight to ElevenLabs Scribe; the ElevenLabs key never leaves here
//   translate -> { text, lang, partial, item_id?, recent[] } -> { he, en }: one translation per
//                segment, shared with every phone on the trip's channel
//   usage     -> { seconds }: the host reports how much audio it streamed
// The speaker can be anyone (a guide, a seller, someone on the street), in any of the languages in translate.ts.
// Every action first checks that the person may open the trip (public.can_open_activity,
// run as that person), and every paid call is counted in public.translator_usage against
// a daily limit per trip.
//
// Secrets (Supabase: Edge Functions > Secrets). Nothing paid runs until they're set:
//   ELEVENLABS_API_KEY       speech to text (ElevenLabs Scribe v2 Realtime)
//   TRANSLATE_PROVIDER       "claude" turns translation on; anything else leaves it off
//   ANTHROPIC_API_KEY        used for translation only when TRANSLATE_PROVIDER is "claude"
//   TRANSLATE_MODEL          optional, default claude-haiku-5-5
//   TRANSLATOR_DAILY_MINUTES optional, default 180 (audio minutes per trip per 24 hours)
//   TRANSLATE_DAILY_CHARS    optional, default 100000 (characters translated per trip per 24 hours)
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { buildRequest, cleanRecent, MAX_TEXT, readLanguage, readTranslation, TRANSLATE_PROMPT, TRANSLATE_SCHEMA, type Place } from "./translate.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const STT_MODEL = "scribe_v2_realtime";
const SESSION_SECONDS = 3600;          // one Scribe connection; the page reconnects after it
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (status: number, error: string, message: string) => reply(status, { error, message });
const env = (name: string) => (Deno.env.get(name) || "").trim();
const num = (name: string, fallback: number) => {
  const n = Number(env(name));
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});

// Who may use which trip, remembered for a few minutes so a translation doesn't wait on it.
const allowed = new Map<string, number>();
async function mayUse(token: string, userId: string, tripId: string) {
  const key = `${userId}:${tripId}`;
  if ((allowed.get(key) ?? 0) > Date.now()) return true;
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const [{ data: ok }, { data: trip }] = await Promise.all([
    asUser.rpc("can_open_activity", { p_activity: tripId }),
    service.from("activities").select("id").eq("id", tripId).eq("type", "trip").maybeSingle(),
  ]);
  if (ok !== true || !trip) return false;
  allowed.set(key, Date.now() + 5 * 60_000);
  return true;
}

async function usedToday(tripId: string, kind: "listen" | "translate") {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data, error } = await service.from("translator_usage").select("amount")
    .eq("activity_id", tripId).eq("kind", kind).gte("at", since);
  if (error) throw error;
  return (data || []).reduce((sum, r) => sum + (r.amount || 0), 0);
}

// tokens: what a translation used, from Claude's answer (0031), for the trip's cost estimate.
const log = (tripId: string, userId: string, kind: "listen" | "translate", amount: number, provider: string,
  tokens: { in_tokens?: number; out_tokens?: number } = {}) =>
  service.from("translator_usage").insert({ activity_id: tripId, user_id: userId, kind, amount, provider, ...tokens });

const translateOn = () => env("TRANSLATE_PROVIDER") === "claude" && !!env("ANTHROPIC_API_KEY");

async function placeFor(tripId: string, itemId: unknown): Promise<Place> {
  const [act, details, item] = await Promise.all([
    service.from("activities").select("name").eq("id", tripId).maybeSingle(),
    service.from("trip_details").select("destination").eq("activity_id", tripId).maybeSingle(),
    typeof itemId === "string" && UUID.test(itemId)
      ? service.from("trip_plan").select("title, place, notes, day").eq("id", itemId).eq("activity_id", tripId).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  return { trip: act.data?.name, destination: details.data?.destination, ...(item.data || {}) };
}

let anthropic: Anthropic | null = null;
async function translate(text: string, lang: string, partial: boolean, place: Place, recent: ReturnType<typeof cleanRecent>) {
  anthropic ||= new Anthropic({ apiKey: env("ANTHROPIC_API_KEY"), timeout: 20_000, maxRetries: 1 });
  const response = await anthropic.messages.create({
    model: env("TRANSLATE_MODEL") || "claude-haiku-5-5",
    max_tokens: 1500,
    system: TRANSLATE_PROMPT,
    // Short sentences, and every second counts: no thinking, low effort.
    thinking: { type: "disabled" },
    output_config: { effort: "low", format: { type: "json_schema", schema: TRANSLATE_SCHEMA } },
    messages: [{ role: "user", content: buildRequest(text, lang, partial, place, recent) }],
  // deno-lint-ignore no-explicit-any
  } as any);
  if (response.stop_reason === "refusal") throw new Error("refusal");
  const block = response.content.find((b: { type: string }) => b.type === "text") as { text: string } | undefined;
  const u = response.usage || {};
  return {
    out: readTranslation(JSON.parse(block?.text ?? "")),
    tokens: {
      in_tokens: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
      out_tokens: u.output_tokens || 0,
    },
  };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "method", "POST only");

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who, error: whoError } = await service.auth.getUser(token);
  if (whoError || !who?.user) return fail(401, "sign_in", "Please sign in again.");
  const userId = who.user.id;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail(400, "bad_request", "Bad request");
  }
  const tripId = typeof body.trip_id === "string" ? body.trip_id : "";
  if (!UUID.test(tripId)) return fail(400, "bad_request", "Bad request");
  if (!(await mayUse(token, userId, tripId))) return fail(403, "not_on_trip", "You're not on this trip.");

  const minutesLimit = num("TRANSLATOR_DAILY_MINUTES", 180);
  const charsLimit = num("TRANSLATE_DAILY_CHARS", 100_000);

  try {
    switch (body.action) {
      case "status": {
        const seconds = await usedToday(tripId, "listen");
        return reply(200, {
          listen: !!env("ELEVENLABS_API_KEY"),
          translate: translateOn(),
          minutes_left: Math.max(0, Math.floor(minutesLimit - seconds / 60)),
        });
      }

      case "start": {
        const key = env("ELEVENLABS_API_KEY");
        if (!key) return fail(503, "no_listen", "Speech to text isn't connected yet.");
        const seconds = await usedToday(tripId, "listen");
        if (seconds >= minutesLimit * 60) return fail(429, "limit", "Today's translator minutes for this trip are used up.");
        const res = await fetch(
          `https://api.elevenlabs.io/v1/single-use-token/realtime_scribe?max_session_duration_seconds=${SESSION_SECONDS}`,
          { method: "POST", headers: { "xi-api-key": key } },
        );
        if (res.status === 401 || res.status === 403) return fail(503, "no_listen", "ElevenLabs didn't accept the key.");
        if (!res.ok) return fail(502, "listen_failed", "ElevenLabs didn't answer. Try again in a moment.");
        const { token: sttToken } = await res.json();
        if (typeof sttToken !== "string") return fail(502, "listen_failed", "ElevenLabs didn't answer. Try again in a moment.");
        return reply(200, {
          token: sttToken,
          model: STT_MODEL,
          translate: translateOn(),
          minutes_left: Math.max(0, Math.floor(minutesLimit - seconds / 60)),
        });
      }

      case "usage": {
        const seconds = Math.round(Number(body.seconds));
        if (!Number.isFinite(seconds) || seconds <= 0) return reply(200, { ok: true });
        await log(tripId, userId, "listen", Math.min(seconds, 300), `elevenlabs:${STT_MODEL}`);
        return reply(200, { ok: true });
      }

      case "translate": {
        if (!translateOn()) return fail(503, "translate_off", "Translation isn't switched on yet.");
        const text = typeof body.text === "string" ? body.text.trim().slice(0, MAX_TEXT) : "";
        if (!text) return reply(200, { he: "", en: "" });
        if ((await usedToday(tripId, "translate")) >= charsLimit) {
          return fail(429, "limit", "Today's translations for this trip are used up.");
        }
        const started = Date.now();
        const place = await placeFor(tripId, body.item_id);
        const { out, tokens } = await translate(text, readLanguage(body.lang), body.partial === true, place, cleanRecent(body.recent));
        await log(tripId, userId, "translate", text.length, `claude:${env("TRANSLATE_MODEL") || "claude-haiku-5-5"}`, tokens);
        return reply(200, { ...out, ms: Date.now() - started });
      }

      default:
        return fail(400, "bad_request", "Bad request");
    }
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return fail(503, "translate_off", "The translation key was refused.");
    if (error instanceof Anthropic.RateLimitError) return fail(429, "busy", "Too busy right now. Trying again.");
    if (error instanceof Anthropic.APIError) return fail(502, "translate_failed", "That line couldn't be translated.");
    if (error instanceof SyntaxError || (error instanceof Error && error.message === "refusal")) {
      return fail(502, "translate_failed", "That line couldn't be translated.");
    }
    console.error(error);
    return fail(500, "failed", "Something went wrong.");
  }
});

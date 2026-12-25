// flawless: "Ask about the trip" (server side).
//
// The trip screen calls this with the signed-in person's token and
//   { trip_id, question, history: [{role, text}], tz }  ->  { answer, item_ids, added, changes, left }
// or { trip_id, action: "status" }                      ->  { on, left }
//
// Only a planner on the trip (or the admin) may ask: public.can_plan_trip, run as that
// person (0029). The function then reads that one trip, and nothing from any other trip,
// through the service-role-only functions of 0030: its dates, plan, and the text of its
// confirmations (emailed .txt files and PDFs; a PDF is read once and its text kept in
// public.trip_file_text), and its to-do list. That goes to Claude with the question. Pictures are
// named, not read. When the question asks to add something to the to-do list, the answer carries
// the new tasks and they're added for this trip (trip_todo_add_from_chat, 0032): `added`. When it asks to
// change the plan, the answer carries the suggested `changes`, and nothing is changed here: the page shows
// each one, and the planner approves it there and the page writes it as them (trip_plan's own rules, 0029).
//
// Each trip has a daily number of questions (public.trip_ask_usage): a question that
// failed doesn't count. The question and the answer aren't kept.
//
// Secrets (Supabase: Edge Functions > Secrets):
//   ANTHROPIC_API_KEY   the same key the translator uses; without it the chat says it's off
//   TRIP_ASK_MODEL      optional, default claude-haiku-5-5
//   TRIP_ASK_DAILY      optional, default 40 (questions per trip per 24 hours)
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { extractText, getDocumentProxy } from "npm:unpdf@3.1.0";
import {
  ASK_PROMPT, ASK_SCHEMA, buildContext, buildMessages, cleanHistory, clip, type Context, MAX_QUESTION,
  readable, readAnswer, todayIn,
} from "./ask.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const BUCKET = "trip-files";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NEW_READS = 6;            // files read for the first time in one question (the rest next time)

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (status: number, error: string, message: string) => reply(status, { error, message });
const env = (name: string) => (Deno.env.get(name) || "").trim();
const num = (name: string, fallback: number) => {
  const n = Number(env(name));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};
const model = () => env("TRIP_ASK_MODEL") || "claude-haiku-5-5";

const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function mayPlan(token: string, tripId: string) {
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data } = await asUser.rpc("can_plan_trip", { p_trip: tripId });
  return data === true;
}

async function usedToday(tripId: string) {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count } = await service.from("trip_ask_usage").select("id", { count: "exact", head: true })
    .eq("activity_id", tripId).gte("asked_at", since).not("ok", "is", false);
  return count || 0;
}

export async function pdfText(bytes: Uint8Array): Promise<string> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return String(text || "");
  } catch {
    return "";
  }
}

// Read the words of files not read before, and keep them for next time.
async function readNewFiles(ctx: Context) {
  const unread = (ctx.files || []).filter((f) => readable(f) && !f.has_text).slice(0, NEW_READS);
  await Promise.all(unread.map(async (f) => {
    const { data } = await service.storage.from(BUCKET).download(f.path);
    if (!data) return;
    const text = clip(f.mime === "application/pdf" ? await pdfText(new Uint8Array(await data.arrayBuffer())) : await data.text(), 20_000);
    f.text = text;
    f.has_text = true;
    await service.rpc("trip_file_text_save", { p_file: f.id, p_text: text });
  }));
}

let anthropic: Anthropic | null = null;

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "method", "POST only");

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who, error: whoError } = await service.auth.getUser(token);
  if (whoError || !who?.user) return fail(401, "sign_in", "Please sign in again.");

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail(400, "bad_request", "Bad request");
  }
  const tripId = typeof body.trip_id === "string" ? body.trip_id : "";
  if (!UUID.test(tripId)) return fail(400, "bad_request", "Bad request");
  if (!(await mayPlan(token, tripId))) return fail(403, "not_planner", "Only the trip's planners can ask about it.");

  const limit = num("TRIP_ASK_DAILY", 40);
  const on = !!env("ANTHROPIC_API_KEY");
  if (body.action === "status") return reply(200, { on, left: Math.max(0, limit - await usedToday(tripId)) });
  if (!on) return fail(503, "ask_off", "Asking isn't switched on yet.");

  const question = clip(body.question, MAX_QUESTION);
  if (!question) return fail(400, "bad_request", "Type a question first.");

  const { data: claim, error: claimError } = await service.rpc("trip_ask_claim", {
    p_trip: tripId, p_user: who.user.id, p_limit: limit,
  });
  if (claimError) return fail(500, "failed", "Something went wrong.");
  if (claim === null) return fail(429, "limit", `This trip has asked ${limit} questions in the last 24 hours. Try again later.`);

  let inTokens = 0;
  let outTokens = 0;
  try {
    const { data: ctx, error } = await service.rpc("trip_ask_context", { p_trip: tripId });
    if (error || !ctx) throw new Error("no trip");
    await readNewFiles(ctx as Context);
    const context = buildContext(ctx as Context, todayIn(body.tz));

    anthropic ||= new Anthropic({ apiKey: env("ANTHROPIC_API_KEY"), timeout: 45_000, maxRetries: 1 });
    const response = await anthropic.messages.create({
      model: model(),
      max_tokens: 4000,
      system: ASK_PROMPT,
      output_config: { effort: "low", format: { type: "json_schema", schema: ASK_SCHEMA } },
      messages: buildMessages(context, cleanHistory(body.history), question),
    // deno-lint-ignore no-explicit-any
    } as any);
    const u = response.usage || {};
    inTokens = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
    outTokens = u.output_tokens || 0;
    if (response.stop_reason === "refusal") throw new Error("refusal");
    const block = response.content.find((b: { type: string }) => b.type === "text") as { text: string } | undefined;
    const { add_todos, ...out } = readAnswer(JSON.parse(block?.text ?? ""), new Set(((ctx as Context).plan || []).map((p) => p.id)));
    let added: unknown[] = [];
    if (add_todos.length) {
      const { data } = await service.rpc("trip_todo_add_from_chat", { p_trip: tripId, p_user: who.user.id, p_todos: add_todos });
      added = Array.isArray(data) ? data : [];
    }
    const { data: used } = await service.rpc("trip_ask_done", {
      p_id: claim, p_in: inTokens, p_out: outTokens, p_model: model(), p_ok: true,
    });
    return reply(200, { ...out, added, left: Math.max(0, limit - (Number(used) || 0)) });
  } catch (error) {
    await service.rpc("trip_ask_done", { p_id: claim, p_in: inTokens, p_out: outTokens, p_model: model(), p_ok: false });
    if (error instanceof Anthropic.AuthenticationError) return fail(503, "ask_off", "The key for asking was refused.");
    if (error instanceof Anthropic.RateLimitError) return fail(429, "busy", "Too busy right now. Try again in a minute.");
    if (error instanceof Anthropic.APIError) return fail(502, "ask_failed", "No answer came back. Try again.");
    if (error instanceof SyntaxError || (error instanceof Error && error.message === "refusal")) {
      return fail(502, "ask_failed", "No answer came back. Try asking another way.");
    }
    console.error(error);
    return fail(500, "failed", "Something went wrong.");
  }
});

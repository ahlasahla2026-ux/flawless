// flawless: "Ask about the material" on a learning path (server side).
//
// A learning path's page calls this with the signed-in person's token and
//   { path_id, question, history: [{role, text}], tz, mode? }  ->  { answer, topic_ids, left }
// mode "tutor" ("תרגלו אותי בשיחה"): Claude leads a practice conversation, one question at a time, with
// the path's written questions and model answers too (0049), and a longer history.
// or { path_id, action: "status" }                      ->  { on, left }
//
// Anyone on the path (a student or a parent) or the admin may ask: public.path_ask_allowed, run
// as that person (0047). The function then reads that one path, and nothing from any other,
// through the service-role-only functions of 0047: its lessons, topics and study notes, the test
// date and plan, the asking person's progress per topic, and the text of the materials added to
// it. A material is read once and its text kept in public.path_file_text: a PDF's own text, or,
// for a photo or a scanned PDF, the text Claude copies out of it. The bank's questions and their
// right answers are never sent.
//
// Each path has a daily number of questions (public.path_ask_usage): a question that failed
// doesn't count. The question and the answer aren't kept. Each row notes its mode, the tutor's
// verdict on a practice answer and the topics it was about (0050), for the Parent tab's stats.
// The first message of a student's sitting (after 15 quiet minutes) sends the path's parents a phone
// notification (0051, alert.ts), with the app's push keys, as check-written does.
//
// Secrets (Supabase: Edge Functions > Secrets):
//   ANTHROPIC_API_KEY   the same key check-written and trip-ask use; without it the chat says it's off
//   PATH_ASK_MODEL      optional, default claude-haiku-5-5
//   PATH_ASK_DAILY      optional, default 150 (messages per path per 24 hours; a practice conversation
//                       is one message per answer)
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { extractText, getDocumentProxy } from "npm:unpdf@3.1.0";
import { encodeBase64 } from "jsr:@std/encoding@1/base64";
import {
  ASK_PROMPT, ASK_SCHEMA, buildContext, buildMessages, cleanHistory, clip, type Context, type FileRow, isPdf,
  hourIn, isPicture, MAX_QUESTION, MAX_TUTOR_HISTORY, READ_PROMPT, readable, readAnswer, todayIn, topicIds, TUTOR_PROMPT,
  TUTOR_SCHEMA,
} from "./ask.ts";
import { type ChatAlert, chatAlertText } from "./alert.ts";
import { sendPush, signingKey } from "./webpush.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const BUCKET = "path-files";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NEW_READS = 4;                    // materials read for the first time in one question (the rest next time)
const MAX_PICTURE = 3_700_000;          // bytes: Claude takes pictures up to 5 MB once in base64
const MAX_SCAN = 10_000_000;            // bytes: a scanned PDF sent to Claude to read

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (status: number, error: string, message: string) => reply(status, { error, message });
const env = (name: string) => (Deno.env.get(name) || "").trim();
const num = (name: string, fallback: number) => {
  const n = Number(env(name));
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
};
const model = () => env("PATH_ASK_MODEL") || "claude-haiku-5-5";

const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});

async function mayAsk(token: string, pathId: string) {
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}` } },
  });
  const { data } = await asUser.rpc("path_ask_allowed", { p_path: pathId });
  return data === true;
}

async function usedToday(pathId: string) {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count } = await service.from("path_ask_usage").select("id", { count: "exact", head: true })
    .eq("activity_id", pathId).gte("asked_at", since).not("ok", "is", false);
  return count || 0;
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return String(text || "");
  } catch {
    return "";
  }
}

const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const okEndpoint = (e: string) => { try { const u = new URL(e); return u.protocol === "https:" && PUSH_HOSTS.test(u.hostname); } catch { return false; } };
type Target = { endpoint: string; p256dh: string; auth: string };

// Tell the path's parents that a sitting started (0051). Any failure only means no notification.
async function alertParents(usageId: number) {
  try {
    const { data, error } = await service.rpc("path_chat_alert", { p_id: usageId });
    if (error || !data) return;
    const alert = data as ChatAlert;
    const { data: k } = await service.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
    const parents = alert.parents || [];
    const targets: Target[] = [];
    for (const p of parents) {
      const { data: t } = await service.rpc("reminder_targets", { p_user: p });
      for (const x of (t || []) as Target[]) if (!targets.some((y) => y.endpoint === x.endpoint)) targets.push(x);
    }
    let delivered = 0;
    const gone: string[] = [];
    if (k && targets.length) {
      const vapid = { publicKey: k.public_key, privateKey: k.private_key,
                      subject: env("VAPID_SUBJECT") || env("APP_URL") || env("SUPABASE_URL") };
      const key = await signingKey(vapid);
      const payload = JSON.stringify(chatAlertText(alert));
      await Promise.all(targets.map(async (t) => {
        if (!okEndpoint(t.endpoint)) { gone.push(t.endpoint); return; }
        try {
          const status = await sendPush(t, payload, vapid, { ttl: 3 * 3600, urgency: "normal", key });
          if (status >= 200 && status < 300) delivered++;
          else if (status === 404 || status === 410) gone.push(t.endpoint);
        } catch { /* one phone failing doesn't stop the others */ }
      }));
    }
    await service.rpc("path_chat_alert_sent", { p_id: usageId, p_parents: parents, p_phones: targets.length,
                                                p_delivered: delivered, p_gone: gone });
  } catch (error) {
    console.error("chat alert failed", error);
  }
}

let anthropic: Anthropic | null = null;
const client = () => (anthropic ||= new Anthropic({ apiKey: env("ANTHROPIC_API_KEY"), timeout: 45_000, maxRetries: 1 }));

// Tokens used while reading materials, added to the question's usage.
type Tally = { in: number; out: number };
function count(tally: Tally, usage: Record<string, number> | undefined) {
  const u = usage || {};
  tally.in += (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
  tally.out += u.output_tokens || 0;
}

// Claude copies the text out of a photo or a scanned PDF.
async function readWithClaude(f: FileRow, bytes: Uint8Array, tally: Tally): Promise<string> {
  const data = encodeBase64(bytes);
  const source = isPdf(f)
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data } }
    : { type: "image", source: { type: "base64", media_type: f.mime, data } };
  try {
    const response = await client().messages.create({
      model: model(),
      max_tokens: 8000,
      messages: [{ role: "user", content: [source, { type: "text", text: READ_PROMPT }] }],
    // deno-lint-ignore no-explicit-any
    } as any);
    count(tally, response.usage as Record<string, number>);
    const block = response.content.find((b: { type: string }) => b.type === "text") as { text: string } | undefined;
    return String(block?.text || "");
  } catch (error) {
    console.error("read failed", f.id, error instanceof Error ? error.message : error);
    return "";
  }
}

// Read the words of materials not read before, and keep them for next time.
async function readNewFiles(ctx: Context, tally: Tally) {
  const unread = (ctx.files || []).filter((f) => readable(f) && !f.has_text).slice(0, NEW_READS);
  await Promise.all(unread.map(async (f) => {
    const { data } = await service.storage.from(BUCKET).download(f.path);
    if (!data) return;
    const bytes = new Uint8Array(await data.arrayBuffer());
    let text = "";
    if (f.mime === "text/plain") text = new TextDecoder().decode(bytes);
    else if (isPdf(f)) {
      text = await pdfText(bytes);
      // Little or no text: a scan. Claude reads the pages.
      if (text.replace(/\s+/g, "").length < 80 && bytes.length <= MAX_SCAN) text = await readWithClaude(f, bytes, tally);
    } else if (isPicture(f) && bytes.length <= MAX_PICTURE) {
      text = await readWithClaude(f, bytes, tally);
    }
    text = clip(text, 20_000);
    if (!text) return; // tried again next time
    f.text = text;
    f.has_text = true;
    await service.rpc("path_file_text_save", { p_file: f.id, p_text: text });
  }));
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "method", "POST only");

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who, error: whoError } = await service.auth.getUser(token);
  if (whoError || !who?.user) return fail(401, "sign_in", "צריך להתחבר שוב.");

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail(400, "bad_request", "Bad request");
  }
  const pathId = typeof body.path_id === "string" ? body.path_id : "";
  if (!UUID.test(pathId)) return fail(400, "bad_request", "Bad request");
  if (!(await mayAsk(token, pathId))) return fail(403, "not_on_path", "רק מי שרשום למסלול יכול לשאול עליו.");

  const limit = num("PATH_ASK_DAILY", 150);
  const tutor = body.mode === "tutor";
  const on = !!env("ANTHROPIC_API_KEY");
  if (body.action === "status") return reply(200, { on, left: Math.max(0, limit - await usedToday(pathId)) });
  if (!on) return fail(503, "ask_off", "השאלות עוד לא מופעלות.");

  const question = clip(body.question, MAX_QUESTION);
  if (!question) return fail(400, "bad_request", "כתבו שאלה קודם.");

  const { data: claim, error: claimError } = await service.rpc("path_ask_claim", {
    p_path: pathId, p_user: who.user.id, p_limit: limit,
  });
  if (claimError) return fail(500, "failed", "משהו השתבש.");
  if (claim === null) return fail(429, "limit", `במסלול הזה כבר נשלחו ${limit} הודעות ב-24 השעות האחרונות. אפשר לנסות שוב מאוחר יותר.`);

  const tally: Tally = { in: 0, out: 0 };
  try {
    const { data: ctx, error } = await service.rpc("path_ask_context", { p_path: pathId, p_user: who.user.id });
    if (error || !ctx) throw new Error("no path");
    await readNewFiles(ctx as Context, tally);
    const context = buildContext(ctx as Context, todayIn(body.tz), tutor, tutor ? hourIn(body.tz) : null);

    const response = await client().messages.create({
      model: model(),
      max_tokens: 4000,
      system: tutor ? TUTOR_PROMPT : ASK_PROMPT,
      output_config: { effort: "low", format: { type: "json_schema", schema: tutor ? TUTOR_SCHEMA : ASK_SCHEMA } },
      messages: buildMessages(context, cleanHistory(body.history, tutor ? MAX_TUTOR_HISTORY : undefined), question),
    // deno-lint-ignore no-explicit-any
    } as any);
    count(tally, response.usage as Record<string, number>);
    if (response.stop_reason === "refusal") throw new Error("refusal");
    const block = response.content.find((b: { type: string }) => b.type === "text") as { text: string } | undefined;
    const { verdict, ...out } = readAnswer(JSON.parse(block?.text ?? ""), topicIds(ctx as Context));
    const { data: used } = await service.rpc("path_ask_done", {
      p_id: claim, p_in: tally.in, p_out: tally.out, p_model: model(), p_ok: true,
    });
    // For the parents' stats (0050); before 0050 this just fails and nothing changes.
    await service.rpc("path_ask_mark", {
      p_id: claim, p_mode: tutor ? "tutor" : "ask", p_verdict: tutor ? verdict : null, p_topics: out.topic_ids,
    });
    // The parents' notification goes out after the student has the answer.
    const alerting = alertParents(Number(claim));
    // deno-lint-ignore no-explicit-any
    const runtime = (globalThis as any).EdgeRuntime;
    if (runtime?.waitUntil) runtime.waitUntil(alerting); else await alerting;
    return reply(200, { ...out, left: Math.max(0, limit - (Number(used) || 0)) });
  } catch (error) {
    await service.rpc("path_ask_done", { p_id: claim, p_in: tally.in, p_out: tally.out, p_model: model(), p_ok: false });
    if (error instanceof Anthropic.AuthenticationError) return fail(503, "ask_off", "המפתח לשאלות לא התקבל.");
    if (error instanceof Anthropic.RateLimitError) return fail(429, "busy", "עמוס כרגע. אפשר לנסות שוב בעוד דקה.");
    if (error instanceof Anthropic.APIError) return fail(502, "ask_failed", "לא הגיעה תשובה. אפשר לנסות שוב.");
    if (error instanceof SyntaxError || (error instanceof Error && error.message === "refusal")) {
      return fail(502, "ask_failed", "לא הגיעה תשובה. אפשר לנסות לשאול אחרת.");
    }
    console.error(error);
    return fail(500, "failed", "משהו השתבש.");
  }
});

// flawless: check a written answer with Claude (the day plan's written question, or a topic's).
//
// The page sends { id, image (base64), media_type } or { id, text } (a typed answer) with the signed-in
// person's token. This function:
//   1. finds who is signed in from the token;
//   2. takes the work for checking (public.learn_written_claim: the question and its reference answer,
//      which never go to the browser; 10 checks a question (0049), plus any more a parent gives (0048); a photo
//      that can't be read is free the first 3 times);
//   3. asks Claude to check the answer against the question and the reference answer (mathly's rubric for
//      Math, a history teacher's for a bank whose subject is history, a literature teacher's for literature,
//      a data-science teacher's for data);
//   4. stores the grade, feedback and a worked solution (public.learn_written_store) and returns them;
//      for History also a review: the question's tasks ticked one by one, and one or two improvements;
//   5. tells the student's parents on that path, on their phones, that the question was checked and its
//      grade (public.written_alert, 0040), and when that was the last try, that the tries ran out and
//      more can be given on the Parent tab (0048). This runs after the answer is returned and never delays it.
//
// Secrets (Supabase: Edge Functions > Secrets): ANTHROPIC_API_KEY (required for checking),
// CHECK_MODEL (optional). SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";
import { BIBLE_PROMPT, CHECK_PROMPT, CHECK_SCHEMA, DATA_PROMPT, HISTORY_COACH_PROMPT, HISTORY_PROMPT, HISTORY_SCHEMA, LITERATURE_PROMPT, validateCheck, validateHistory } from "./check.ts";
import { type Alert, alertText } from "./alert.ts";
import { sendPush, signingKey } from "./webpush.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const MEDIA_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);
const MAX_IMAGE_CHARS = 7_000_000; // about 5 MB of picture
const MAX_TEXT_CHARS = 6000;

const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const okEndpoint = (e: string) => { try { const u = new URL(e); return u.protocol === "https:" && PUSH_HOSTS.test(u.hostname); } catch { return false; } };
type Target = { endpoint: string; p256dh: string; auth: string };

// Tell the parents on the path that this written answer was checked, with its grade (0040). Any
// failure here only means no notification: the student's check is already stored and returned.
// deno-lint-ignore no-explicit-any
async function alertParents(db: any, userId: string, workId: number) {
  try {
    const { data, error } = await db.rpc("written_alert", { p_user: userId, p_id: workId });
    if (error || !data) return;
    const alert = data as Alert;
    const { data: k } = await db.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
    const parents = alert.parents || [];
    const targets: Target[] = [];
    for (const p of parents) {
      const { data: t } = await db.rpc("reminder_targets", { p_user: p });
      for (const x of (t || []) as Target[]) if (!targets.some((y) => y.endpoint === x.endpoint)) targets.push(x);
    }
    let delivered = 0;
    const gone: string[] = [];
    if (k && targets.length) {
      const vapid = { publicKey: k.public_key, privateKey: k.private_key,
                      subject: Deno.env.get("VAPID_SUBJECT") || Deno.env.get("APP_URL") || Deno.env.get("SUPABASE_URL")! };
      const key = await signingKey(vapid);
      const payload = JSON.stringify(alertText(alert));
      await Promise.all(targets.map(async (t) => {
        if (!okEndpoint(t.endpoint)) { gone.push(t.endpoint); return; }
        try {
          const status = await sendPush(t, payload, vapid, { ttl: 6 * 3600, urgency: "normal", key });
          if (status >= 200 && status < 300) delivered++;
          else if (status === 404 || status === 410) gone.push(t.endpoint);
        } catch { /* one phone failing doesn't stop the others */ }
      }));
    }
    await db.rpc("written_alert_sent", { p_id: alert.work_id, p_checks: alert.checks, p_parents: parents,
                                         p_phones: targets.length, p_delivered: delivered, p_gone: gone });
  } catch (error) {
    console.error("written alert failed", error);
  }
}

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const fail = (status: number, error: string, message: string) => reply(status, { error, message });

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return fail(405, "method", "POST only");

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who, error: whoError } = await supabase.auth.getUser(token);
  if (whoError || !who?.user) return fail(401, "sign_in", "צריך להתחבר מחדש");
  const userId = who.user.id;

  let body: { id?: unknown; image?: unknown; media_type?: unknown; text?: unknown };
  try {
    body = await req.json();
  } catch {
    return fail(400, "bad_request", "בקשה לא תקינה");
  }
  const id = Number(body.id);
  const image = typeof body.image === "string" ? body.image : "";
  const mediaType = typeof body.media_type === "string" ? body.media_type : "image/jpeg";
  const typed = typeof body.text === "string" ? body.text.trim() : "";
  if (!Number.isSafeInteger(id)) return fail(400, "bad_request", "בקשה לא תקינה");
  if (typed) {
    if (typed.length > MAX_TEXT_CHARS) return fail(413, "too_big", "התשובה ארוכה מדי. קצרו אותה מעט.");
  } else {
    if (!image || !MEDIA_TYPES.has(mediaType)) return fail(400, "bad_request", "חסרה תמונה או תשובה");
    if (image.length > MAX_IMAGE_CHARS) return fail(413, "too_big", "התמונה גדולה מדי. צלמו שוב.");
  }

  const apiKey = Deno.env.get("ANTHROPIC_API_KEY");
  if (!apiKey) return fail(503, "no_ai", "הבדיקה בבינה מלאכותית עוד לא מחוברת.");

  const claim = await supabase.rpc("learn_written_claim", { p_user: userId, p_id: id });
  if (claim.error) return fail(409, "cannot_check", claim.error.message);
  const material = claim.data as { question: string; answer: string; steps: unknown; figure: string | null; is_proof: boolean;
                                   subject?: string; kind?: string | null; source?: string | null; source_note?: string | null;
                                   coach?: { tasks?: { v: string; t: string; quote?: boolean; know?: boolean }[] } | null };
  // Literature, Bible and data science are checked like History (same fields, tasks and review), each with its own rubric.
  const literature = material.subject === "literature";
  const data = material.subject === "data";
  const bible = material.subject === "bible";
  const history = material.subject === "history" || literature || data || bible;
  const tasks = history ? (material.coach?.tasks ?? []).map(({ v, t, quote, know }) => ({ v, t, quote: !!quote, know: !!know })) : [];

  const release = () => supabase.rpc("learn_written_store", { p_user: userId, p_id: id, p_result: null });
  const anthropic = new Anthropic({ apiKey, timeout: 120_000, maxRetries: 1 });
  const model = Deno.env.get("CHECK_MODEL") || "claude-sonnet-5-5";
  const request = {
    model,
    max_tokens: 8000,
    system: history ? (literature ? LITERATURE_PROMPT : bible ? BIBLE_PROMPT : data ? DATA_PROMPT : HISTORY_PROMPT) + HISTORY_COACH_PROMPT : CHECK_PROMPT,
    output_config: { effort: "medium", format: { type: "json_schema", schema: history ? HISTORY_SCHEMA : CHECK_SCHEMA } },
    messages: [{
      role: "user",
      content: [
        { type: "text", text: JSON.stringify({
            question_snapshot: history
              ? { question: material.question, kind: material.kind, source: material.source, source_note: material.source_note, tasks }
              : { question: material.question, figure: material.figure, is_proof: material.is_proof },
            reference_answer: material.answer, reference_steps: material.steps }) },
        { type: "text", text: typed ? "תשובת התלמיד (הוקלדה):" : "תשובת התלמיד:" },
        typed ? { type: "text", text: typed } : { type: "image", source: { type: "base64", media_type: mediaType, data: image } },
      ],
    }],
  };

  let response;
  try {
    try {
      // Server-side fallback on a refusal (routed by the refusal's category).
      // deno-lint-ignore no-explicit-any
      response = await anthropic.beta.messages.create({ ...request, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" } as any);
    } catch (error) {
      if (!(error instanceof Anthropic.BadRequestError)) throw error;
      // deno-lint-ignore no-explicit-any
      response = await anthropic.messages.create(request as any);
    }
  } catch (error) {
    await release();
    if (error instanceof Anthropic.AuthenticationError) return fail(503, "no_ai", "מפתח הבינה המלאכותית נדחה.");
    if (error instanceof Anthropic.RateLimitError) return fail(429, "busy", "יש עומס. נסו שוב בעוד רגע.");
    if (error instanceof Anthropic.APIError) return fail(502, "check_failed", "לא הצלחנו לבדוק את הפתרון הפעם. אפשר להגיש שוב.");
    throw error;
  }

  let checked;
  try {
    if (response.stop_reason === "refusal") throw new Error("refusal");
    const text = response.content.find((b: { type: string }) => b.type === "text") as { text: string } | undefined;
    const parsed = JSON.parse(text?.text ?? "");
    checked = history ? validateHistory(parsed, tasks.length) : validateCheck(parsed);
  } catch {
    await release();
    return fail(502, "check_failed", "לא הצלחנו לבדוק את הפתרון הפעם. אפשר להגיש שוב.");
  }

  const stored = await supabase.rpc("learn_written_store", { p_user: userId, p_id: id,
                                                             p_result: typed ? { ...checked, answer_text: typed } : checked });
  if (stored.error) return fail(500, "store_failed", stored.error.message);
  // The parents' notification goes out after the student has their result.
  const alerting = alertParents(supabase, userId, id);
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(alerting); else await alerting;
  return reply(200, stored.data);
});

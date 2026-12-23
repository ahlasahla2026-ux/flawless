// flawless: tells the people who watch errors (the admins and public.error_watchers) when someone meets an
// error or a warning in the app (0053).
//
// The page reports the error itself (public.report_app_error) and, when the answer says a notification
// may be due, calls this with the signed-in person's token and { id }. The database decides whether to
// tell (public.app_error_alert: only the reporter's own row, once per row in 10 minutes, at most 30 from
// one person a day) and to whom; this sends it with the app's push keys, as check-written does.
//
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase. VAPID_SUBJECT or APP_URL optional.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { type ErrorAlert, errorAlertText } from "./text.ts";
import { sendPush, signingKey } from "./webpush.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const env = (name: string) => (Deno.env.get(name) || "").trim();

const service = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const okEndpoint = (e: string) => { try { const u = new URL(e); return u.protocol === "https:" && PUSH_HOSTS.test(u.hostname); } catch { return false; } };
type Target = { endpoint: string; p256dh: string; auth: string };

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "method" });

  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who, error: whoError } = await service.auth.getUser(token);
  if (whoError || !who?.user) return reply(401, { error: "sign_in" });

  let id = 0;
  try {
    const body = await req.json();
    id = Number(body?.id);
  } catch { /* checked below */ }
  if (!Number.isSafeInteger(id) || id <= 0) return reply(400, { error: "bad_request" });

  try {
    const { data, error } = await service.rpc("app_error_alert", { p_id: id, p_user: who.user.id });
    if (error || !data) return reply(200, { sent: 0 });
    const alert = data as ErrorAlert;
    const watchers = alert.watchers || [];
    const targets: Target[] = [];
    for (const w of watchers) {
      const { data: t } = await service.rpc("reminder_targets", { p_user: w });
      for (const x of (t || []) as Target[]) if (!targets.some((y) => y.endpoint === x.endpoint)) targets.push(x);
    }
    const { data: k } = await service.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
    let delivered = 0;
    const gone: string[] = [];
    if (k && targets.length) {
      const vapid = { publicKey: k.public_key, privateKey: k.private_key,
                      subject: env("VAPID_SUBJECT") || env("APP_URL") || env("SUPABASE_URL") };
      const key = await signingKey(vapid);
      const payload = JSON.stringify(errorAlertText(alert));
      await Promise.all(targets.map(async (t) => {
        if (!okEndpoint(t.endpoint)) { gone.push(t.endpoint); return; }
        try {
          const status = await sendPush(t, payload, vapid, { ttl: 6 * 3600, urgency: "normal", key });
          if (status >= 200 && status < 300) delivered++;
          else if (status === 404 || status === 410) gone.push(t.endpoint);
        } catch { /* one phone failing doesn't stop the others */ }
      }));
    }
    if (gone.length) await service.rpc("app_error_alert_sent", { p_watchers: watchers, p_gone: gone });
    return reply(200, { sent: delivered });
  } catch (error) {
    console.error("error alert failed", error);
    return reply(200, { sent: 0 });
  }
});

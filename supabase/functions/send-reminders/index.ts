// flawless: sends the reminders the admin set for each person (migration 0022), as Web Push
// notifications to their phones.
//
// Called every few minutes by the scheduled GitHub Actions workflow
// .github/workflows/reminders.yml (no database add-on needed). Each call:
//   1. asks the database which reminders are due now and claims them for today
//      (public.reminders_claim_due), so a reminder goes out at most once a day however
//      often this runs;
//   2. for each one, adds what's left today when the admin asked for it (public.reminder_today);
//   3. sends it to the person's phones (public.reminder_targets) and records the result,
//      dropping phones the push service says are gone (public.reminder_sent).
//
// Anyone can call it: it takes no input and can only send what is due now and not sent yet,
// so an extra call changes nothing. That's why it needs no secret (and the repo's workflow,
// which is public, can call it as is).
//
// Uses the same app keys as notify-score (table public.push_keys, made by notify-score on
// its first use). No secrets to set.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { sendPush, signingKey } from "./webpush.ts";
import { reminderText, type TodayItem } from "./message.ts";

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const okEndpoint = (e: string) => { try { const u = new URL(e); return u.protocol === "https:" && PUSH_HOSTS.test(u.hostname); } catch { return false; } };

type Due = { reminder_id: string; user_id: string; message: string; with_summary: boolean; activity_ids: string[]; due_at: string };
type Target = { endpoint: string; p256dh: string; auth: string };

const israelDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(d);

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply(405, { error: "method" });
  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const now = new Date();
  const { data: due, error } = await db.rpc("reminders_claim_due", { p_now: now.toISOString() });
  if (error) return reply(500, { error: "claim", message: error.message });
  if (!due || !due.length) return reply(200, { due: 0 });

  const { data: k } = await db.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (!k) return reply(500, { error: "keys" }); // nobody has turned notifications on yet
  const subject = Deno.env.get("VAPID_SUBJECT") || Deno.env.get("APP_URL") || url;
  const vapid = { publicKey: k.public_key, privateKey: k.private_key, subject };
  const key = await signingKey(vapid);
  const today = israelDate(now);

  const results = [];
  for (const r of due as Due[]) {
    let items: TodayItem[] | null = null;
    if (r.with_summary) {
      const t = await db.rpc("reminder_today", { p_user: r.user_id, p_activities: r.activity_ids });
      if (!t.error) items = t.data as TodayItem[];
    }
    const text = reminderText(r.message, items);
    const payload = JSON.stringify({ title: text.title, body: text.body, tag: `reminder-${r.reminder_id}`, url: "/?go=today" });

    const { data: targets } = await db.rpc("reminder_targets", { p_user: r.user_id });
    let delivered = 0; const gone: string[] = []; const failed: number[] = [];
    await Promise.all(((targets || []) as Target[]).map(async (t) => {
      if (!okEndpoint(t.endpoint)) { gone.push(t.endpoint); return; }
      try {
        const status = await sendPush(t, payload, vapid, { ttl: 3600, urgency: "normal", key });
        if (status >= 200 && status < 300) delivered++;
        else if (status === 404 || status === 410) gone.push(t.endpoint);
        else failed.push(status);
      } catch {
        failed.push(0);
      }
    }));
    await db.rpc("reminder_sent", {
      p_reminder: r.reminder_id, p_date: today, p_phones: (targets || []).length, p_delivered: delivered, p_gone: gone,
    });
    results.push({ phones: (targets || []).length, delivered, failed });
  }
  return reply(200, { due: due.length, results });
});

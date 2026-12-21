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
// Anyone can call it: without a sign-in it takes no input and can only send what is due now and
// not sent yet, so an extra call changes nothing. That's why it needs no secret (and the repo's workflow,
// which is public, can call it as is).
//
// It also sends the parents' morning snapshot (migration 0035, snapshot.ts): at the first call
// between 07:00 and 10:00 Israel time, each parent gets one, to the same phones as reminders.
// The same run sends each student an encouraging morning message about their own paths
// (migration 0037). A signed-in parent can ask for theirs right away from the Parent tab: a call
// with {"snapshot_test": true} and their sign-in token sends it only to them (at most once a
// minute) and answers with its text; {"snapshot_test": "student"} does the same for a student.
//
// Uses the same app keys as notify-score (table public.push_keys, made by notify-score on
// its first use). No secrets to set.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { sendPush, signingKey } from "./webpush.ts";
import { reminderText, type TodayItem } from "./message.ts";
import { snapshotText, studentSnapshotText, type Snapshot, type StudentSnapshot } from "./snapshot.ts";

// The Parent tab calls this from the browser ("send me one now"), which first asks with OPTIONS.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const okEndpoint = (e: string) => { try { const u = new URL(e); return u.protocol === "https:" && PUSH_HOSTS.test(u.hostname); } catch { return false; } };

type Due = { reminder_id: string; user_id: string; message: string; with_summary: boolean; activity_ids: string[]; due_at: string };
type Target = { endpoint: string; p256dh: string; auth: string };

const israelDate = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(d);

type Vapid = { publicKey: string; privateKey: string; subject: string };
// deno-lint-ignore no-explicit-any
type Db = any;

// Sends one payload to these phones: { delivered, gone, failed }.
async function sendAll(targets: Target[], payload: string, vapid: Vapid, key: CryptoKey) {
  let delivered = 0; const gone: string[] = []; const failed: number[] = [];
  await Promise.all(targets.map(async (t) => {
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
  return { delivered, gone, failed };
}

// The app's push keys, or null when nobody has turned notifications on yet.
async function loadKeys(db: Db, url: string) {
  const { data: k } = await db.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (!k) return null;
  const subject = Deno.env.get("VAPID_SUBJECT") || Deno.env.get("APP_URL") || url;
  const vapid: Vapid = { publicKey: k.public_key, privateKey: k.private_key, subject };
  return { vapid, key: await signingKey(vapid) };
}

// Parents get the snapshot of their children (0035); students their own encouraging message (0037).
type Kind = "parent" | "student";
const KIND = {
  parent: { read: "parent_snapshot", arg: "p_parent", sent: "parent_snapshot_sent", tag: "parent-snapshot", url: "/?go=parent",
            // deno-lint-ignore no-explicit-any
            text: (d: any) => snapshotText(d as Snapshot) },
  student: { read: "student_snapshot", arg: "p_student", sent: "student_snapshot_sent", tag: "student-snapshot", url: "/?go=today",
             // deno-lint-ignore no-explicit-any
             text: (d: any) => studentSnapshotText(d as StudentSnapshot) },
};

// One person's morning message: its text (null when there is nothing to report) and where it went.
async function sendSnapshot(db: Db, userId: string, keys: { vapid: Vapid; key: CryptoKey } | null, date: string | null, kind: Kind = "parent") {
  const k = KIND[kind];
  const { data: snap, error } = await db.rpc(k.read, { [k.arg]: userId });
  if (error) return { error: "snapshot", message: error.message };
  const text = k.text(snap);
  if (!text) return { text: null, phones: 0, delivered: 0 };
  const { data: targets } = await db.rpc("reminder_targets", { p_user: userId });
  const list = (targets || []) as Target[];
  const res = keys && list.length
    ? await sendAll(list, JSON.stringify({ title: text.title, body: text.body, tag: k.tag, url: k.url }), keys.vapid, keys.key)
    : { delivered: 0, gone: [] as string[], failed: [] as number[] };
  if (date) {
    await db.rpc(k.sent, {
      p_user: userId, p_date: date, p_phones: list.length, p_delivered: res.delivered, p_gone: res.gone,
    });
  }
  return { text, phones: list.length, delivered: res.delivered, failed: res.failed };
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "method" });
  const url = Deno.env.get("SUPABASE_URL")!;
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const input = await req.json().catch(() => ({}));
  const now = new Date();
  const today = israelDate(now);

  // A parent trying it now from the Parent tab: only to them, and only with their own sign-in.
  if (input && (input.snapshot_test === true || input.snapshot_test === "student")) {
    const kind: Kind = input.snapshot_test === "student" ? "student" : "parent";
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: who } = token ? await db.auth.getUser(token) : { data: null };
    const userId = who?.user?.id;
    if (!userId) return reply(401, { error: "sign-in" });
    const claim = kind === "student" ? "student_snapshot_claim_test" : "parent_snapshot_claim_test";
    const { data: ok, error } = await db.rpc(claim, { p_user: userId });
    if (error) return reply(500, { error: "claim", message: error.message });
    if (!ok) return reply(429, { error: "wait" }); // not a parent (student), or asked less than a minute ago
    const r = await sendSnapshot(db, userId, await loadKeys(db, url), null, kind);
    return reply("error" in r ? 500 : 200, r);
  }

  const { data: due, error } = await db.rpc("reminders_claim_due", { p_now: now.toISOString() });
  if (error) return reply(500, { error: "claim", message: error.message });
  const snap = await db.rpc("parent_snapshots_claim_due", { p_now: now.toISOString() });
  const parents = (snap.error ? [] : snap.data || []) as { user_id: string }[];
  const kidsDue = await db.rpc("student_snapshots_claim_due", { p_now: now.toISOString() });
  const students = (kidsDue.error ? [] : kidsDue.data || []) as { user_id: string }[];
  if ((!due || !due.length) && !parents.length && !students.length) return reply(200, { due: 0, snapshots: 0 });

  const keys = await loadKeys(db, url);
  if (!keys && due && due.length) return reply(500, { error: "keys" }); // nobody has turned notifications on yet

  const results = [];
  for (const r of (due || []) as Due[]) {
    let items: TodayItem[] | null = null;
    if (r.with_summary) {
      const t = await db.rpc("reminder_today", { p_user: r.user_id, p_activities: r.activity_ids });
      if (!t.error) items = t.data as TodayItem[];
    }
    const text = reminderText(r.message, items);
    const payload = JSON.stringify({ title: text.title, body: text.body, tag: `reminder-${r.reminder_id}`, url: "/?go=today" });

    const { data: targets } = await db.rpc("reminder_targets", { p_user: r.user_id });
    const { delivered, gone, failed } = await sendAll((targets || []) as Target[], payload, keys!.vapid, keys!.key);
    await db.rpc("reminder_sent", {
      p_reminder: r.reminder_id, p_date: today, p_phones: (targets || []).length, p_delivered: delivered, p_gone: gone,
    });
    results.push({ phones: (targets || []).length, delivered, failed });
  }

  const snapshots = [];
  for (const p of parents) {
    const r = await sendSnapshot(db, p.user_id, keys, today);
    snapshots.push("error" in r ? r : { phones: r.phones, delivered: r.delivered, failed: r.failed });
  }
  const studentSnapshots = [];
  for (const p of students) {
    const r = await sendSnapshot(db, p.user_id, keys, today, "student");
    studentSnapshots.push("error" in r ? r : { phones: r.phones, delivered: r.delivered, failed: r.failed });
  }
  return reply(200, { due: (due || []).length, results, snapshots, studentSnapshots });
});

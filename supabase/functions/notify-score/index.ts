// flawless: tells subscribed phones about a tournament match's new score (Web Push).
//
// Two calls:
//   { action: "public_key" } from any signed-in page: returns this app's public
//     key, which the phone needs to subscribe. The key pair is made here on the
//     first call and kept in public.push_keys, which only the server can read.
//   { match_id } from the admin's page right after saving a match's score.
// For a score, the function:
//   1. checks that the caller is the admin;
//   2. reads the match, and stops when this exact score was already announced
//      (public.push_claim_match), e.g. when only the court changed;
//   3. sends the notification to every phone subscribed to the tournament whose
//      owner can still open it (public.push_targets);
//   4. deletes subscriptions the push service says are gone (404 or 410).
//
// No secrets to set: SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY
// are provided by Supabase. VAPID_SUBJECT (a mailto: or https: contact for the
// push services) is optional; the app's own address is used otherwise.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { b64urlEncode, sendPush, signingKey } from "./webpush.ts";
import { type Match, matchSig, scoreMessage } from "./message.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

// Only real push services: the endpoint comes from a browser, so nothing else is ever called.
const PUSH_HOSTS = /^(fcm\.googleapis\.com|android\.googleapis\.com|[a-z0-9.-]+\.push\.apple\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
const okEndpoint = (e: string) => { try { const u = new URL(e); return u.protocol === "https:" && PUSH_HOSTS.test(u.hostname); } catch { return false; } };

type Db = ReturnType<typeof createClient>;

// This app's VAPID key pair, made the first time it is needed.
async function vapidKeys(db: Db): Promise<{ publicKey: string; privateKey: string } | null> {
  const have = await db.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (have.error) return null;
  if (have.data) return { publicKey: have.data.public_key, privateKey: have.data.private_key };
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const publicKey = b64urlEncode(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
  const privateKey = (await crypto.subtle.exportKey("jwk", pair.privateKey)).d as string;
  // If two calls race, the first pair stored wins and both read it back.
  await db.from("push_keys").upsert({ id: 1, public_key: publicKey, private_key: privateKey }, { onConflict: "id", ignoreDuplicates: true });
  const again = await db.from("push_keys").select("public_key, private_key").eq("id", 1).maybeSingle();
  return again.data ? { publicKey: again.data.public_key, privateKey: again.data.private_key } : null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "method" });

  const url = Deno.env.get("SUPABASE_URL")!;
  const caller = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: req.headers.get("Authorization") || "" } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const db = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  let body: { action?: unknown; match_id?: unknown } = {};
  try { body = await req.json(); } catch { /* below */ }

  if (body.action === "public_key") {
    const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const who = await db.auth.getUser(token);
    if (who.error || !who.data?.user) return reply(401, { error: "sign_in" });
    const keys = await vapidKeys(db);
    return keys ? reply(200, { public_key: keys.publicKey }) : reply(500, { error: "keys" });
  }

  const admin = await caller.rpc("is_admin");
  if (admin.error || admin.data !== true) return reply(403, { error: "admin_only" });

  const matchId = String(body.match_id || "");
  if (!/^[0-9a-f-]{36}$/i.test(matchId)) return reply(400, { error: "bad_request" });

  const keys = await vapidKeys(db);
  if (!keys) return reply(500, { error: "keys" });
  // Push services want a way to reach the sender: the app's own address will do.
  const origin = req.headers.get("Origin") || "";
  const subject = Deno.env.get("VAPID_SUBJECT") || (/^https:\/\/[a-z0-9.-]+$/i.test(origin) ? origin : url);
  const vapid = { ...keys, subject };
  const { data: m, error } = await db.from("tournament_matches")
    .select("id, activity_id, label, round_name, p1, p2, games, status, winner, court")
    .eq("id", matchId).maybeSingle();
  if (error || !m) return reply(404, { error: "no_match" });

  const msg = scoreMessage(m as Match, null); // cheap check before claiming
  const claimed = await db.rpc("push_claim_match", { p_match: m.id, p_sig: matchSig(m as Match) });
  if (claimed.error) return reply(500, { error: "claim", message: claimed.error.message });
  if (!claimed.data || !msg) return reply(200, { sent: 0, skipped: true });

  const { data: d } = await db.from("tournament_details").select("player").eq("activity_id", m.activity_id).maybeSingle();
  const text = scoreMessage(m as Match, d?.player ?? null)!;
  const payload = JSON.stringify({
    title: text.title,
    body: text.body,
    tag: `match-${m.id}`,
    url: "/",
  });

  const { data: targets, error: tErr } = await db.rpc("push_targets", { p_activity: m.activity_id });
  if (tErr) return reply(500, { error: "targets", message: tErr.message });

  const key = await signingKey(vapid);
  const topic = String(m.id).replace(/-/g, ""); // a newer score replaces one not yet delivered
  let sent = 0; const gone: string[] = []; const failed: number[] = [];
  await Promise.all((targets as { id: string; endpoint: string; p256dh: string; auth: string }[]).map(async (t) => {
    if (!okEndpoint(t.endpoint)) { gone.push(t.id); return; }
    try {
      const status = await sendPush(t, payload, vapid, { ttl: 1800, urgency: "high", topic, key });
      if (status >= 200 && status < 300) sent++;
      else if (status === 404 || status === 410) gone.push(t.id);
      else failed.push(status);
    } catch {
      failed.push(0);
    }
  }));
  if (gone.length) await db.from("push_subscriptions").delete().in("id", gone);
  return reply(200, { sent, removed: gone.length, failed });
});

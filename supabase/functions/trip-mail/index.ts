// flawless: booking confirmations emailed to a trip.
//
// A confirmation email reaches this function in one of two ways (README, "Email
// confirmations to a trip"):
//   * the Gmail script (gmailScript() in trip-email.js) that runs in the family's own
//     Gmail: forward a confirmation to you+trip@gmail.com, or put the label
//     "flawless" on it, and the script posts it here every 10 minutes;
//   * Postmark's inbound webhook, if the family sets that up instead.
// Both post Postmark's JSON shape: From/FromFull, Subject, TextBody, HtmlBody,
// Attachments [{Name, ContentType, Content (base64), ContentID}]. The trip's
// secret key is in the address: .../functions/v1/trip-mail?key=...
//
// What it does:
//   1. finds the trip by the key's hash (public.trip_mail_lookup); a wrong key gets 401;
//   2. takes the email only from someone on the trip or the admin, unless the Gmail
//      script says the family labelled it themselves; anything else is ignored (202);
//   3. reads it by rules (parse.ts): kind, booking number, dates, flight numbers, and
//      the plan item it fits, from the email's text and the text inside its PDFs
//      (unpdf, which runs here). No AI, nothing leaves Supabase;
//   4. keeps the email's text, its PDFs and its QR-like pictures in the private
//      bucket trip-files, and records them (public.trip_mail_save). An email it
//      can't place waits on the trip as "not placed yet".
//
// Read again: { action: "reread", mail_id } from the app, with the signed-in person's
// token. Someone who may open the trip (public.trip_mail_reread_data) gets the
// email read once more from its stored text and PDFs (public.trip_mail_place).
//
// Shared from the phone: { action: "share", trip_id, Subject, TextBody, Attachments } from
// the app, with the signed-in person's token, when they share a PDF, a picture or some text
// into flawless from another app (manifest share_target, sw.js, share.js). Only a planner on
// that trip (public.can_plan_trip, asked as that person) may; it's then read and kept
// exactly like an emailed confirmation.
//
// Deployed with verify_jwt off: the key is the password. No secrets to set:
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { extractText, getDocumentProxy } from "npm:unpdf@3.1.0";
import { type Attachment, cleanSubject, htmlToText, type Item, pickAttachments, readConfirmation } from "./parse.ts";

const BUCKET = "trip-files";
const MAX_BODY = 40 * 1024 * 1024;
const MAX_TEXT = 200_000;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const env = (name: string) => Deno.env.get(name) || "";
const MAX_PDF_TEXT = 60_000;

// The words inside a PDF (a Booking.com confirmation keeps its dates and hotel there).
export async function pdfText(bytes: Uint8Array): Promise<string> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    const { text } = await extractText(pdf, { mergePages: true });
    return String(text || "").slice(0, MAX_PDF_TEXT);
  } catch {
    return "";
  }
}

// What to read: the email's own text, then the text of its first PDFs.
async function textToRead(body: string, pdfs: Uint8Array[]): Promise<string> {
  const parts = [body];
  for (const p of pdfs.slice(0, 3)) {
    const t = await pdfText(p);
    if (t.trim()) parts.push(t);
  }
  return parts.join("\n\n");
}

async function reread(req: Request, mailId: string) {
  const auth = req.headers.get("Authorization") || "";
  if (!/^Bearer\s+\S+/.test(auth) || !/^[0-9a-f-]{36}$/.test(mailId)) return reply(401, { error: "sign_in" });
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false }, global: { headers: { Authorization: auth } },
  });
  const { data: mail, error } = await asUser.rpc("trip_mail_reread_data", { p_mail: mailId });
  if (error) return reply(500, { error: "lookup_failed" });
  if (!mail) return reply(404, { error: "not_found" });

  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  let body = "";
  const pdfs: Uint8Array[] = [];
  for (const f of (mail.files || []) as { path: string; mime: string }[]) {
    if (f.mime !== "text/plain" && f.mime !== "application/pdf") continue;
    const { data } = await db.storage.from(BUCKET).download(f.path);
    if (!data) continue;
    if (f.mime === "text/plain") body += `${await data.text()}\n`;
    else pdfs.push(new Uint8Array(await data.arrayBuffer()));
  }
  const reading = readConfirmation({ subject: mail.subject || "", text: await textToRead(body, pdfs) }, mail.trip, mail.items || []);
  const { data: placed, error: placeError } = await db.rpc("trip_mail_place", {
    p_mail: mailId,
    p_reading: { kind: reading.kind, booking_ref: reading.booking_ref, dates: reading.dates.slice(0, 20), plan_id: reading.plan_id, note: reading.note },
  });
  if (placeError) return reply(500, { error: "save_failed" });
  return reply(200, { ok: true, kind: reading.kind, placed_on: placed?.placed_on || null, note: reading.note });
}

function senderOf(mail: Record<string, unknown>): string {
  const full = mail.FromFull as { Email?: string } | undefined;
  if (full?.Email) return String(full.Email).trim().toLowerCase();
  const from = String(mail.From || "");
  const m = /<([^>]+)>/.exec(from);
  return (m ? m[1] : from).trim().toLowerCase();
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

const EXT: Record<string, string> = {
  "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp",
  "image/heic": "heic", "image/heif": "heif", "text/plain": "txt",
};

// Read one confirmation (Postmark's shape), keep its files and record it on the trip.
async function ingest(
  // deno-lint-ignore no-explicit-any
  db: any, trip: { id: string; starts_on?: string | null; ends_on?: string | null }, items: Item[],
  sender: string, mail: Record<string, unknown>,
) {
  const subject = cleanSubject(String(mail.Subject || "")).slice(0, 300) || "(no subject)";
  const text = (String(mail.TextBody || "").trim() || htmlToText(String(mail.HtmlBody || ""))).slice(0, MAX_TEXT);

  // The files to keep: the email's own text, then its PDFs and QR-like pictures.
  const attachments: Attachment[] = [];
  for (const a of (Array.isArray(mail.Attachments) ? mail.Attachments : []) as Record<string, unknown>[]) {
    if (typeof a?.Content !== "string") continue;
    try {
      attachments.push({
        name: String(a.Name || "file"),
        mime: String(a.ContentType || ""),
        bytes: fromBase64(a.Content),
        inline: !!a.ContentID,
      });
    } catch { /* not base64: skipped */ }
  }
  const header = [`From: ${String(mail.From || sender)}`, `Subject: ${subject}`,
    mail.Date ? `Date: ${String(mail.Date)}` : null].filter(Boolean).join("\n");
  const kept = pickAttachments(attachments);
  const files = [
    { name: `${subject.slice(0, 190)}.txt`, mime: "text/plain", bytes: new TextEncoder().encode(`${header}\n\n${text}`), show_as: "doc" as const },
    ...kept,
  ];
  const pdfs = kept.filter((k) => k.mime === "application/pdf").map((k) => k.bytes);
  const reading = readConfirmation({ subject, text: await textToRead(text, pdfs) }, trip, items);

  const saved: { path: string; name: string; mime: string; size: number; show_as: string }[] = [];
  for (const f of files) {
    const path = `${trip.id}/${crypto.randomUUID()}.${EXT[f.mime] || "bin"}`;
    const { error } = await db.storage.from(BUCKET).upload(path, f.bytes, { contentType: f.mime, upsert: false });
    if (error) continue;
    saved.push({ path, name: f.name, mime: f.mime, size: f.bytes.length, show_as: f.show_as });
  }
  if (!saved.length) return reply(500, { error: "storage_failed" });

  const { error: saveError } = await db.rpc("trip_mail_save", {
    p_activity: trip.id,
    p_mail: {
      sender, subject, kind: reading.kind, booking_ref: reading.booking_ref,
      dates: reading.dates.slice(0, 20), plan_id: reading.plan_id, note: reading.note,
    },
    p_files: saved,
  });
  if (saveError) {
    await db.storage.from(BUCKET).remove(saved.map((s) => s.path));
    return reply(500, { error: "save_failed" });
  }

  const item = items.find((i) => i.id === reading.plan_id);
  return reply(200, {
    ok: true,
    kind: reading.kind,
    placed_on: item ? item.title : null,
    files: saved.length,
  });
}

async function share(req: Request, mail: Record<string, unknown>) {
  const auth = req.headers.get("Authorization") || "";
  const tripId = String(mail.trip_id || "");
  if (!/^Bearer\s+\S+/.test(auth) || !/^[0-9a-f-]{36}$/.test(tripId)) return reply(401, { error: "sign_in" });
  const asUser = createClient(env("SUPABASE_URL"), env("SUPABASE_ANON_KEY"), {
    auth: { persistSession: false }, global: { headers: { Authorization: auth } },
  });
  const { data: who } = await asUser.auth.getUser(auth.replace(/^Bearer\s+/, ""));
  if (!who?.user) return reply(401, { error: "sign_in" });
  const { data: may } = await asUser.rpc("can_plan_trip", { p_trip: tripId });
  if (may !== true) return reply(403, { error: "not_planner" });

  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), { auth: { persistSession: false } });
  const { data: trip } = await db.from("activities").select("id, starts_on, ends_on").eq("id", tripId).eq("type", "trip").maybeSingle();
  if (!trip) return reply(404, { error: "not_found" });
  const { data: items } = await db.from("trip_plan").select("id, day, at, title, place").eq("activity_id", tripId);
  const sender = String(who.user.email || "").toLowerCase();
  return ingest(db, trip, (items || []) as Item[], sender, { ...mail, From: sender });
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "post_only" });
  const key = new URL(req.url).searchParams.get("key") || "";
  const size = Number(req.headers.get("content-length") || 0);
  if (size > MAX_BODY) return reply(413, { error: "too_big" });

  let mail: Record<string, unknown>;
  try {
    mail = await req.json();
  } catch {
    return reply(400, { error: "not_json" });
  }
  if (!key && mail.action === "reread") return reread(req, String(mail.mail_id || ""));
  if (!key && mail.action === "share") return share(req, mail);
  if (key.length < 32 || key.length > 128) return reply(401, { error: "bad_key" });

  const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false },
  });
  const sender = senderOf(mail);
  const { data: trip, error: lookupError } = await db.rpc("trip_mail_lookup", { p_key: key, p_sender: sender });
  if (lookupError) return reply(500, { error: "lookup_failed" });
  if (!trip) return reply(401, { error: "bad_key" });

  // Labelled in the family's own Gmail: they chose it. Otherwise the sender must be on the trip.
  const labelled = mail.Via === "gmail-script" && mail.Labeled === true;
  if (!trip.sender_ok && !labelled) {
    return reply(202, { ignored: "sender_not_on_trip" });
  }

  return ingest(db, trip, trip.items || [], sender, mail);
});

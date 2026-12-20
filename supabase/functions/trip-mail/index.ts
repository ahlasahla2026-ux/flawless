// flawless: booking confirmations emailed to a trip.
//
// A confirmation email reaches this function in one of two ways (README, "Email
// confirmations to a trip"):
//   * the Gmail script (tools/gmail-to-flawless.gs) that runs in the family's own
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
//      the plan item it fits. No AI, nothing leaves Supabase;
//   4. keeps the email's text, its PDFs and its QR-like pictures in the private
//      bucket trip-files, and records them (public.trip_mail_save). An email it
//      can't place waits on the trip as "not placed yet".
//
// Deployed with verify_jwt off: the key is the password. No secrets to set:
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { type Attachment, cleanSubject, htmlToText, pickAttachments, readConfirmation } from "./parse.ts";

const BUCKET = "trip-files";
const MAX_BODY = 40 * 1024 * 1024;
const MAX_TEXT = 200_000;

const reply = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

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

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return reply(405, { error: "post_only" });
  const key = new URL(req.url).searchParams.get("key") || "";
  if (key.length < 32 || key.length > 128) return reply(401, { error: "bad_key" });
  const size = Number(req.headers.get("content-length") || 0);
  if (size > MAX_BODY) return reply(413, { error: "too_big" });

  let mail: Record<string, unknown>;
  try {
    mail = await req.json();
  } catch {
    return reply(400, { error: "not_json" });
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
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

  const subject = cleanSubject(String(mail.Subject || "")).slice(0, 300) || "(no subject)";
  const text = (String(mail.TextBody || "").trim() || htmlToText(String(mail.HtmlBody || ""))).slice(0, MAX_TEXT);
  const reading = readConfirmation({ subject, text }, trip, trip.items || []);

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
  const files = [
    { name: `${subject.slice(0, 190)}.txt`, mime: "text/plain", bytes: new TextEncoder().encode(`${header}\n\n${text}`), show_as: "doc" as const },
    ...pickAttachments(attachments),
  ];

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

  const item = (trip.items || []).find((i: { id: string }) => i.id === reading.plan_id);
  return reply(200, {
    ok: true,
    kind: reading.kind,
    placed_on: item ? item.title : null,
    files: saved.length,
  });
});

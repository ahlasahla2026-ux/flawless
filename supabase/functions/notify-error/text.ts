// The watchers' notification for an error or a warning met in the app (0053), in Hebrew:
//
//   ⚠️ שגיאה אצל ירדן
//   The check didn't come back. Try again. · ×3
//   History: Nazi Germany · 22:05
//
// One per row in 10 minutes; its tag is the row's, so a newer count replaces it on the phone. Tapping it
// opens the Errors screen (/?go=errors).

export type ErrorAlert = {
  id: number; kind: string; source?: string | null; place?: string | null; message: string; count?: number;
  at?: string | null; who?: { name?: string | null; email?: string | null } | null; watchers?: string[];
};

const RLM = "\u200F";

export function firstName(a: ErrorAlert): string {
  return (a.who?.name || "").trim().split(/\s+/)[0] || (a.who?.email || "").split("@")[0] || "מישהו";
}

export function timeIn(iso: string | null | undefined, timeZone = "Asia/Jerusalem"): string {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  } catch {
    return "";
  }
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}\u2026` : s);

export function errorAlertText(a: ErrorAlert): { title: string; body: string; tag: string; url: string } {
  const what = a.kind === "warning" ? "אזהרה" : "שגיאה";
  const title = `${a.kind === "warning" ? "\u26A0\uFE0F" : "\u274C"} ${what} אצל ${firstName(a)}`;
  const count = a.count && a.count > 1 ? ` \u00b7 \u00d7${a.count}` : "";
  const where = [a.place ? cut(a.place, 60) : null, timeIn(a.at) || null].filter(Boolean).join(" \u00b7 ");
  return {
    title,
    body: [`${cut(a.message, 160)}${count}`, where ? `${RLM}${where}` : ""].filter(Boolean).join("\n"),
    tag: `app-error-${a.id}`,
    url: "/?go=errors",
  };
}

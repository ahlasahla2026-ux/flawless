// The parents' notification when a student starts a conversation in a path's chat (0051), in Hebrew:
//
//   💬 נפתח תרגול בשיחה של ירדן
//   History: Nazi Germany 1933–1938 · 22:05
//   הסיכום בלשונית ההורים
//
// One per sitting (the first message after 15 quiet minutes). Its tag is the student's and the path's,
// so a newer sitting replaces the older notification on the phone. It opens the Parent tab, where the
// 💬 lines show how the sitting went (0050).

export type ChatAlert = {
  usage_id: number; path_id: string; mode: string; asked_at: string;
  student?: { name?: string | null; email?: string | null } | null;
  path?: string | null; parents?: string[];
};

const RLM = "\u200F"; // keeps a line right-to-left when it starts with a Latin activity name

export function firstName(a: ChatAlert): string {
  return (a.student?.name || "").trim().split(/\s+/)[0] || (a.student?.email || "").split("@")[0] || "התלמיד";
}

// The time in Israel, as 22:05.
export function timeIn(iso: string, timeZone = "Asia/Jerusalem"): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  } catch {
    return "";
  }
}

export function chatAlertText(a: ChatAlert): { title: string; body: string; tag: string; url: string } {
  const who = firstName(a);
  const title = a.mode === "tutor"
    ? `\uD83D\uDCAC נפתח תרגול בשיחה של ${who}`
    : `\uD83D\uDCAC נפתחה שיחה בצ'אט של ${who}`;
  const when = timeIn(a.asked_at);
  return {
    title,
    body: [`${RLM}${a.path || "מסלול למידה"}${when ? ` \u00b7 ${when}` : ""}`, `${RLM}הסיכום בלשונית ההורים`].join("\n"),
    tag: `path-chat-${a.path_id}-${firstName(a)}`,
    url: "/?go=parent",
  };
}

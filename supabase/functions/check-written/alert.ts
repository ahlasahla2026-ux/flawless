// The parents' notification for a checked open (written) question (migration 0040), in Hebrew:
//
//   📝 שאלה פתוחה של ירדן נבדקה
//   History: Nazi Germany 1933–1938 · ציון 85/100
//   היחס ליהודים 1933–1939
//
// A second or third check of the same question says which try it was. The tag is the work's, so a new
// check replaces the earlier notification for that question on the phone instead of piling up.

export type Alert = {
  work_id: number; checks: number; grade: number;
  student?: { name?: string | null; email?: string | null } | null;
  path?: string | null; lesson?: string | null; parents?: string[];
};

const RLM = "\u200F"; // keeps a line right-to-left when it starts with a Latin activity name

export function studentFirstName(a: Alert): string {
  return (a.student?.name || "").trim().split(/\s+/)[0] || (a.student?.email || "").split("@")[0] || "התלמיד";
}

export function alertText(a: Alert): { title: string; body: string; tag: string; url: string } {
  const tries = a.checks > 1 ? ` · ניסיון ${a.checks}` : "";
  const lines = [`${RLM}${a.path || "שאלה פתוחה"} · ציון ${a.grade}/100${tries}`];
  if (a.lesson) lines.push(`${RLM}${a.lesson}`);
  return {
    title: `\uD83D\uDCDD שאלה פתוחה של ${studentFirstName(a)} נבדקה`,
    body: lines.join("\n"),
    tag: `written-${a.work_id}`,
    url: "/?go=parent",
  };
}

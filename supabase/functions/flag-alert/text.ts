// The parents' notification when a student marks a question as not on the test (0057), in Hebrew:
//
//   🚩 יואב סימן שאלה שלא במבחן
//   Math: 9th grade · מהי נקודת החיתוך של…
//   אפשר להחזיר אותה בלשונית ההורים
//
// One per marked question. Tapping it opens the Parent tab, where the question can be put back.

export type FlagAlert = {
  flag_id: number; path_id?: string | null; path?: string | null; question?: string | null;
  student?: { name?: string | null; email?: string | null } | null; parents?: string[];
};

const RLM = "\u200F";

export function firstName(a: FlagAlert): string {
  return (a.student?.name || "").trim().split(/\s+/)[0] || (a.student?.email || "").split("@")[0] || "התלמיד";
}

// The question as plain text, without the $ of its math, cut to fit a notification.
export function plain(q: string | null | undefined, max = 70): string {
  const s = String(q || "").replace(/\$/g, "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}\u2026` : s;
}

export function flagAlertText(a: FlagAlert): { title: string; body: string; tag: string; url: string } {
  const line = [a.path || "מסלול למידה", plain(a.question)].filter(Boolean).join(" \u00b7 ");
  return {
    title: `\uD83D\uDEA9 ${firstName(a)} סימן/ה שאלה שלא במבחן`,
    body: [`${RLM}${line}`, `${RLM}אפשר להחזיר אותה בלשונית ההורים`].join("\n"),
    tag: `flag-${a.flag_id}`,
    url: "/?go=parent",
  };
}

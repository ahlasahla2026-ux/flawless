// The parents' morning snapshot (migration 0035): one notification per parent, in Hebrew.
//
//   ☀️ בוקר טוב · תמונת מצב
//   יואב: אתמול 40 דק׳ · התוכנית בוצעה ✓
//   • History: מבחן מחר · מוכנות 62 · היום: סבב אחד
//   • Math: מבחן בעוד 7 ימים (28.12) · מוכנות 9 · היום: 3 סבבים + שאלה כתובה
//   ירדן: אתמול בלי תרגול · התוכנית לא בוצעה
//   ...
//
// It reads what public.parent_snapshot returns: per child, school_dashboard as the parent sees it
// (the same numbers as the Parent tab), plus yesterday's plan step on each path with a test.

export type Step = {
  day: string; kind?: string; title?: string; done?: boolean;
  written_needed?: boolean; written?: { state?: string } | null;
} | null;
export type Subject = {
  id: string; name: string; subject?: string | null;
  days?: { day: string; seconds: number }[];
  test?: { date: string; days_left: number; readiness?: { number?: number } | null; today?: Step } | null;
  yesterday?: Step;
};
export type Kid = { name?: string | null; email?: string | null; today?: string; subjects?: Subject[] };
export type Snapshot = { today: string; kids: Kid[] };

const RLM = "\u200F"; // keeps each line right-to-left when it starts with a Latin activity name

export function firstName(k: Kid): string {
  return (k.name || "").trim().split(/\s+/)[0] || (k.email || "").split("@")[0] || "?";
}

export function minutesText(seconds: number): string {
  if (!seconds) return "בלי תרגול";
  if (seconds < 60) return "פחות מדקה";
  const min = Math.round(seconds / 60);
  if (min < 60) return `${min} דק׳`;
  return `${Math.floor(min / 60)} ש׳${min % 60 ? ` ${min % 60} דק׳` : ""}`;
}

const prevDay = (iso: string) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};
const ddmm = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;

export function testWhen(daysLeft: number, date: string): string {
  if (daysLeft === 0) return "היום";
  if (daysLeft === 1) return "מחר";
  if (daysLeft === 2) return "מחרתיים";
  return `בעוד ${daysLeft} ימים (${ddmm(date)})`;
}

// A short name for a path: its subject ("Math"), else the part of its name before ":"
// ("History: World War I" -> "History"); the whole name when two of the child's paths would read the same.
export function shortNames(subjects: Subject[]): Map<string, string> {
  const short = (s: Subject) => (s.subject || "").trim() || (s.name || "").split(":")[0].trim() || s.name;
  const count = new Map<string, number>();
  for (const s of subjects) count.set(short(s), (count.get(short(s)) || 0) + 1);
  return new Map(subjects.map((s) => [s.id, (count.get(short(s)) || 0) > 1 ? s.name : short(s)]));
}

function stepText(step: Step): string {
  if (!step) return "";
  if (step.done) return "הושלם \u2713";
  const parts = [step.title || (step.kind === "daily" ? "תרגול" : "מבחן תרגול")];
  if (step.written_needed && step.written?.state !== "checked") parts.push("שאלה כתובה");
  return parts.join(" + ");
}

// The child's first line: yesterday's minutes on all their paths, and whether yesterday's plan was done.
function kidLine(k: Kid, names: Map<string, string>, yesterday: string): string {
  const subjects = k.subjects || [];
  const secs = subjects.reduce((n, s) => n + ((s.days || []).find((d) => d.day === yesterday)?.seconds || 0), 0);
  const planned = subjects.filter((s) => s.yesterday && s.yesterday.day === yesterday);
  let plan = "";
  if (planned.length) {
    const missed = planned.filter((s) => !s.yesterday!.done);
    if (!missed.length) plan = " \u00B7 התוכנית בוצעה \u2713";
    else if (missed.length === planned.length) plan = " \u00B7 התוכנית לא בוצעה";
    else plan = ` \u00B7 לא הושלם: ${missed.map((s) => names.get(s.id)).join(", ")}`;
  }
  return `${firstName(k)}: אתמול ${minutesText(secs)}${plan}`;
}

// One line per path with a test still ahead, nearest test first.
function subjectLines(k: Kid, names: Map<string, string>): string[] {
  return (k.subjects || [])
    .filter((s) => s.test && typeof s.test.days_left === "number" && s.test.days_left >= 0)
    .sort((a, b) => a.test!.days_left - b.test!.days_left)
    .map((s) => {
      const t = s.test!;
      const bits = [`מבחן ${testWhen(t.days_left, t.date)}`];
      if (typeof t.readiness?.number === "number") bits.push(`מוכנות ${t.readiness.number}`);
      const today = stepText(t.today ?? null);
      if (today) bits.push(`היום: ${today}`);
      return `\u2022 ${names.get(s.id)}: ${bits.join(" \u00B7 ")}`;
    });
}

// The notification, or null when this parent has no child to report on.
export function snapshotText(snap: Snapshot): { title: string; body: string } | null {
  const kids = (snap.kids || []).filter((k) => (k.subjects || []).length);
  if (!kids.length) return null;
  const yesterday = prevDay(snap.today);
  const lines: string[] = [];
  for (const k of kids) {
    const names = shortNames(k.subjects || []);
    lines.push(kidLine(k, names, yesterday), ...subjectLines(k, names));
  }
  const body = lines.map((l) => RLM + l).join("\n");
  // Push services take about 4 KB; keep well under it.
  return { title: "\u2600\uFE0F בוקר טוב \u00B7 תמונת מצב", body: body.length > 1000 ? body.slice(0, 999) + "\u2026" : body };
}

// ---- The students' morning message (migration 0037) -------------------------------------------
//
//   ☀️ בוקר טוב יואב!
//   כל הכבוד על 40 דק׳ תרגול אתמול, והתוכנית הושלמה ✓
//   • History: מבחן מחר. סבב אחד היום ונכנסים מוכנים 💪
//   • Math: היום 3 סבבים, עוד צעד לקראת המבחן ב-28.12
//
// Only encouragement: no readiness numbers, and a day without practice gets a fresh start, not a
// remark. Written so it reads the same for a boy or a girl.

export type StudentSubject = {
  id: string; name: string; subject?: string | null;
  yesterday_seconds?: number; yesterday_answers?: number;
  test?: { date: string; days_left: number; today?: Step; yesterday?: Step } | null;
};
export type StudentSnapshot = { today: string; name?: string | null; email?: string | null; subjects: StudentSubject[] };

// Yesterday, as praise, or a fresh start when nothing was practised.
function praiseLine(subjects: StudentSubject[]): string {
  const secs = subjects.reduce((n, s) => n + (s.yesterday_seconds || 0), 0);
  const answers = subjects.reduce((n, s) => n + (s.yesterday_answers || 0), 0);
  const planned = subjects.filter((s) => s.test?.yesterday);
  const allDone = planned.length > 0 && planned.every((s) => s.test!.yesterday!.done);
  if (secs < 60 && !answers) {
    return allDone ? "כל הכבוד, התוכנית של אתמול הושלמה \u2713" : "יום חדש, התחלה חדשה \u2728";
  }
  const what = secs >= 60
    ? `${minutesText(secs)} תרגול`
    : (answers === 1 ? "שאלה אחת" : `${answers} שאלות`);
  return `כל הכבוד על ${what} אתמול${allDone ? ", והתוכנית הושלמה \u2713" : "!"}`;
}

// One line per path with a test ahead, nearest first: today's step as a small goal.
function goalLines(subjects: StudentSubject[]): string[] {
  const names = shortNames(subjects as Subject[]);
  return subjects
    .filter((s) => s.test && typeof s.test.days_left === "number" && s.test.days_left >= 0)
    .sort((a, b) => a.test!.days_left - b.test!.days_left)
    .map((s) => {
      const t = s.test!;
      const step = t.today && !t.today.done ? stepText(t.today) : "";
      const name = names.get(s.id);
      if (t.days_left === 0) return `\u2022 ${name}: היום המבחן! כל התרגול שלך איתך. בהצלחה \uD83C\uDF40`;
      if (t.days_left === 1) {
        return step
          ? `\u2022 ${name}: מבחן מחר. ${step} היום ונכנסים מוכנים \uD83D\uDCAA`
          : `\u2022 ${name}: מבחן מחר. עוד חזרה קלה ונכנסים בביטחון \uD83D\uDCAA`;
      }
      return step
        ? `\u2022 ${name}: היום ${step}, עוד צעד לקראת המבחן ב-${ddmm(t.date)}`
        : `\u2022 ${name}: המבחן ב-${ddmm(t.date)}, ממשיכים ככה \uD83D\uDC4F`;
    });
}

// The notification, or null when the student has no learning path.
export function studentSnapshotText(snap: StudentSnapshot): { title: string; body: string } | null {
  const subjects = snap.subjects || [];
  if (!subjects.length) return null;
  const name = firstName({ name: snap.name, email: snap.email });
  const lines = [praiseLine(subjects), ...goalLines(subjects)];
  const body = lines.map((l) => RLM + l).join("\n");
  return { title: `\u2600\uFE0F בוקר טוב ${name}!`, body: body.length > 1000 ? body.slice(0, 999) + "\u2026" : body };
}

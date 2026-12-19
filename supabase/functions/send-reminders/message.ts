// The text of a reminder: the admin's message first, then (when "add what's left today" is on)
// one short line on what is left today in the reminder's activities.
//
// The line reads the same test card the "היום שלי" screen reads (today.js), so both agree:
// today's rounds, practice test or simulation, and written question, plus the plan days missed.

export type PlanRow = {
  day: string; kind: "daily" | "practice" | "simulation"; done: boolean;
  need?: number; answers?: number; rounds_ok?: boolean; test_done?: boolean;
  written_needed?: boolean; written?: { state?: string; grade?: number } | null;
};
export type Card = {
  today: string; days_left: number; plan?: PlanRow[];
  open?: { kind: string } | null;
} | null;
export type TodayItem = { id: string; type: string; name: string; card?: Card; on_today?: boolean };

const ICON: Record<string, string> = { learning_path: "\uD83C\uDF93", trip: "\u2708\uFE0F", tournament: "\uD83C\uDFF8" };

// What's left today on one learning path, in a few Hebrew words, or "" when nothing is.
export function leftOnPath(card: Card): { left: string; behind: number } {
  if (!card) return { left: "", behind: 0 };
  const plan = card.plan || [];
  const parts: string[] = [];
  if (card.open) parts.push(card.open.kind === "simulation" ? "להמשיך את הסימולציה" : "להמשיך את מבחן התרגול");
  const step = plan.find((r) => r.day === card.today);
  if (step && !step.done) {
    if (step.kind === "daily" && !step.rounds_ok) {
      const n = Math.max(1, Math.ceil(((step.need || 0) - (step.answers || 0)) / 10));
      parts.push(n === 1 ? "סבב אחד" : `${n} סבבים`);
    }
    if (step.kind !== "daily" && !step.test_done && !card.open) {
      parts.push(step.kind === "simulation" ? "מבחן סימולציה" : "מבחן תרגול");
    }
    if (step.written_needed && step.written?.state !== "checked") parts.push("שאלה כתובה");
  }
  const behind = plan.filter((r) => r.day < card.today && !r.done).length;
  return { left: parts.join(" + "), behind };
}

// The summary line, or null when there is nothing to say (no plan and nothing on today).
export function todayLine(items: TodayItem[]): string | null {
  const bits: string[] = [];
  let hadPlan = false;
  for (const it of items) {
    if (it.type === "learning_path") {
      if (!it.card) continue;
      hadPlan = true;
      const { left, behind } = leftOnPath(it.card);
      const extra = behind ? (behind === 1 ? " (ויום אחד להשלים)" : ` (ועוד ${behind} ימים להשלים)`) : "";
      if (left) bits.push(`${it.name}: ${left}${extra}`);
      else if (behind) bits.push(`${it.name}: ${behind === 1 ? "יום אחד להשלים" : `${behind} ימים להשלים`}`);
    } else if (it.on_today) {
      bits.push(`${ICON[it.type] || ""} ${it.name} היום`.trim());
    }
  }
  if (bits.length) return `נשאר להיום: ${bits.join(" \u00B7 ")}`;
  return hadPlan ? "\u2713 כל מה שתוכנן להיום הושלם" : null;
}

export function reminderText(message: string, items: TodayItem[] | null): { title: string; body: string } {
  const line = items ? todayLine(items) : null;
  const body = line ? `${message}\n${line}` : message;
  // Push services take about 4 KB; keep well under it.
  return { title: "\u23F0 תזכורת", body: body.length > 600 ? body.slice(0, 597) + "\u2026" : body };
}

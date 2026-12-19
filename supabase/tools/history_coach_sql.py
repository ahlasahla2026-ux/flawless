#!/usr/bin/env python3
"""Make supabase/migrations/0016_history_coach_data.sql from supabase/content/history_coach.json.

Each History written question (key lesson:n) gets its coach: the question broken into numbered tasks,
each with the command verb (v), what to do (t), an opening sentence (lead), and whether it needs a quote
from the source (quote) or background knowledge (know).
Run from the repository root: python3 supabase/tools/history_coach_sql.py
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BANK = "history_nazi_germany"
FIELDS = ("v", "t", "lead", "quote", "know")


def lit(text: str) -> str:
    return "'" + text.replace("'", "''") + "'"


def main() -> None:
    coach = json.loads((ROOT / "supabase/content/history_coach.json").read_text(encoding="utf-8"))
    lines = [
        "-- flawless: the coach for each History written question (made by supabase/tools/history_coach_sql.py",
        "-- from supabase/content/history_coach.json). Safe to run again.",
        "",
    ]
    for key, tasks in coach.items():
        assert tasks, key
        clean = []
        for task in tasks:
            assert set(task) <= set(FIELDS) and task.get("v") and task.get("t") and task.get("lead"), (key, task)
            clean.append({k: task[k] for k in FIELDS if k in task})
        value = json.dumps({"tasks": clean}, ensure_ascii=False, separators=(",", ":"))
        lines.append(f"update learn.written set coach = {lit(value)}::jsonb where bank_id = {lit(BANK)} and key = {lit(key)};")
    (ROOT / "supabase/migrations/0016_history_coach_data.sql").write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(len(coach), "questions")


if __name__ == "__main__":
    main()

"""Make supabase/migrations/0014_history_bank_data.sql from supabase/content/history_nazi_germany.json.

Run from the repo's root:  python3 supabase/tools/history_bank_sql.py
The SQL is safe to run again: every row is inserted or updated by its key. It also makes the History
learning path (once) and its test on 23.12.2026 with the day plan, if the path has no test yet.

To update some units of a bank that is already loaded, name them and the file to write:
    python3 supabase/tools/history_bank_sql.py --units u1 --out supabase/migrations/0017_history_unit1_book.sql
That file has those units' rows, the new position of every other topic, and those units' written
questions' coach (from supabase/content/history_coach.json), but not the path or its test.
"""
import argparse
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "supabase/content/history_nazi_germany.json"
COACH = ROOT / "supabase/content/history_coach.json"
OUT = ROOT / "supabase/migrations/0014_history_bank_data.sql"

PATH_NAME = "History: Nazi Germany 1933–1938"
TEST = {
    "date": "2026-12-23", "questions": 25, "minutes": 45,
    "plan": [
        {"day": "2026-12-19", "kind": "daily", "lessons": ["u1", "u2"], "rounds": 3},
        {"day": "2026-12-20", "kind": "daily", "lessons": ["u3"], "rounds": 3},
        {"day": "2026-12-21", "kind": "daily", "lessons": ["u4"], "rounds": 3},
        {"day": "2026-12-22", "kind": "simulation", "written": True},
    ],
}


def lit(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def js(value):
    return lit(json.dumps(value, ensure_ascii=False)) + "::jsonb"


def arr(values):
    return "array[" + ", ".join(lit(v) for v in values) + "]::text[]"


def check(data):
    seen = set()
    for unit in data["units"]:
        for s in unit["skills"]:
            mistakes = {m["id"] for m in s["mistakes"]}
            for i, q in enumerate(s["questions"]):
                right = [c for c in q["choices"] if c.get("correct")]
                assert len(right) == 1, (s["id"], i)
                for c in q["choices"]:
                    assert c.get("correct") or c.get("mistake") in mistakes, (s["id"], i, c)
            assert s["id"] not in seen
            seen.add(s["id"])
        for w in unit["written"]:
            assert w["skill"] in seen, w["skill"]
            assert (w["kind"] == "source") == bool(w.get("source")), w["question"]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--units", help="comma-separated lesson ids to update (default: the whole bank)")
    parser.add_argument("--out", help="the file to write (default: 0014)")
    args = parser.parse_args()
    only = set(args.units.split(",")) if args.units else None
    out_path = pathlib.Path(args.out) if args.out else OUT
    if not out_path.is_absolute():
        out_path = ROOT / out_path

    data = json.loads(SRC.read_text(encoding="utf-8"))
    check(data)
    bank = data["bank"]
    b = lit(bank["id"])
    book = bank["source"]["book"].split(" –")[0]
    out = [
        "-- flawless: the History bank (Nazi Germany 1933–1938) for the exam on 23.12.2026, and its path.",
        "-- Made by supabase/tools/history_bank_sql.py from supabase/content/history_nazi_germany.json; don't edit by hand.",
        "-- Run after 0013. Safe to run again." if only is None else
        f"-- Only units {', '.join(sorted(only))}, and the other topics' positions. Run after 0016. Safe to run again.",
        "",
        f"insert into learn.banks (id, title, source) values ({b}, {lit(bank['title'])}, {js(bank['source'])})",
        "on conflict (id) do update set title = excluded.title, source = excluded.source;",
        "",
    ]
    pos = 0
    for li, unit in enumerate(data["units"]):
        l = unit["lesson"]
        if only is not None and l["id"] not in only:
            for s in unit["skills"]:
                out.append(f"update learn.skills set position = {pos} where bank_id = {b} and id = {lit(s['id'])};")
                pos += 1
            out.append("")
            continue
        out.append(f"insert into learn.lessons (bank_id, id, position, name, when_label) values "
                   f"({b}, {lit(l['id'])}, {li}, {lit(l['name'])}, {lit(l.get('when'))})\n"
                   "on conflict (bank_id, id) do update set position = excluded.position, name = excluded.name, "
                   "when_label = excluded.when_label;")
        for s in unit["skills"]:
            notes = {k: s.get(k, []) for k in ("summary", "terms", "dates", "people")}
            notes["pages"] = s["pages"]
            out.append(
                "insert into learn.skills (bank_id, id, lesson_id, position, name, short, description, notes) values "
                f"({b}, {lit(s['id'])}, {lit(l['id'])}, {pos}, {lit(s['name'])}, {lit('עמ׳ ' + s['pages'])}, "
                f"{lit(' '.join(s['summary']))}, {js(notes)})\n"
                "on conflict (bank_id, id) do update set lesson_id = excluded.lesson_id, position = excluded.position, "
                "name = excluded.name, short = excluded.short, description = excluded.description, notes = excluded.notes;")
            pos += 1
            for m in s["mistakes"]:
                out.append(f"insert into learn.mistakes (bank_id, id, name, tip, back) values "
                           f"({b}, {lit(m['id'])}, {lit(m['name'])}, {lit(m['tip'])}, {lit(s['id'])})\n"
                           "on conflict (bank_id, id) do update set name = excluded.name, tip = excluded.tip, back = excluded.back;")
            for qi, q in enumerate(s["questions"]):
                choices = [{k: v for k, v in c.items() if k in ("text", "correct", "mistake")} for c in q["choices"]]
                out.append(
                    "insert into learn.questions (bank_id, key, skill_id, position, level, question, choices, book) values "
                    f"({b}, {lit(s['id'] + ':' + str(qi + 1))}, {lit(s['id'])}, {qi}, {int(q['level'])}, {lit(q['q'])}, "
                    f"{js(choices)}, {js({'title': book, 'pages': s['pages']})})\n"
                    "on conflict (bank_id, key) do update set skill_id = excluded.skill_id, position = excluded.position, "
                    "level = excluded.level, question = excluded.question, choices = excluded.choices, book = excluded.book;")
        for wi, w in enumerate(unit["written"]):
            pages = next(s["pages"] for s in unit["skills"] if s["id"] == w["skill"])
            out.append(
                "insert into learn.written (bank_id, key, lesson_id, position, question, answer, steps, book, skills, "
                "is_proof, kind, source, source_note) values "
                f"({b}, {lit(l['id'] + ':' + str(wi + 1))}, {lit(l['id'])}, {wi}, {lit(w['question'])}, {lit(w['answer'])}, "
                f"'[]'::jsonb, {js({'title': book, 'pages': pages})}, {arr([w['skill']])}, false, {lit(w['kind'])}, "
                f"{lit(w.get('source'))}, {lit(w.get('source_note'))})\n"
                "on conflict (bank_id, key) do update set lesson_id = excluded.lesson_id, position = excluded.position, "
                "question = excluded.question, answer = excluded.answer, book = excluded.book, skills = excluded.skills, "
                "kind = excluded.kind, source = excluded.source, source_note = excluded.source_note;")
        if only is not None:
            coach = json.loads(COACH.read_text(encoding="utf-8"))
            for wi, _ in enumerate(unit["written"]):
                key = l["id"] + ":" + str(wi + 1)
                tasks = coach[key]
                value = json.dumps({"tasks": tasks}, ensure_ascii=False, separators=(",", ":"))
                out.append(f"update learn.written set coach = {lit(value)}::jsonb where bank_id = {b} and key = {lit(key)};")
        out.append("")

    if only is not None:
        out_path.write_text("\n".join(out), encoding="utf-8")
        print(f"wrote {out_path.relative_to(ROOT)} ({out_path.stat().st_size} bytes)", file=sys.stderr)
        return

    lessons = [u["lesson"]["id"] for u in data["units"]]
    out += [
        "-- The learning path (made once) and its test with the day plan (only if the path has no test yet).",
        "do $$",
        "declare",
        "  v_id uuid;",
        "begin",
        f"  select d.activity_id into v_id from public.learning_path_details d where d.bank = {b} limit 1;",
        "  if v_id is null then",
        f"    insert into public.activities (type, name) values ('learning_path', {lit(PATH_NAME)}) returning id into v_id;",
        f"    insert into public.learning_path_details (activity_id, subject, bank) values (v_id, 'History', {b});",
        "  end if;",
        "  insert into learn.tests (path_id, test_date, lessons, questions, minutes, plan)",
        f"  values (v_id, {lit(TEST['date'])}, {arr(lessons)}, {TEST['questions']}, {TEST['minutes']}, {js(TEST['plan'])})",
        "  on conflict (path_id) do nothing;",
        "end",
        "$$;",
        "",
    ]
    out_path.write_text("\n".join(out), encoding="utf-8")
    print(f"wrote {out_path.relative_to(ROOT)} ({out_path.stat().st_size} bytes)", file=sys.stderr)


if __name__ == "__main__":
    main()

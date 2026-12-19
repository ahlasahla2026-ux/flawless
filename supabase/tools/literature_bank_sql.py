"""Make supabase/migrations/0021_literature_antigone.sql from supabase/content/literature_antigone.json.

Run from the repo's root:  python3 supabase/tools/literature_bank_sql.py
The Literature bank for Jordan's quiz on Antigone, scenes 2–3 (22.12.2026): lessons, topics with notes
(summary, terms, characters, lines in free translation), quick questions with mistakes and tips, written
questions with the answer coach, and the learning path with its test and day plan (made once).
Every row is inserted or updated by its key, so it is safe to run again. Who is on the path is set in the app.
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "supabase/content/literature_antigone.json"
OUT = ROOT / "supabase/migrations/0021_literature_antigone.sql"

PATH_NAME = "Literature: Antigone, scenes 2–3"
TEST = {
    "date": "2026-12-22", "questions": 15, "minutes": 20,
    "plan": [
        {"day": "2026-12-19", "kind": "daily", "lessons": ["t"], "rounds": 1},
        {"day": "2026-12-20", "kind": "daily", "lessons": ["s2"], "rounds": 2},
        {"day": "2026-12-21", "kind": "daily", "lessons": ["s3"], "rounds": 2},
    ],
}
COACH_FIELDS = ("v", "t", "lead", "quote", "know")
NOTE_FIELDS = ("summary", "terms", "characters", "lines")


def lit(value):
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, int):
        return str(value)
    return "'" + str(value).replace("'", "''") + "'"


def js(value):
    return lit(json.dumps(value, ensure_ascii=False, separators=(",", ":"))) + "::jsonb"


def arr(values):
    return "array[" + ", ".join(lit(v) for v in values) + "]::text[]"


def check(data):
    seen = set()
    for unit in data["units"]:
        for s in unit["skills"]:
            mistakes = {m["id"] for m in s["mistakes"]}
            assert len(s["questions"]) >= 6, s["id"]
            for i, q in enumerate(s["questions"]):
                right = [c for c in q["choices"] if c.get("correct")]
                assert len(right) == 1 and len(q["choices"]) == 4, (s["id"], i)
                assert len({c["text"] for c in q["choices"]}) == 4, (s["id"], i)
                for c in q["choices"]:
                    assert c.get("correct") or c.get("mistake") in mistakes, (s["id"], i, c)
            assert s["id"] not in seen
            seen.add(s["id"])
        for w in unit["written"]:
            assert w["skill"] in seen, w["skill"]
            assert (w["kind"] == "source") == bool(w.get("source")), w["question"]
            assert w["coach"] and all(set(t) <= set(COACH_FIELDS) and t["v"] and t["t"] and t["lead"] for t in w["coach"])
            if w["kind"] == "source":
                assert any(t.get("quote") for t in w["coach"]), w["question"]


def main():
    data = json.loads(SRC.read_text(encoding="utf-8"))
    check(data)
    bank = data["bank"]
    b = lit(bank["id"])
    title = bank["source"]["book"].split(" –")[0]
    out = [
        "-- flawless: the Literature bank (Antigone, scenes 2–3) for the quiz on 22.12.2026, and its path.",
        "-- Made by supabase/tools/literature_bank_sql.py from supabase/content/literature_antigone.json; don't edit by hand.",
        "-- Needs 0013 and 0015 (notes, written kinds, coach). Adds no tables or functions. Safe to run again.",
        "",
        f"insert into learn.banks (id, title, source) values ({b}, {lit(bank['title'])}, {js(bank['source'])})",
        "on conflict (id) do update set title = excluded.title, source = excluded.source;",
        "",
    ]
    pos = 0
    for li, unit in enumerate(data["units"]):
        l = unit["lesson"]
        out.append(f"insert into learn.lessons (bank_id, id, position, name, when_label) values "
                   f"({b}, {lit(l['id'])}, {li}, {lit(l['name'])}, {lit(l.get('when'))})\n"
                   "on conflict (bank_id, id) do update set position = excluded.position, name = excluded.name, "
                   "when_label = excluded.when_label;")
        book = {"title": f"{title} \u00B7 {l['name'].split(':')[0]}"}
        for s in unit["skills"]:
            notes = {k: s.get(k, []) for k in NOTE_FIELDS}
            out.append(
                "insert into learn.skills (bank_id, id, lesson_id, position, name, short, description, notes) values "
                f"({b}, {lit(s['id'])}, {lit(l['id'])}, {pos}, {lit(s['name'])}, {lit(s['short'])}, "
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
                    f"{js(choices)}, {js(book)})\n"
                    "on conflict (bank_id, key) do update set skill_id = excluded.skill_id, position = excluded.position, "
                    "level = excluded.level, question = excluded.question, choices = excluded.choices, book = excluded.book;")
        for wi, w in enumerate(unit["written"]):
            coach = {"tasks": [{k: t[k] for k in COACH_FIELDS if k in t} for t in w["coach"]]}
            out.append(
                "insert into learn.written (bank_id, key, lesson_id, position, question, answer, steps, book, skills, "
                "is_proof, kind, source, source_note, coach) values "
                f"({b}, {lit(l['id'] + ':' + str(wi + 1))}, {lit(l['id'])}, {wi}, {lit(w['question'])}, {lit(w['answer'])}, "
                f"'[]'::jsonb, {js(book)}, {arr([w['skill']])}, false, {lit(w['kind'])}, "
                f"{lit(w.get('source'))}, {lit(w.get('source_note'))}, {js(coach)})\n"
                "on conflict (bank_id, key) do update set lesson_id = excluded.lesson_id, position = excluded.position, "
                "question = excluded.question, answer = excluded.answer, book = excluded.book, skills = excluded.skills, "
                "kind = excluded.kind, source = excluded.source, source_note = excluded.source_note, coach = excluded.coach;")
        out.append("")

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
        f"    insert into public.learning_path_details (activity_id, subject, bank) values (v_id, 'Literature', {b});",
        "  end if;",
        "  insert into learn.tests (path_id, test_date, lessons, questions, minutes, plan)",
        f"  values (v_id, {lit(TEST['date'])}, {arr(lessons)}, {TEST['questions']}, {TEST['minutes']}, {js(TEST['plan'])})",
        "  on conflict (path_id) do nothing;",
        "end",
        "$$;",
        "",
    ]
    OUT.write_text("\n".join(out), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes)", file=sys.stderr)


if __name__ == "__main__":
    main()

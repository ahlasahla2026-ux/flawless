"""Make supabase/migrations/0046_data_prep.sql from supabase/content/data_prep.json.

Run from the repo's root:  python3 supabase/tools/data_prep_sql.py
The data-science academy prep bank (9th grade, self-paced): lessons, topics with notes (summary, terms),
quick questions with mistakes and tips, written questions with the answer coach (calculations, English source
passages, interview answers), and the learning path (made once). Its test is a self-check on 14.2.2027 with a light
day plan (two study days a week from 30.12.2026, rest days in between, 0045). Every row is inserted or updated by its key, so it is safe to run again.
Who is on the path is set in the app.
"""
import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "supabase/content/data_prep.json"
OUT = ROOT / (sys.argv[1] if len(sys.argv) > 1 else "supabase/migrations/0046_data_prep.sql")

PATH_NAME = "Data science: academy prep"
STUDY = [  # two study days a week: one round and the day's written question, from that day's lesson
    ("2026-12-30", ["u1"]), ("2027-01-03", ["u1"]), ("2027-01-06", ["u1"]),
    ("2027-01-10", ["u2"]), ("2027-01-13", ["u2"]), ("2027-01-17", ["u2"]),
    ("2027-01-20", ["u3"]), ("2027-01-24", ["u3"]),
    ("2027-01-27", ["u4"]), ("2027-01-31", ["u4"]), ("2027-02-03", ["u4"]), ("2027-02-07", ["u4"]),
]
EXTRA = [{"day": "2027-02-10", "kind": "practice"}, {"day": "2027-02-12", "kind": "simulation"}]
FIRST, TEST_DATE = "2026-12-22", "2027-02-14"


def plan():
    """Every day from FIRST to the day before the test: a study day, a practice or simulation, or a rest day."""
    import datetime as dt
    items = {d: {"day": d, "kind": "daily", "lessons": l, "rounds": 1} for d, l in STUDY}
    items.update({i["day"]: i for i in EXTRA})
    day, end, out = dt.date.fromisoformat(FIRST), dt.date.fromisoformat(TEST_DATE), []
    while day < end:
        out.append(items.get(day.isoformat(), {"day": day.isoformat(), "kind": "rest"}))
        day += dt.timedelta(days=1)
    return out
COACH_FIELDS = ("v", "t", "lead", "quote", "know")
NOTE_FIELDS = ("summary", "terms", "dates", "people")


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
    title = "הכנה לאקדמיה"
    out = [
        "-- flawless: the data-science academy prep bank, and its path with a light day plan to a self-check on 14.2.2027.",
        "-- Made by supabase/tools/data_prep_sql.py from supabase/content/data_prep.json; don't edit by hand.",
        "-- Needs 0013, 0015 (notes, written kinds, coach) and 0045 (rest days). Adds no tables or functions. Safe to run again.",
        "-- The bank's subject \"data\" picks the data-science rubric in check-written (typed answers, tasks, review).",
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
        f"    insert into public.learning_path_details (activity_id, subject, bank) values (v_id, 'Data science', {b});",
        "  end if;",
        "  insert into learn.tests (path_id, test_date, lessons, questions, minutes, plan)",
        f"  values (v_id, {lit(TEST_DATE)}, {arr(lessons)}, 20, 30, {js(plan())})",
        "  on conflict (path_id) do nothing;",
        "end",
        "$$;",
        "",
    ]
    OUT.write_text("\n".join(out), encoding="utf-8")
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes)", file=sys.stderr)


if __name__ == "__main__":
    main()

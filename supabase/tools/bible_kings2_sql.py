"""Make the Bible path (מלכים ב׳ י״ז–י״ט) from its two content files.

Run from the repo's root:  python3 supabase/tools/bible_kings2_sql.py
Reads   supabase/content/bible_kings2.txt         lessons, topics, quick questions, written questions
        supabase/content/bible_kings2_verses.txt  the verses with vowels, and a plain explanation of each
Writes  supabase/migrations/0059_bible_kings2.sql the bank, the path, its test and tonight's plan
        kings2-verses.js                          the verses for the topic's notes (learn.js)

The content file, one item per line:
  % lesson|name        # topic|name|short|passages|exam topics it covers      S summary   T term|meaning   L verse|words
  M n|mistake|tip      Q level|exam topics|question|right|wrong@n|wrong@n|wrong@n      (n: the mistake it shows)
  W topic|kind|question|answer|source (or @chapter:from-to)|source note        C verb|task|opening sentence|quote,know
Every quotation in ״…״ is checked against the verses. Rows are inserted or updated by key, so the SQL can run again.
Who is on the path is set in the app.
"""
import json
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
SRC = ROOT / "supabase/content/bible_kings2.txt"
VERSES = ROOT / "supabase/content/bible_kings2_verses.txt"
OUT = ROOT / "supabase/migrations/0059_bible_kings2.sql"
OUT_JS = ROOT / "kings2-verses.js"

BANK = "bible_kings2"
TITLE = "תנ״ך: מלכים ב׳, פרקים י״ז–י״ט"
SOURCE = {"subject": "bible", "book": "מלכים ב׳", "chapters": "י״ז–י״ח, י״ט ל״ה–ל״ז",
          "note": "Written on 29.12.2026 for the exam on 30.12, by the user's list of 40 topics, and lessons s17-s19 by the class summary. The verses follow Hebrew "
                  "Wikisource (Miqra according to the Masorah). Sargon's inscription is a free, shortened paraphrase."}
PATH_NAME = "תנ״ך MASTER – מלכים ב׳"
TEST = {"date": "2026-12-30", "questions": 25, "minutes": 40,
        "plan": [{"day": "2026-12-29", "kind": "daily", "lessons": ["w17", "w18", "w17b", "w18b", "s17", "s18", "s19"], "rounds": 10, "quiz": 20}],
        # the test and the plan follow the class summary and the word meanings; the other lessons wait until after it
        "lessons": ["w17", "w18", "w17b", "w18b", "s17", "s18", "s19"], "skip_lessons": ["k17", "k18", "k19", "cmp"]}
TOPICS = {f"17.{i}" for i in range(1, 15)} | {f"18.{i}" for i in range(1, 14)} | {f"19.{i}" for i in range(1, 7)} \
    | {f"c.{i}" for i in range(1, 8)} | {"w", "s"}


def lit(v):
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, int):
        return str(v)
    return "'" + str(v).replace("'", "''") + "'"


def js(v):
    return lit(json.dumps(v, ensure_ascii=False, separators=(",", ":"))) + "::jsonb"


def read_verses():
    out = {}
    for line in VERSES.read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#"):
            ref, text, explain = line.split("|")
            c, v = map(int, ref.split(":"))
            out[(c, v)] = (text, explain)
    want = [(17, v) for v in range(1, 42)] + [(18, v) for v in range(1, 38)] + [(19, v) for v in (35, 36, 37)]
    assert list(out) == want
    return out


def passages(text):
    out = []
    for p in text.split(","):
        c, a, b = map(int, re.fullmatch(r"(\d+):(\d+)-(\d+)", p).groups())
        out.append([c, a, b])
    return out


def read_content(verses):
    lessons, skill, w = [], None, None
    for n, line in enumerate(SRC.read_text(encoding="utf-8").splitlines(), 1):
        kind, rest = line[0], line[2:]
        f = rest.split("|")
        try:
            if kind == "%":
                lessons.append({"id": f[0], "name": f[1], "skills": [], "written": []})
            elif kind == "#":
                skill = {"id": f[0], "name": f[1], "short": f[2], "passages": passages(f[3]), "topics": f[4].split(","),
                         "summary": [], "terms": [], "lines": [], "mistakes": [], "questions": []}
                lessons[-1]["skills"].append(skill)
            elif kind == "S":
                skill["summary"].append(rest)
            elif kind == "T":
                skill["terms"].append({"term": f[0], "meaning": f[1]})
            elif kind == "L":
                skill["lines"].append({"who": f[0], "text": f[1]})
            elif kind == "M":
                skill["mistakes"].append({"id": f"{skill['id']}_m{f[0]}", "name": f[1], "tip": f[2]})
            elif kind == "Q":
                level, topics, q, right, *wrong = f
                assert len(wrong) == 3
                choices = [{"text": right, "correct": True}]
                for x in wrong:
                    text, m = re.fullmatch(r"(.+)@(\d)", x).groups()
                    choices.append({"text": text, "mistake": f"{skill['id']}_m{m}"})
                skill["questions"].append({"level": int(level), "topics": topics.split(","), "q": q, "choices": choices})
            elif kind == "W":
                w = {"skill": f[0], "kind": f[1], "question": f[2], "answer": f[3], "source": None, "source_note": None, "tasks": []}
                if len(f) > 4:
                    w["source"], w["source_note"] = f[4], f[5]
                    if f[4].startswith("@"):
                        w["source"] = "\n".join(verses[(c, v)][0] for c, a, b in passages(f[4][1:]) for v in range(a, b + 1))
                lessons[-1]["written"].append(w)
            elif kind == "C":
                flags = f[3].split(",") if len(f) > 3 else []
                w["tasks"].append({"v": f[0], "t": f[1], "lead": f[2], **{k: True for k in flags}})
            else:
                raise ValueError(kind)
        except Exception as e:
            raise SystemExit(f"{SRC.name}:{n}: {e!r}: {line[:80]}")
    return lessons


def plain(text):
    text = re.sub(r"[\u0591-\u05bd\u05bf-\u05c7\u034f]", "", text)
    return re.sub(r"\s+", " ", re.sub(r"[^\u05d0-\u05ea ]", " ", text)).strip()


def check(lessons, verses):
    covered, seen, notes = {}, set(), []
    allverses = plain(" ".join(t for t, _ in verses.values())).replace("יהוה", "ה")
    for l in lessons:
        for s in l["skills"]:
            assert s["id"] not in seen and set(s["topics"]) <= TOPICS, s["id"]
            seen.add(s["id"])
            ids = {m["id"] for m in s["mistakes"]}
            assert 7 <= len(s["questions"]) <= 10, s["id"]  # practice serves the first 10 of a topic
            for q in s["questions"]:
                assert set(q["topics"]) <= set(s["topics"]) and q["level"] in (1, 2, 3), q["q"]
                assert len({c["text"] for c in q["choices"]}) == 4, q["q"]
                assert all(c.get("correct") or c["mistake"] in ids for c in q["choices"]), q["q"]
                for t in q["topics"]:
                    covered[t] = covered.get(t, 0) + 1
            for x in s["lines"]:
                if plain(x["text"]).replace("יהוה", "ה") not in allverses:
                    notes.append(("line", s["id"], x["text"]))
        for w in l["written"]:
            assert w["skill"] in {s["id"] for s in l["skills"]} and len(w["tasks"]) >= 2
            assert w["kind"] in ("explain", "source") and (w["kind"] == "source") == bool(w["source"])
            assert w["kind"] != "source" or any(t.get("quote") for t in w["tasks"])
    assert set(covered) == TOPICS, TOPICS - set(covered)
    for path in (SRC, VERSES):
        for line in path.read_text(encoding="utf-8").splitlines():
            if path == VERSES:
                line = line.split("|")[-1]
            # numerals such as י״ז aren't quotation marks; then the marks come in pairs
            parts = re.sub(r"(?<![א-ת])([א-ת]{1,2})״([א-ת])(?![א-ת])", r"\1\2", line).split("״")
            assert len(parts) % 2 == 1 or line.startswith(("C ", "#")), line
            for quote in parts[1::2]:
                if not all(plain(x).replace("יהוה", "ה") in allverses for x in re.split(r"\.\.\.", quote)):
                    notes.append((path.name, quote))
    return covered, notes


def rows(lessons):
    """Every row as (table, values), shared by the migration and the live check."""
    b, pos = BANK, 0
    for li, l in enumerate(lessons):
        yield "lesson", (b, l["id"], li, l["name"], None)
        for s in l["skills"]:
            notes = {"summary": s["summary"], "terms": s["terms"], "lines": s["lines"], "passages": s["passages"]}
            yield "skill", (b, s["id"], l["id"], pos, s["name"], s["short"], " ".join(s["summary"]), notes)
            pos += 1
            for m in s["mistakes"]:
                yield "mistake", (b, m["id"], m["name"], m["tip"], s["id"])
            for i, q in enumerate(s["questions"]):
                yield "question", (b, f"{s['id']}:{i + 1}", s["id"], i, q["level"], q["q"], q["choices"], {"title": s["short"]})
        for i, w in enumerate(l["written"]):
            yield "written", (b, f"{l['id']}:{i + 1}", l["id"], i, w["question"], w["answer"], [], {"title": l["name"]},
                              [w["skill"]], False, w["kind"], w["source"], w["source_note"], {"tasks": w["tasks"]})


TABLES = {
    "lesson": ("lessons", "bank_id, id, position, name, when_label", "bank_id, id"),
    "skill": ("skills", "bank_id, id, lesson_id, position, name, short, description, notes", "bank_id, id"),
    "mistake": ("mistakes", "bank_id, id, name, tip, back", "bank_id, id"),
    "question": ("questions", "bank_id, key, skill_id, position, level, question, choices, book", "bank_id, key"),
    "written": ("written", "bank_id, key, lesson_id, position, question, answer, steps, book, skills, is_proof, kind, "
                           "source, source_note, coach", "bank_id, key"),
}


def value(column, v):
    if column == "skills":
        return "array[" + ", ".join(lit(x) for x in v) + "]::text[]"
    return js(v) if isinstance(v, (dict, list)) else lit(v)


def path_sql(lessons):
    return f"""-- The path (made once), its test and the plan (only if it has no test yet).
do $$
declare v_id uuid;
begin
  select d.activity_id into v_id from public.learning_path_details d where d.bank = {lit(BANK)} limit 1;
  if v_id is null then
    insert into public.activities (type, name) values ('learning_path', {lit(PATH_NAME)}) returning id into v_id;
    insert into public.learning_path_details (activity_id, subject, bank) values (v_id, 'Bible', {lit(BANK)});
  end if;
  insert into learn.tests (path_id, test_date, lessons, questions, minutes, plan, skip_skills)
  values (v_id, {lit(TEST['date'])}, array[{', '.join(lit(x) for x in TEST['lessons'])}]::text[], {TEST['questions']}, {TEST['minutes']},
          {js(TEST['plan'])},
          array[{', '.join(lit(x['id']) for l in lessons if l['id'] in TEST['skip_lessons'] for x in l['skills'])}]::text[])
  on conflict (path_id) do nothing;
end
$$;
"""


def main():
    verses = read_verses()
    lessons = read_content(verses)
    covered, notes = check(lessons, verses)
    out = ["-- flawless 0059: the Bible bank (2 Kings 17–18 and 19:35–37) for the exam on 30.12.2026, and its path.",
           "-- Made by supabase/tools/bible_kings2_sql.py from supabase/content/bible_kings2*.txt; don't edit by hand.",
           "-- Needs 0013, 0015 and 0054. Adds no tables or functions. Safe to run again.", "",
           f"insert into learn.banks (id, title, source) values ({lit(BANK)}, {lit(TITLE)}, {js(SOURCE)})",
           "on conflict (id) do update set title = excluded.title, source = excluded.source;", ""]
    for table, vals in rows(lessons):
        name, cols, key = TABLES[table]
        columns = cols.split(", ")
        sets = ", ".join(f"{c} = excluded.{c}" for c in columns if c not in key.split(", "))
        out.append(f"insert into learn.{name} ({cols}) values ({', '.join(value(c, v) for c, v in zip(columns, vals))}) "
                   f"on conflict ({key}) do update set {sets};")
    OUT.write_text("\n".join(out) + "\n\n" + path_sql(lessons), encoding="utf-8")
    book = {}
    for (c, v), (text, explain) in verses.items():
        book.setdefault(c, {})[v] = [text, explain]
    OUT_JS.write_text(
        "// 2 Kings 17–18 and 19:35–37: each verse with vowels and a plain explanation. Loaded by learn.js when a topic's\n"
        "// notes name passages. Made by supabase/tools/bible_kings2_sql.py; don't edit by hand.\n"
        "// Text: Hebrew Wikisource, Miqra according to the Masorah (CC BY-SA 4.0).\n"
        "export const VERSES = " + json.dumps(book, ensure_ascii=False, indent=0) + ";\n", encoding="utf-8")
    skills = [s for l in lessons for s in l["skills"]]
    print(f"{len(lessons)} lessons, {len(skills)} topics, {sum(len(s['questions']) for s in skills)} quick questions, "
          f"{sum(len(l['written']) for l in lessons)} written; fewest questions on an exam topic: {min(covered.values())}")
    print({t: n for t, n in covered.items() if n < 3})
    for x in notes:
        print("not in the verses:", *x, file=sys.stderr)


if __name__ == "__main__":
    main()

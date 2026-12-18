-- flawless: learning paths you can practise, the mathly way.
--
-- Run once in Supabase (SQL Editor > New query > paste > Run), then the
-- 0005_math_bank_data_*.sql files in order. Safe to run again.
--
-- What it adds (nothing existing is dropped or changed, except one new
-- column on learning_paths):
--   * schema "learn": an exercise bank (lessons, skills, mistakes with tips,
--     questions with their difficulty) and each person's practice (answers,
--     progress per skill, the review list). The API doesn't expose this schema,
--     so the browser can never read a question's right answer.
--   * learning_paths.bank: which bank a path practises (null: a plain path).
--   * public.learn_* functions, the only way in. Each one checks that the
--     signed-in person is on the path (or is an admin), serves questions
--     without the right answer, and checks answers inside the database.
--
-- The rules follow mathly (github.com/wzender/mathly, mathly2/learning.py):
--   * a skill's practice round is its first 10 questions, each once, easiest
--     first (difficulty 1 easy, 2 medium, 3 hard), at random within a level;
--   * a wrong answer shows the mistake and its tip, never the right choice,
--     and the question goes to the review list (חזרה);
--   * 3 right answers in a row on a skill earn its crown, which is kept;
--   * in the review list a right answer removes the question; review answers
--     don't count toward a crown.

create schema if not exists learn;
revoke all on schema learn from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- The bank (filled by the 0005 files)
-- ---------------------------------------------------------------------------

create table if not exists learn.banks (
  id          text primary key,
  title       text not null,
  source      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create table if not exists learn.lessons (
  bank_id     text not null references learn.banks(id) on delete cascade,
  id          text not null,
  position    int  not null,
  name        text not null,
  when_label  text,
  primary key (bank_id, id)
);

create table if not exists learn.skills (
  bank_id     text not null,
  id          text not null,
  lesson_id   text not null,
  position    int  not null,
  name        text not null,
  short       text,
  description text,
  month       text,
  prereqs     text[] not null default '{}',
  primary key (bank_id, id),
  foreign key (bank_id, lesson_id) references learn.lessons(bank_id, id) on delete cascade
);

create table if not exists learn.mistakes (
  bank_id     text not null references learn.banks(id) on delete cascade,
  id          text not null,
  name        text not null,
  tip         text not null default '',
  back        text,              -- the skill to go back to
  primary key (bank_id, id)
);

-- choices: [{text, correct?: true, mistake?: id}], exactly as in mathly's bank.
create table if not exists learn.questions (
  bank_id     text not null,
  key         text not null,     -- mathly's key: skill + hash of the question
  skill_id    text not null,
  position    int  not null,     -- order within the skill
  level       smallint not null default 2 check (level between 1 and 3),
  question    text not null,
  choices     jsonb not null,
  figure      text,
  graph       jsonb,
  book        jsonb,
  primary key (bank_id, key),
  foreign key (bank_id, skill_id) references learn.skills(bank_id, id) on delete cascade
);
create index if not exists questions_skill on learn.questions (bank_id, skill_id, position);

-- ---------------------------------------------------------------------------
-- Each person's practice
-- ---------------------------------------------------------------------------

create table if not exists learn.answers (
  id            bigint generated always as identity primary key,
  user_id       uuid not null references auth.users(id) on delete cascade,
  bank_id       text not null,
  skill_id      text not null,
  question_key  text not null,
  correct       boolean not null,
  mistake_id    text,
  answered_at   timestamptz not null default now()
);
create index if not exists answers_by_skill on learn.answers (user_id, bank_id, skill_id, id);

create table if not exists learn.progress (
  user_id       uuid not null references auth.users(id) on delete cascade,
  bank_id       text not null,
  skill_id      text not null,
  started_at    timestamptz,
  mastered_at   timestamptz,     -- the crown; never cleared
  round_after   bigint,          -- the round is the answers with id > this
  current_key   text,            -- the question on screen
  updated_at    timestamptz not null default now(),
  primary key (user_id, bank_id, skill_id)
);

create table if not exists learn.review (
  user_id       uuid not null references auth.users(id) on delete cascade,
  bank_id       text not null,
  question_key  text not null,
  skill_id      text not null,
  added_at      timestamptz not null default now(),
  primary key (user_id, bank_id, question_key)
);

alter table learn.banks     enable row level security;
alter table learn.lessons   enable row level security;
alter table learn.skills    enable row level security;
alter table learn.mistakes  enable row level security;
alter table learn.questions enable row level security;
alter table learn.answers   enable row level security;
alter table learn.progress  enable row level security;
alter table learn.review    enable row level security;
revoke all on all tables in schema learn from public, anon, authenticated;

-- A learning path can practise a bank.
alter table public.learning_paths
  add column if not exists bank text references learn.banks(id);

-- ---------------------------------------------------------------------------
-- Helpers (not callable from the browser)
-- ---------------------------------------------------------------------------

-- The bank of a path the signed-in person may practise, or an error.
create or replace function learn.path_bank(p_path uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bank text;
begin
  if auth.uid() is null then
    raise exception 'please sign in' using errcode = '42501';
  end if;
  select lp.bank into v_bank
  from public.learning_paths lp
  where lp.id = p_path
    and (public.is_admin()
         or (public.is_approved_member()
             and exists (select 1 from public.learning_path_members lm
                         where lm.path_id = lp.id and lm.user_id = auth.uid())));
  if v_bank is null then
    raise exception 'this learning path isn''t open to you' using errcode = '42501';
  end if;
  return v_bank;
end;
$$;

-- A question as the browser may see it: no right choice, no mistakes.
create or replace function learn.serve(q learn.questions)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'key', q.key,
    'skill_id', q.skill_id,
    'question', q.question,
    'choices', (select jsonb_agg(jsonb_build_object('index', c.i - 1, 'text', c.v->>'text') order by c.i)
                from jsonb_array_elements(q.choices) with ordinality as c(v, i)),
    'figure', q.figure,
    'graph', q.graph,
    'book', q.book));
$$;

-- A skill's practice questions: its first 10, in bank order.
create or replace function learn.practice_keys(p_bank text, p_skill text)
returns table (key text, level smallint)
language sql
stable
security definer
set search_path = ''
as $$
  select q.key, q.level from learn.questions q
  where q.bank_id = p_bank and q.skill_id = p_skill
  order by q.position
  limit 10;
$$;

-- The round's answers: the first answer to each practice question after round_after.
create or replace function learn.round_answers(p_user uuid, p_bank text, p_skill text, p_after bigint)
returns table (id bigint, question_key text, correct boolean, mistake_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select a.id, a.question_key, a.correct, a.mistake_id
  from (
    select distinct on (a.question_key) a.id, a.question_key, a.correct, a.mistake_id
    from learn.answers a
    where a.user_id = p_user and a.bank_id = p_bank and a.skill_id = p_skill
      and a.id > coalesce(p_after, 0)
      and a.question_key in (select k.key from learn.practice_keys(p_bank, p_skill) k)
    order by a.question_key, a.id
  ) a
  order by a.id;
$$;

-- The next question of the round: an easiest one not answered yet, at random.
create or replace function learn.next_key(p_user uuid, p_bank text, p_skill text, p_after bigint, p_not text default null)
returns text
language sql
volatile
security definer
set search_path = ''
as $$
  select k.key from learn.practice_keys(p_bank, p_skill) k
  where k.key not in (select r.question_key from learn.round_answers(p_user, p_bank, p_skill, p_after) r)
    and k.key is distinct from p_not
  order by k.level, random()
  limit 1;
$$;

-- Right answers in a row on a skill (up to 3), newest first.
create or replace function learn.run(p_user uuid, p_bank text, p_skill text)
returns int
language sql
stable
security definer
set search_path = ''
as $$
  select count(*)::int from (
    select a.correct, bool_and(a.correct) over (order by a.id desc) as all_right
    from (select a.id, a.correct from learn.answers a
          where a.user_id = p_user and a.bank_id = p_bank and a.skill_id = p_skill
          order by a.id desc limit 3) a
  ) t
  where t.all_right;
$$;

create or replace function learn.mistake(p_bank text, p_id text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object('id', m.id, 'name', m.name, 'tip', m.tip, 'back', m.back, 'back_name', s.name)
  from learn.mistakes m
  left join learn.skills s on s.bank_id = m.bank_id and s.id = m.back
  where m.bank_id = p_bank and m.id = p_id;
$$;

-- Where the person is in a skill's round, and when it's done, how it went.
create or replace function learn.round_view(p_user uuid, p_bank text, p_skill text, p_after bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_total int;
  v_answers jsonb;
  v_done boolean;
  v_missed jsonb;
begin
  select count(*) into v_total from learn.practice_keys(p_bank, p_skill);
  select coalesce(jsonb_agg(r.correct order by r.id), '[]'::jsonb) into v_answers
  from learn.round_answers(p_user, p_bank, p_skill, p_after) r;
  v_done := v_total > 0 and jsonb_array_length(v_answers) >= v_total;
  if not v_done then
    return jsonb_build_object('total', v_total, 'answered', jsonb_array_length(v_answers),
                              'results', v_answers, 'done', false, 'result', null);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'question', q.question,
           'mistake', case when m.id is null then null else jsonb_build_object('name', m.name, 'tip', m.tip) end,
           'back', case when m.back is null or m.back = p_skill then null
                        else jsonb_build_object('id', m.back, 'name', s.name) end)
         order by r.id), '[]'::jsonb)
    into v_missed
  from learn.round_answers(p_user, p_bank, p_skill, p_after) r
  join learn.questions q on q.bank_id = p_bank and q.key = r.question_key
  left join learn.mistakes m on m.bank_id = p_bank and m.id = r.mistake_id
  left join learn.skills s on s.bank_id = p_bank and s.id = m.back
  where not r.correct;
  return jsonb_build_object('total', v_total, 'answered', jsonb_array_length(v_answers), 'results', v_answers,
    'done', true,
    'result', jsonb_build_object('right', (select count(*) from jsonb_array_elements(v_answers) e where e = 'true'::jsonb),
                                 'total', v_total, 'missed', v_missed));
end;
$$;

create or replace function learn.skill_state(p learn.progress)
returns text
language sql
immutable
set search_path = ''
as $$
  select case when p.mastered_at is not null then 'mastered'
              when p.started_at is not null then 'learning'
              else 'not_started' end;
$$;

revoke all on all functions in schema learn from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- What the page calls
-- ---------------------------------------------------------------------------

-- The path's map: lessons with their skills and crowns, the review count and a suggested next skill.
create or replace function public.learn_map(p_path uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_lessons jsonb;
  v_next jsonb;
begin
  with st as (
    select s.bank_id, s.id, s.lesson_id, s.position, s.name, s.short,
           case when p.mastered_at is not null then 'mastered'
                when p.started_at is not null then 'learning' else 'not_started' end as state
    from learn.skills s
    left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
    where s.bank_id = v_bank
  )
  select jsonb_agg(jsonb_build_object(
           'id', l.id, 'number', l.position + 1, 'name', l.name, 'when', l.when_label,
           'total', (select count(*) from st where st.lesson_id = l.id),
           'mastered', (select count(*) from st where st.lesson_id = l.id and st.state = 'mastered'),
           'skills', (select coalesce(jsonb_agg(jsonb_build_object('id', st.id, 'name', st.name, 'short', st.short,
                                                                    'state', st.state) order by st.position), '[]'::jsonb)
                      from st where st.lesson_id = l.id))
         order by l.position)
    into v_lessons
  from learn.lessons l where l.bank_id = v_bank;

  select jsonb_build_object('id', s.id, 'name', s.name) into v_next
  from learn.skills s
  left join learn.progress p on p.user_id = v_uid and p.bank_id = s.bank_id and p.skill_id = s.id
  left join lateral (select max(a.id) as last_id from learn.answers a
                     where a.user_id = v_uid and a.bank_id = s.bank_id and a.skill_id = s.id) la on true
  where s.bank_id = v_bank and p.mastered_at is null
  order by la.last_id desc nulls last, s.position
  limit 1;

  return jsonb_build_object(
    'path', (select jsonb_build_object('id', lp.id, 'subject', lp.subject, 'title', lp.title)
             from public.learning_paths lp where lp.id = p_path),
    'lessons', coalesce(v_lessons, '[]'::jsonb),
    'crowns', (select count(*) from learn.progress p
               where p.user_id = v_uid and p.bank_id = v_bank and p.mastered_at is not null),
    'skills', (select count(*) from learn.skills s where s.bank_id = v_bank),
    'review_count', (select count(*) from learn.review r
                     join learn.questions q on q.bank_id = r.bank_id and q.key = r.question_key
                     where r.user_id = v_uid and r.bank_id = v_bank),
    'next', v_next);
end;
$$;

-- Open a skill: its round so far and the question on screen (picked if there is none).
create or replace function public.learn_skill(p_path uuid, p_skill text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_skill learn.skills;
  v_p learn.progress;
  v_round jsonb;
  v_q learn.questions;
begin
  select * into v_skill from learn.skills where bank_id = v_bank and id = p_skill;
  if not found then
    raise exception 'no such skill';
  end if;

  insert into learn.progress (user_id, bank_id, skill_id) values (v_uid, v_bank, p_skill)
  on conflict do nothing;
  select * into v_p from learn.progress
  where user_id = v_uid and bank_id = v_bank and skill_id = p_skill for update;

  if v_p.round_after is null then
    v_p.round_after := coalesce((select max(a.id) from learn.answers a
                                 where a.user_id = v_uid and a.bank_id = v_bank and a.skill_id = p_skill), 0);
    v_p.current_key := null;
  end if;

  v_round := learn.round_view(v_uid, v_bank, p_skill, v_p.round_after);
  if (v_round->>'done')::boolean then
    v_p.current_key := null;
  elsif v_p.current_key is null
        or v_p.current_key in (select r.question_key from learn.round_answers(v_uid, v_bank, p_skill, v_p.round_after) r)
        or v_p.current_key not in (select k.key from learn.practice_keys(v_bank, p_skill) k) then
    v_p.current_key := learn.next_key(v_uid, v_bank, p_skill, v_p.round_after);
  end if;

  update learn.progress set round_after = v_p.round_after, current_key = v_p.current_key, updated_at = now()
  where user_id = v_uid and bank_id = v_bank and skill_id = p_skill;

  select * into v_q from learn.questions where bank_id = v_bank and key = v_p.current_key;

  return jsonb_build_object(
    'skill', jsonb_build_object('id', v_skill.id, 'name', v_skill.name, 'description', v_skill.description,
               'lesson', (select jsonb_build_object('id', l.id, 'name', l.name, 'number', l.position + 1)
                          from learn.lessons l where l.bank_id = v_bank and l.id = v_skill.lesson_id)),
    'state', learn.skill_state(v_p),
    'run', learn.run(v_uid, v_bank, p_skill),
    'round', v_round,
    'question', case when v_q.key is null then null else learn.serve(v_q) end);
end;
$$;

-- Check one practice answer. Never says which choice was right.
create or replace function public.learn_answer(p_path uuid, p_skill text, p_key text, p_choice int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_p learn.progress;
  v_q learn.questions;
  v_picked jsonb;
  v_correct boolean;
  v_mistake_id text;
  v_mastered_now boolean := false;
  v_next text;
  v_next_q learn.questions;
begin
  select * into v_p from learn.progress
  where user_id = v_uid and bank_id = v_bank and skill_id = p_skill for update;
  if not found or v_p.current_key is distinct from p_key then
    raise exception 'this question is no longer on the screen' using errcode = 'P0001';
  end if;

  select * into v_q from learn.questions where bank_id = v_bank and key = p_key and skill_id = p_skill;
  if not found or p_choice is null or p_choice < 0 or p_choice >= jsonb_array_length(v_q.choices) then
    raise exception 'not a valid answer';
  end if;

  v_picked := v_q.choices -> p_choice;
  v_correct := coalesce((v_picked->>'correct')::boolean, false);
  v_mistake_id := case when v_correct then null else v_picked->>'mistake' end;

  insert into learn.answers (user_id, bank_id, skill_id, question_key, correct, mistake_id)
  values (v_uid, v_bank, p_skill, p_key, v_correct, v_mistake_id);

  if not v_correct then
    insert into learn.review (user_id, bank_id, question_key, skill_id)
    values (v_uid, v_bank, p_key, p_skill) on conflict do nothing;
  end if;

  if v_p.mastered_at is null and learn.run(v_uid, v_bank, p_skill) >= 3 then
    v_mastered_now := true;
    v_p.mastered_at := now();
  end if;
  v_p.started_at := coalesce(v_p.started_at, now());

  v_next := learn.next_key(v_uid, v_bank, p_skill, v_p.round_after, p_key);
  v_p.current_key := v_next;
  update learn.progress
  set started_at = v_p.started_at, mastered_at = v_p.mastered_at, current_key = v_next, updated_at = now()
  where user_id = v_uid and bank_id = v_bank and skill_id = p_skill;

  if v_next is not null then
    select * into v_next_q from learn.questions where bank_id = v_bank and key = v_next;
  end if;

  return jsonb_build_object(
    'correct', v_correct,
    'mistake', case when v_mistake_id is null then null else learn.mistake(v_bank, v_mistake_id) end,
    'state', learn.skill_state(v_p),
    'mastered_now', v_mastered_now,
    'run', learn.run(v_uid, v_bank, p_skill),
    'round', learn.round_view(v_uid, v_bank, p_skill, v_p.round_after),
    'next_question', case when v_next is null then null else learn.serve(v_next_q) end);
end;
$$;

-- "סבב חדש": after a finished round, the skill's questions again. Before that it changes nothing.
create or replace function public.learn_new_round(p_path uuid, p_skill text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_p learn.progress;
begin
  select * into v_p from learn.progress
  where user_id = v_uid and bank_id = v_bank and skill_id = p_skill for update;
  if found and (learn.round_view(v_uid, v_bank, p_skill, v_p.round_after)->>'done')::boolean then
    update learn.progress
    set round_after = coalesce((select max(a.id) from learn.answers a
                                where a.user_id = v_uid and a.bank_id = v_bank and a.skill_id = p_skill), 0),
        current_key = null, updated_at = now()
    where user_id = v_uid and bank_id = v_bank and skill_id = p_skill;
  end if;
  return public.learn_skill(p_path, p_skill);
end;
$$;

-- The review list (חזרה): every question answered wrong, grouped by skill in the bank's order.
create or replace function public.learn_review(p_path uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with b as (select learn.path_bank(p_path) as bank_id),
  items as (
    select r.*, q, s.name as skill_name, s.position as skill_pos, l.id as lesson_id, l.name as lesson_name
    from learn.review r
    join b on b.bank_id = r.bank_id
    join learn.questions q on q.bank_id = r.bank_id and q.key = r.question_key
    join learn.skills s on s.bank_id = r.bank_id and s.id = r.skill_id
    join learn.lessons l on l.bank_id = s.bank_id and l.id = s.lesson_id
    where r.user_id = auth.uid()
  ),
  groups as (
    select skill_id, skill_name, skill_pos, lesson_id, lesson_name,
           jsonb_agg(learn.serve(q) order by added_at) as cards
    from items group by skill_id, skill_name, skill_pos, lesson_id, lesson_name
  )
  select jsonb_build_object(
    'count', (select count(*) from items),
    'groups', coalesce((select jsonb_agg(jsonb_build_object(
                 'skill', jsonb_build_object('id', skill_id, 'name', skill_name),
                 'lesson', jsonb_build_object('id', lesson_id, 'name', lesson_name),
                 'cards', cards) order by skill_pos) from groups), '[]'::jsonb));
$$;

-- Redo a question from the review list. Right: it leaves the list. Wrong: it stays, with the mistake and tip.
create or replace function public.learn_review_answer(p_path uuid, p_key text, p_choice int)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_bank text := learn.path_bank(p_path);
  v_uid uuid := auth.uid();
  v_q learn.questions;
  v_picked jsonb;
  v_correct boolean;
  v_mistake_id text;
begin
  if not exists (select 1 from learn.review
                 where user_id = v_uid and bank_id = v_bank and question_key = p_key) then
    raise exception 'this question is no longer on your review list' using errcode = 'P0001';
  end if;
  select * into v_q from learn.questions where bank_id = v_bank and key = p_key;
  if not found or p_choice is null or p_choice < 0 or p_choice >= jsonb_array_length(v_q.choices) then
    raise exception 'not a valid answer';
  end if;
  v_picked := v_q.choices -> p_choice;
  v_correct := coalesce((v_picked->>'correct')::boolean, false);
  v_mistake_id := case when v_correct then null else v_picked->>'mistake' end;
  if v_correct then
    delete from learn.review where user_id = v_uid and bank_id = v_bank and question_key = p_key;
  end if;
  return jsonb_build_object(
    'correct', v_correct,
    'mistake', case when v_mistake_id is null then null else learn.mistake(v_bank, v_mistake_id) end,
    'count', (select count(*) from learn.review where user_id = v_uid and bank_id = v_bank));
end;
$$;

revoke execute on function public.learn_map(uuid), public.learn_skill(uuid, text),
       public.learn_answer(uuid, text, text, int), public.learn_new_round(uuid, text),
       public.learn_review(uuid), public.learn_review_answer(uuid, text, int)
  from public, anon;
grant execute on function public.learn_map(uuid), public.learn_skill(uuid, text),
      public.learn_answer(uuid, text, text, int), public.learn_new_round(uuid, text),
      public.learn_review(uuid), public.learn_review_answer(uuid, text, int)
  to authenticated;

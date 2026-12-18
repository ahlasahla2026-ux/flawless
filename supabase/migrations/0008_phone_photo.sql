-- flawless: photograph a written answer with the phone, as in mathly (mathly2/static/phone.js).
--
-- Run once in Supabase after 0006. Safe to run again. Nothing existing is dropped or changed.
--
-- The computer asks for a photo: a request with a 4-digit code. Every other device signed in to the
-- same account (the phone) sees the open request with the same code and a camera button. The phone
-- takes the photo and sends it to the AI check (the check-written Edge Function); the computer watches
-- the request and shows the grade when it's done. The photo itself is never stored.
-- A request is open for 10 minutes; a new request replaces the person's older open ones.

create table if not exists learn.photo_requests (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users(id) on delete cascade,
  work_id     bigint not null references learn.written_work(id) on delete cascade,
  code        text not null check (code ~ '^[0-9]{4}$'),
  device      text not null check (char_length(device) between 1 and 80),
  state       text not null default 'waiting'
              check (state in ('waiting', 'uploading', 'received', 'failed', 'expired', 'superseded')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists photo_requests_open on learn.photo_requests (user_id, state, created_at);

alter table learn.photo_requests enable row level security;
revoke all on learn.photo_requests from public, anon, authenticated;

-- Requests older than 10 minutes that are still open are expired.
create or replace function learn.expire_photo_requests(p_user uuid)
returns void language sql volatile security definer set search_path = '' as $$
  update learn.photo_requests set state = 'expired', updated_at = now()
  where user_id = p_user and state in ('waiting', 'uploading') and created_at < now() - interval '10 minutes';
$$;
revoke all on function learn.expire_photo_requests(uuid) from public, anon, authenticated;

-- The computer: ask the phone for a photo of this written question's answer.
create or replace function public.learn_photo_request(p_path uuid, p_work bigint, p_device text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  t learn.tests := learn.path_test(p_path);
  r learn.photo_requests;
begin
  if not exists (select 1 from learn.written_work w
                 where w.id = p_work and w.user_id = auth.uid() and w.test_id = t.id) then
    raise exception 'no such written question';
  end if;
  update learn.photo_requests set state = 'superseded', updated_at = now()
  where user_id = auth.uid() and state in ('waiting', 'uploading');
  insert into learn.photo_requests (user_id, work_id, code, device)
  values (auth.uid(), p_work, lpad((floor(random() * 10000))::int::text, 4, '0'), left(coalesce(nullif(p_device, ''), 'unknown'), 80))
  returning * into r;
  return jsonb_build_object('id', r.id, 'code', r.code, 'state', r.state,
                            'expires_at', r.created_at + interval '10 minutes');
end;
$$;

-- The computer: how the request is doing.
create or replace function public.learn_photo_state(p_id bigint)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r learn.photo_requests;
begin
  perform learn.expire_photo_requests(auth.uid());
  select * into r from learn.photo_requests where id = p_id and user_id = auth.uid();
  if not found then
    raise exception 'no such photo request';
  end if;
  return jsonb_build_object('id', r.id, 'code', r.code, 'state', r.state, 'work_id', r.work_id);
end;
$$;

-- The phone: open requests made on another device of the same account, newest first.
create or replace function public.learn_photo_open(p_device text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    return '[]'::jsonb;
  end if;
  perform learn.expire_photo_requests(auth.uid());
  return coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', r.id, 'code', r.code, 'work_id', r.work_id,
             'question', q.question, 'is_proof', q.is_proof,
             'lesson', (select l.name from learn.lessons l where l.bank_id = q.bank_id and l.id = q.lesson_id))
           order by r.id desc)
    from learn.photo_requests r
    join learn.written_work w on w.id = r.work_id
    join learn.written q on q.bank_id = w.bank_id and q.key = w.written_key
    where r.user_id = auth.uid() and r.state = 'waiting' and r.device is distinct from p_device), '[]'::jsonb);
end;
$$;

-- The phone: the photo is on its way (p_state 'uploading'), checked ('received') or failed ('failed').
create or replace function public.learn_photo_mark(p_id bigint, p_state text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  r learn.photo_requests;
begin
  if p_state not in ('uploading', 'received', 'failed') then
    raise exception 'unknown state';
  end if;
  perform learn.expire_photo_requests(auth.uid());
  update learn.photo_requests set state = p_state, updated_at = now()
  where id = p_id and user_id = auth.uid()
    and state in (case when p_state = 'uploading' then 'waiting' else 'uploading' end,
                  case when p_state = 'failed' then 'waiting' else 'uploading' end)
  returning * into r;
  if not found then
    raise exception 'this photo request is no longer open' using errcode = 'P0001';
  end if;
  return jsonb_build_object('id', r.id, 'state', r.state, 'work_id', r.work_id);
end;
$$;

revoke execute on function public.learn_photo_request(uuid, bigint, text), public.learn_photo_state(bigint),
       public.learn_photo_open(text), public.learn_photo_mark(bigint, text)
  from public, anon;
grant execute on function public.learn_photo_request(uuid, bigint, text), public.learn_photo_state(bigint),
      public.learn_photo_open(text), public.learn_photo_mark(bigint, text)
  to authenticated;

-- 좋아요·즐겨찾기 기록 보호
-- Supabase SQL Editor에서 이 파일 전체를 한 번 실행한다. 여러 번 실행해도 결과는 같다.
-- 곡별 좋아요 수와 각자의 좋아요·즐겨찾기 기록은 지우거나 바꾸지 않는다. 표 규칙과 집계 기능만 추가한다.
-- 기존 기록 중 형식이 맞지 않는 것이 있으면 전체가 취소되고 아무것도 바뀌지 않는다.
-- 되돌리기: supabase-song-reactions-hardening-rollback.sql
begin;

-- 1. 곡 번호는 기본곡 숫자(1~6자리) 또는 직접 추가한 곡의 custom-… 형식만 받는다.
--    화면이 만드는 번호 형식은 scripts/test-security-inputs.cjs가 이 규칙과 계속 대조한다.
alter table public.song_reactions drop constraint if exists song_reactions_song_id_format;
alter table public.song_reactions
  add constraint song_reactions_song_id_format
  check (song_id ~ '^(?:[0-9]{1,6}|custom-[0-9a-z-]{1,56})$') not valid;
alter table public.song_reactions validate constraint song_reactions_song_id_format;

-- 2. 한 계정이 남길 수 있는 기록은 1,000개까지다. 곡 수보다 충분히 많아 정상 사용에는 닿지 않는다.
--    SECURITY INVOKER라 권한을 넓히지 않으며, 본인 기록 수만 센다.
create or replace function public.jeongwa_song_reactions_limit()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if (select count(*) from public.song_reactions as reactions where reactions.user_id = new.user_id) >= 1000 then
    raise exception using errcode = '23514', message = 'Song reaction limit reached for this account';
  end if;
  return new;
end;
$$;
revoke all on function public.jeongwa_song_reactions_limit() from public, anon, authenticated;

drop trigger if exists song_reactions_limit_per_user on public.song_reactions;
create trigger song_reactions_limit_per_user
before insert on public.song_reactions
for each row execute function public.jeongwa_song_reactions_limit();

-- 3. 실제 곡의 좋아요 수만 한 덩어리(JSON)로 돌려준다.
--    기본곡 번호는 화면이 보내고, 직접 추가한 곡은 song_changes에 있는 것만 센다.
--    누가 눌렀는지는 돌려주지 않는다. 기존 jeongwa_song_like_counts()는 그대로 둔다.
create or replace function public.jeongwa_song_like_count_map(p_base_song_ids text[])
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(pg_catalog.jsonb_object_agg(counts.song_id, counts.like_count), '{}'::jsonb)
  from (
    select reactions.song_id, count(*) as like_count
    from public.song_reactions as reactions
    where reactions.liked = true
      and (
        reactions.song_id = any (coalesce(p_base_song_ids[1:5000], '{}'::text[]))
        or exists (
          select 1
          from public.song_changes as changes
          where changes.record_type = 'custom' and changes.id = reactions.song_id
        )
      )
    group by reactions.song_id
  ) as counts;
$$;
revoke all on function public.jeongwa_song_like_count_map(text[]) from public;
grant execute on function public.jeongwa_song_like_count_map(text[]) to anon, authenticated;

notify pgrst, 'reload schema';
commit;

-- 적용 확인: 세 값이 모두 true여야 한다.
select
  exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'song_reactions_song_id_format' and convalidated
  ) as song_id_rule_active,
  exists (
    select 1 from pg_catalog.pg_trigger
    where tgname = 'song_reactions_limit_per_user' and not tgisinternal
  ) as account_limit_active,
  has_function_privilege('anon', 'public.jeongwa_song_like_count_map(text[])', 'execute') as like_count_map_ready;

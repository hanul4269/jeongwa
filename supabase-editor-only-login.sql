-- 로그인을 편집자 전용으로 바꾸고, 예전 시청자 좋아요·즐겨찾기 서버 기록을 정리한다. (2026-12-11)
-- 사이트는 이제 좋아요·즐겨찾기를 방문자 브라우저에만 저장한다.
-- Supabase 대시보드 SQL Editor에서 단계별로 실행한다. 이메일 주소는 이 파일에 적지 않는다.

-- ─────────────────────────────────────────────────────────────
-- 1단계. 편집자가 아닌 Google 계정은 새로 가입(계정 생성)되지 않게 막는다.
--   실행 뒤 대시보드 Authentication → Auth Hooks → "Before User Created"에서
--   Postgres 함수 public.jeongwa_before_user_created 를 선택해 켠다.
--   이미 있는 계정(소유자·기존 편집자)의 로그인에는 영향이 없다.
--   새 편집자는 지금처럼 편집자 관리 화면에서 이메일을 먼저 추가한 뒤 로그인하면 된다.
--   "Allow new users to sign up"은 켜 둔다(끄면 새 편집자도 계정을 만들 수 없다).
--   2026-12-11 실행 및 훅 연결 완료.
-- ─────────────────────────────────────────────────────────────
create or replace function public.jeongwa_before_user_created(event jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  signup_email text := lower(coalesce(event -> 'user' ->> 'email', ''));
begin
  if signup_email <> '' and exists (select 1 from public.editors where email = signup_email) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object(
    'error', jsonb_build_object(
      'http_code', 403,
      'message', '편집자로 등록된 Google 계정만 로그인할 수 있습니다.'
    )
  );
end;
$$;

revoke all on function public.jeongwa_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function public.jeongwa_before_user_created(jsonb) to supabase_auth_admin;

-- ─────────────────────────────────────────────────────────────
-- 2단계. 예전 좋아요·즐겨찾기 서버 기록과 집계 기능을 지운다. (되돌릴 수 없음)
--   사이트가 더 이상 이 표를 쓰지 않는다. 지우기 전에 사이트를 새로 배포한다.
-- ─────────────────────────────────────────────────────────────
-- begin;
-- drop function if exists public.jeongwa_song_like_count_map(text[]);
-- drop function if exists public.jeongwa_song_like_counts();
-- drop table if exists public.song_reactions;  -- 규칙·제한·트리거도 함께 지워진다.
-- drop function if exists public.jeongwa_song_reactions_limit();
-- notify pgrst, 'reload schema';
-- commit;

-- 3단계(편집자가 아닌 예전 시청자 계정 삭제)는 소유자 이메일이 필요해 이 파일에 적지 않고,
-- 승인을 받은 뒤 대시보드에서 한 번만 실행한다.

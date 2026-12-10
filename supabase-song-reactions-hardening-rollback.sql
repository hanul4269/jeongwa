-- supabase-song-reactions-hardening.sql 되돌리기
-- 추가한 규칙·제한·집계 기능만 지운다. 좋아요·즐겨찾기 기록은 지우지 않는다.
-- 되돌린 뒤에도 화면은 기존 jeongwa_song_like_counts()로 자동 전환되어 동작한다.
begin;
drop trigger if exists song_reactions_limit_per_user on public.song_reactions;
drop function if exists public.jeongwa_song_reactions_limit();
alter table public.song_reactions drop constraint if exists song_reactions_song_id_format;
drop function if exists public.jeongwa_song_like_count_map(text[]);
notify pgrst, 'reload schema';
commit;

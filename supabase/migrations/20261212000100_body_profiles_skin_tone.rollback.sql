-- Rollback for 20261212000100_body_profiles_skin_tone.sql: removes only the skin_tone column.

alter table public.body_profiles
  drop constraint if exists body_profiles_skin_tone_check;

alter table public.body_profiles
  drop column if exists skin_tone;

-- Skin tone for the realistic-skin 3D mannequin (plans/002-realistic-skin-mannequin.md).
-- Additive only: existing rows get 'medium'; no other column, table or policy changes.

alter table public.body_profiles
  add column if not exists skin_tone text not null default 'medium';

alter table public.body_profiles
  drop constraint if exists body_profiles_skin_tone_check;

alter table public.body_profiles
  add constraint body_profiles_skin_tone_check
  check (skin_tone in ('light', 'medium', 'tan', 'deep'));

-- Lets one item have up to two weathers, stored as text like 'hot,rainy'.
-- Safe to run more than once. Old single values ('hot', 'all'...) keep working.
-- If the table had a check that only allows single values, remove it.
do $$
declare c text;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.clothing_items'::regclass and contype = 'c'
      and pg_get_constraintdef(oid) ilike '%season%'
  loop
    execute format('alter table public.clothing_items drop constraint %I', c);
  end loop;
end $$;

-- Lets the login screen tell "no account yet" apart from "wrong password".
-- Supabase's sign-in error is deliberately the same for both, so we ask the
-- database directly. Run this once in Supabase → SQL Editor → New query → Run.
--
-- Only answers yes/no: no email addresses, names or other account data are returned.

create or replace function public.account_exists(lookup_email text)
returns boolean
language plpgsql
security definer
set search_path = public, auth
as $$
begin
  if lookup_email is null or length(btrim(lookup_email)) = 0 then
    return false;
  end if;
  return exists (
    select 1
    from auth.users
    where lower(email) = lower(btrim(lookup_email))
  );
end;
$$;

-- The anon key is public, but the function only reveals whether an account exists.
revoke all on function public.account_exists(text) from public;
grant execute on function public.account_exists(text) to anon, authenticated;

-- Sign-ups from the sign-in page.
--
-- A new center signs up on the sign-in page: the director types the center's
-- name, their own name and email, picks a plan, and goes to Square's checkout.
-- No center opens until Square confirms the payment (see subscriptionRoutes.ts).
-- compass.signups remembers, for 30 days, what the director typed, by email, so
-- the center that opens after payment carries the names they gave rather than
-- the ones Square's checkout collected.
--
-- Same access model as the other compass tables: RLS on with no policies, not
-- exposed through the Data API, reached only through SECURITY DEFINER
-- functions that refuse any caller without the server-side key (COMPASS_DB_KEY).

create table compass.signups (
  email text primary key,
  center_name text not null,
  director_name text not null,
  created_at timestamptz not null default now()
);
alter table compass.signups enable row level security;

create function public.compass_signup_put(p_key text, p_email text, p_center_name text, p_director_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform compass.assert_key(p_key);
  insert into compass.signups (email, center_name, director_name)
    values (lower(trim(p_email)), left(trim(p_center_name), 100), left(trim(p_director_name), 80))
    on conflict (email) do update set center_name = excluded.center_name, director_name = excluded.director_name, created_at = now();
  return jsonb_build_object('applied', true);
end $$;

-- What a director at this email typed when signing up in the last 30 days:
-- {"centerName": text | null, "directorName": text | null}.
create function public.compass_signup_get(p_key text, p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_center text;
  v_director text;
begin
  perform compass.assert_key(p_key);
  select s.center_name, s.director_name into v_center, v_director from compass.signups s
    where s.email = lower(trim(p_email)) and s.created_at > now() - interval '30 days';
  return jsonb_build_object('centerName', v_center, 'directorName', v_director);
end $$;

revoke all on function public.compass_signup_put(text, text, text, text) from public, anon, authenticated;
revoke all on function public.compass_signup_get(text, text) from public, anon, authenticated;
grant execute on function public.compass_signup_put(text, text, text, text) to anon;
grant execute on function public.compass_signup_get(text, text) to anon;

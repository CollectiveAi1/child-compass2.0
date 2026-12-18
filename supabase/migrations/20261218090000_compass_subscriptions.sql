-- Child Care Compass: center subscriptions paid through Square.
--
-- compass.subscriptions links a Square subscription to the center it pays for.
-- Square's webhook names only the subscription, so the API looks the center up
-- here. compass_subscription_claim is first-write-wins: when two webhooks for
-- the same new subscription arrive at once, both get the same center and only
-- one center is ever opened.
--
-- compass.checkouts remembers, for 30 days, a director of an existing center
-- who started a Square checkout from the app, by the email filled in on that
-- checkout. When the subscription arrives for that email it joins the existing
-- center instead of opening a new one.
--
-- Same access model as the other compass tables: RLS on with no policies, not
-- exposed through the Data API, reached only through SECURITY DEFINER
-- functions that refuse any caller without the server-side key (COMPASS_DB_KEY).

create table compass.subscriptions (
  square_subscription_id text primary key,
  -- No foreign key: the API claims the subscription first and opens its center right after.
  center_id text not null,
  square_customer_id text not null default '',
  created_at timestamptz not null default now()
);
create index subscriptions_center_idx on compass.subscriptions (center_id);
alter table compass.subscriptions enable row level security;

create table compass.checkouts (
  email text primary key,
  center_id text not null references compass.centers (id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table compass.checkouts enable row level security;

-- The center a subscription pays for: {"centerId": text | null}.
create function public.compass_subscription_get(p_key text, p_subscription text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_center text;
begin
  perform compass.assert_key(p_key);
  select s.center_id into v_center from compass.subscriptions s where s.square_subscription_id = p_subscription;
  return jsonb_build_object('centerId', v_center);
end $$;

-- Records the subscription's center unless one is already recorded, and
-- answers the center it belongs to: {"centerId": text}. The center may not
-- exist yet: the API opens it right after claiming, and opens it on a retry
-- if the first attempt stopped in between.
create function public.compass_subscription_claim(p_key text, p_subscription text, p_center text, p_customer text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_center text;
begin
  perform compass.assert_key(p_key);
  insert into compass.subscriptions (square_subscription_id, center_id, square_customer_id)
    values (p_subscription, p_center, coalesce(p_customer, ''))
    on conflict (square_subscription_id) do nothing;
  select s.center_id into v_center from compass.subscriptions s where s.square_subscription_id = p_subscription;
  return jsonb_build_object('centerId', v_center);
end $$;

create function public.compass_checkout_put(p_key text, p_email text, p_center text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform compass.assert_key(p_key);
  insert into compass.checkouts (email, center_id) values (lower(trim(p_email)), p_center)
    on conflict (email) do update set center_id = excluded.center_id, created_at = now();
  return jsonb_build_object('applied', true);
end $$;

create function public.compass_checkout_get(p_key text, p_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_center text;
begin
  perform compass.assert_key(p_key);
  select k.center_id into v_center from compass.checkouts k
    where k.email = lower(trim(p_email)) and k.created_at > now() - interval '30 days';
  return jsonb_build_object('centerId', v_center);
end $$;

revoke all on function public.compass_subscription_get(text, text) from public, anon, authenticated;
revoke all on function public.compass_subscription_claim(text, text, text, text) from public, anon, authenticated;
revoke all on function public.compass_checkout_put(text, text, text) from public, anon, authenticated;
revoke all on function public.compass_checkout_get(text, text) from public, anon, authenticated;
grant execute on function public.compass_subscription_get(text, text) to anon;
grant execute on function public.compass_subscription_claim(text, text, text, text) to anon;
grant execute on function public.compass_checkout_put(text, text, text) to anon;
grant execute on function public.compass_checkout_get(text, text) to anon;

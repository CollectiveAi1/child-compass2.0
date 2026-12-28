-- Child Care Compass: each center's own Square account, for family card payments.
--
-- A director links the center's Square account through Square OAuth. The API
-- keeps the resulting tokens here, one row per center, and charges families'
-- invoices with them, so tuition goes into that center's account and not the
-- platform account that collects subscriptions.
--
-- access_token and refresh_token hold ciphertext: the API encrypts them
-- (AES-256-GCM, COMPASS_SQUARE_TOKEN_KEY, bound to the center id) before they
-- reach the database, so neither a database export nor a backup holds a usable
-- token. What directors see (business, location, status) lives on the center
-- record; nothing in this table is ever sent to a browser.
--
-- Same access model as the other compass tables: RLS on with no policies, not
-- exposed through the Data API, reached only through SECURITY DEFINER
-- functions that refuse any caller without the server-side key (COMPASS_DB_KEY).

create table compass.square_connections (
  center_id text primary key references compass.centers (id) on delete cascade,
  merchant_id text not null,
  access_token text not null,
  refresh_token text not null,
  expires_at timestamptz,
  scopes text not null default '',
  updated_at timestamptz not null default now()
);
create index square_connections_merchant_idx on compass.square_connections (merchant_id);
alter table compass.square_connections enable row level security;

-- A center's tokens: {merchantId, accessToken, refreshToken, expiresAt, scopes} or null.
create function public.compass_square_tokens_get(p_key text, p_center text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_row jsonb;
begin
  perform compass.assert_key(p_key);
  select jsonb_build_object('merchantId', s.merchant_id, 'accessToken', s.access_token, 'refreshToken', s.refresh_token,
                            'expiresAt', coalesce(to_char(s.expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'), ''), 'scopes', s.scopes)
    into v_row from compass.square_connections s where s.center_id = p_center;
  return v_row;
end $$;

-- Saves (or replaces) a center's tokens.
create function public.compass_square_tokens_put(p_key text, p_center text, p_merchant text, p_access text, p_refresh text, p_expires timestamptz, p_scopes text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform compass.assert_key(p_key);
  insert into compass.square_connections (center_id, merchant_id, access_token, refresh_token, expires_at, scopes, updated_at)
    values (p_center, p_merchant, p_access, p_refresh, p_expires, coalesce(p_scopes, ''), now())
    on conflict (center_id) do update
      set merchant_id = excluded.merchant_id, access_token = excluded.access_token, refresh_token = excluded.refresh_token,
          expires_at = excluded.expires_at, scopes = excluded.scopes, updated_at = now();
  return jsonb_build_object('applied', true);
end $$;

-- Forgets a center's tokens. Answers the merchant they were for and how many
-- other centers still link that merchant, so the API revokes Square's grant
-- only when no other center relies on it: {merchantId, sharedWith}.
create function public.compass_square_tokens_delete(p_key text, p_center text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_merchant text;
  v_shared integer := 0;
begin
  perform compass.assert_key(p_key);
  delete from compass.square_connections where center_id = p_center returning merchant_id into v_merchant;
  if v_merchant is not null then
    select count(*) into v_shared from compass.square_connections where merchant_id = v_merchant;
  end if;
  return jsonb_build_object('merchantId', v_merchant, 'sharedWith', v_shared);
end $$;

revoke all on function public.compass_square_tokens_get(text, text) from public, anon, authenticated;
revoke all on function public.compass_square_tokens_put(text, text, text, text, text, timestamptz, text) from public, anon, authenticated;
revoke all on function public.compass_square_tokens_delete(text, text) from public, anon, authenticated;
grant execute on function public.compass_square_tokens_get(text, text) to anon;
grant execute on function public.compass_square_tokens_put(text, text, text, text, text, timestamptz, text) to anon;
grant execute on function public.compass_square_tokens_delete(text, text) to anon;

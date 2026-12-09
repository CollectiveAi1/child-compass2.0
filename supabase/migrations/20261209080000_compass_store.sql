-- Child Compass persistent store.
--
-- Every record the API keeps (children, invoices, messages, …) is one row in
-- compass.records, keyed by (collection, id) with the record itself as jsonb.
-- Each commit bumps compass.state.revision and stamps the rows it wrote, so an
-- API instance can pull only what changed since the revision it last saw.
--
-- Access model: the compass schema is not exposed through the Data API and its
-- tables have RLS with no policies, so the publishable key reaches nothing
-- directly. The API talks to the two SECURITY DEFINER functions below, which
-- refuse any caller that does not present the server-side storage key
-- (COMPASS_DB_KEY); only its SHA-256 hash is stored, in compass.state.key_hash,
-- which is set outside of migrations so the hash never lands in git.

create schema if not exists compass;
revoke all on schema compass from public, anon, authenticated;

create table compass.state (
  id smallint primary key default 1 check (id = 1),
  revision bigint not null default 0,
  key_hash bytea
);
insert into compass.state (id) values (1);

create table compass.records (
  collection text not null,
  id text not null,
  data jsonb,
  deleted boolean not null default false,
  rev bigint not null,
  updated_at timestamptz not null default now(),
  primary key (collection, id)
);
create index records_rev_idx on compass.records (rev);

alter table compass.state enable row level security;
alter table compass.records enable row level security;

create function compass.assert_key(p_key text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_key is null or not exists (
    select 1 from compass.state s
    where s.id = 1 and s.key_hash is not null and s.key_hash = extensions.digest(p_key, 'sha256')
  ) then
    raise exception 'invalid storage key' using errcode = '28000';
  end if;
end $$;

-- Rows written after revision p_since (tombstones included, except on a first
-- load where p_since = 0), plus the current revision.
create function public.compass_sync(p_key text, p_since bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_rev bigint;
  v_rows jsonb;
begin
  perform compass.assert_key(p_key);
  select revision into v_rev from compass.state where id = 1;
  if p_since >= v_rev then
    return jsonb_build_object('revision', v_rev, 'rows', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('c', r.collection, 'i', r.id, 'd', r.data, 'x', r.deleted)), '[]'::jsonb)
    into v_rows
    from compass.records r
    where r.rev > p_since and (p_since > 0 or not r.deleted);
  return jsonb_build_object('revision', v_rev, 'rows', v_rows);
end $$;

-- Upserts p_rows ([{c, i, d}], d = null deletes) as one new revision. With
-- p_seed, it only writes into a store that has never been written to, so two
-- cold instances cannot both seed the demo data.
create function public.compass_commit(p_key text, p_rows jsonb, p_seed boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_prev bigint;
  v_rev bigint;
begin
  perform compass.assert_key(p_key);
  select revision into v_prev from compass.state where id = 1 for update;
  if p_seed and v_prev > 0 then
    return jsonb_build_object('revision', v_prev, 'previous', v_prev, 'applied', false);
  end if;
  v_rev := v_prev + 1;
  update compass.state set revision = v_rev where id = 1;
  insert into compass.records (collection, id, data, deleted, rev, updated_at)
  select e->>'c', e->>'i', nullif(e->'d', 'null'::jsonb), coalesce(e->'d', 'null'::jsonb) = 'null'::jsonb, v_rev, now()
  from jsonb_array_elements(p_rows) e
  on conflict (collection, id) do update
    set data = excluded.data, deleted = excluded.deleted, rev = excluded.rev, updated_at = excluded.updated_at;
  return jsonb_build_object('revision', v_rev, 'previous', v_prev, 'applied', true);
end $$;

revoke all on function compass.assert_key(text) from public, anon, authenticated;
revoke all on function public.compass_sync(text, bigint) from public, anon, authenticated;
revoke all on function public.compass_commit(text, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.compass_sync(text, bigint) to anon;
grant execute on function public.compass_commit(text, jsonb, boolean) to anon;

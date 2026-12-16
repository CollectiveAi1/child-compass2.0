-- Child Care Compass: one store per center, and sign-in memberships.
--
-- Until now compass.records held a single center. Every record now belongs to
-- a center (records.center_id) and each center keeps its own revision in
-- compass.centers, so an API instance loads and saves only the center of the
-- person making the request, and no request can ever read another center's
-- rows.
--
-- compass.members links a Supabase Auth user to the one center and app user
-- they sign in as. Sign-in itself (passwords, invite and reset emails) is
-- Supabase Auth; the API checks the person there, then looks them up here.
--
-- Same access model as before: the compass schema is not exposed through the
-- Data API, its tables have RLS with no policies, and the API reaches them only
-- through SECURITY DEFINER functions that refuse any caller without the
-- server-side storage key (COMPASS_DB_KEY).
--
-- Rows already stored (the single center the app ran with so far) move into a
-- center named by their own center record, so nothing is lost.

create table compass.centers (
  id text primary key,
  revision bigint not null default 0,
  created_at timestamptz not null default now()
);
alter table compass.centers enable row level security;

alter table compass.records add column center_id text;
update compass.records
  set center_id = coalesce((select r.id from compass.records r where r.collection = 'center' and not r.deleted limit 1), 'center-1');
insert into compass.centers (id, revision)
  select distinct r.center_id, (select s.revision from compass.state s where s.id = 1) from compass.records r;
alter table compass.records alter column center_id set not null;
alter table compass.records drop constraint records_pkey;
alter table compass.records add primary key (center_id, collection, id);
alter table compass.records add constraint records_center_fk foreign key (center_id) references compass.centers (id) on delete cascade;
drop index if exists compass.records_rev_idx;
create index records_center_rev_idx on compass.records (center_id, rev);

create table compass.members (
  auth_user_id uuid primary key,
  center_id text not null references compass.centers (id) on delete cascade,
  user_id text not null,
  created_at timestamptz not null default now(),
  unique (center_id, user_id)
);
alter table compass.members enable row level security;

-- The single-center functions are replaced by the per-center ones below.
drop function if exists public.compass_sync(text, bigint);
drop function if exists public.compass_commit(text, jsonb, boolean);

-- One center's rows written after revision p_since (tombstones included,
-- except on a first load where p_since = 0), plus its current revision.
-- A center that does not exist answers revision 0 with no rows.
create function public.compass_center_sync(p_key text, p_center text, p_since bigint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_rev bigint;
  v_rows jsonb;
begin
  perform compass.assert_key(p_key);
  select revision into v_rev from compass.centers where id = p_center;
  if v_rev is null then
    return jsonb_build_object('revision', 0, 'rows', '[]'::jsonb);
  end if;
  if p_since >= v_rev then
    return jsonb_build_object('revision', v_rev, 'rows', '[]'::jsonb);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('c', r.collection, 'i', r.id, 'd', r.data, 'x', r.deleted)), '[]'::jsonb)
    into v_rows
    from compass.records r
    where r.center_id = p_center and r.rev > p_since and (p_since > 0 or not r.deleted);
  return jsonb_build_object('revision', v_rev, 'rows', v_rows);
end $$;

-- Upserts p_rows ([{c, i, d}], d = null deletes) into one center as a new
-- revision. With p_create, it creates the center and writes only if no center
-- with that id exists yet (applied = false otherwise); without it, writing to a
-- center that does not exist is an error.
create function public.compass_center_commit(p_key text, p_center text, p_rows jsonb, p_create boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_prev bigint;
  v_rev bigint;
begin
  perform compass.assert_key(p_key);
  if p_create then
    insert into compass.centers (id) values (p_center) on conflict (id) do nothing;
    if not found then
      select revision into v_prev from compass.centers where id = p_center;
      return jsonb_build_object('revision', v_prev, 'previous', v_prev, 'applied', false);
    end if;
  end if;
  select revision into v_prev from compass.centers where id = p_center for update;
  if v_prev is null then
    raise exception 'unknown center' using errcode = 'P0002';
  end if;
  v_rev := v_prev + 1;
  update compass.centers set revision = v_rev where id = p_center;
  insert into compass.records (center_id, collection, id, data, deleted, rev, updated_at)
  select p_center, e->>'c', e->>'i', nullif(e->'d', 'null'::jsonb), coalesce(e->'d', 'null'::jsonb) = 'null'::jsonb, v_rev, now()
  from jsonb_array_elements(p_rows) e
  on conflict (center_id, collection, id) do update
    set data = excluded.data, deleted = excluded.deleted, rev = excluded.rev, updated_at = excluded.updated_at;
  return jsonb_build_object('revision', v_rev, 'previous', v_prev, 'applied', true);
end $$;

-- The center and app user a Supabase Auth user signs in as, or null.
create function public.compass_member_get(p_key text, p_auth_user uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_member jsonb;
begin
  perform compass.assert_key(p_key);
  select jsonb_build_object('authUserId', m.auth_user_id, 'centerId', m.center_id, 'userId', m.user_id)
    into v_member from compass.members m where m.auth_user_id = p_auth_user;
  return v_member;
end $$;

-- Links a Supabase Auth user to a center's app user. An auth user already
-- linked to a different center or user is refused (applied = false).
create function public.compass_member_put(p_key text, p_auth_user uuid, p_center text, p_user text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_existing compass.members;
begin
  perform compass.assert_key(p_key);
  select * into v_existing from compass.members where auth_user_id = p_auth_user;
  if found then
    return jsonb_build_object('applied', v_existing.center_id = p_center and v_existing.user_id = p_user);
  end if;
  insert into compass.members (auth_user_id, center_id, user_id) values (p_auth_user, p_center, p_user);
  return jsonb_build_object('applied', true);
end $$;

revoke all on function public.compass_center_sync(text, text, bigint) from public, anon, authenticated;
revoke all on function public.compass_center_commit(text, text, jsonb, boolean) from public, anon, authenticated;
revoke all on function public.compass_member_get(text, uuid) from public, anon, authenticated;
revoke all on function public.compass_member_put(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.compass_center_sync(text, text, bigint) to anon;
grant execute on function public.compass_center_commit(text, text, jsonb, boolean) to anon;
grant execute on function public.compass_member_get(text, uuid) to anon;
grant execute on function public.compass_member_put(text, uuid, text, text) to anon;

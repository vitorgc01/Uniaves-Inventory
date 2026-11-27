-- Execute uma vez no SQL Editor do projeto Supabase.
begin;
create table if not exists public.uniaves_connection_events (
 id bigint generated always as identity primary key,
 equipment_id text not null, host text not null, name text not null, location text not null, kind text not null,
 started_at timestamptz not null, last_seen timestamptz not null,
 recovered_at timestamptz, interrupted boolean not null default false
);
create unique index if not exists uniaves_connection_open on public.uniaves_connection_events(equipment_id) where recovered_at is null and not interrupted;
alter table public.uniaves_connection_events enable row level security;
revoke all on public.uniaves_connection_events from anon, authenticated;
create or replace view public.uniaves_connection_log as
 select id, equipment_id, host, name, location, kind, started_at, last_seen, recovered_at, interrupted
 from public.uniaves_connection_events where coalesce(recovered_at,last_seen)-started_at >= interval '30 minutes';
grant select on public.uniaves_connection_log to anon, authenticated;
create or replace function public.uniaves_track_connection() returns trigger
language plpgsql security definer set search_path = pg_catalog, public as $$
declare r jsonb; v_online jsonb; v_time timestamptz; v_event public.uniaves_connection_events%rowtype;
begin
 v_time := new.checked_at;
 if v_time is null then return new; end if;
 for r in select value from public.uniaves_inventory i cross join lateral jsonb_array_elements(i.records) where i.audience='public'
 loop
  select * into v_event from public.uniaves_connection_events where equipment_id=r->>'id' and recovered_at is null and not interrupted for update;
  v_online := new.statuses -> lower(btrim(r->>'host'));
  if v_event.id is not null and (v_time-v_event.last_seen > interval '3 minutes' or v_online is null or r->>'host' <> v_event.host) then
   update public.uniaves_connection_events set interrupted=true where id=v_event.id;
   v_event.id := null;
  end if;
  if v_online = 'false'::jsonb then
   if v_event.id is null then
    insert into public.uniaves_connection_events(equipment_id,host,name,location,kind,started_at,last_seen)
    values(r->>'id',r->>'host',coalesce(r->>'person',''),coalesce(r->>'sector',''),case when r->>'provider'='Impressora' then 'Impressora' else 'Máquina' end,v_time,v_time);
   else
    update public.uniaves_connection_events set last_seen=v_time where id=v_event.id and v_time >= last_seen;
   end if;
  elsif v_online = 'true'::jsonb and v_event.id is not null then
   update public.uniaves_connection_events set recovered_at=v_time,last_seen=v_time where id=v_event.id and v_time >= last_seen;
  end if;
 end loop;
 return new;
end $$;
revoke all on function public.uniaves_track_connection() from public;
drop trigger if exists uniaves_connection_history on public.uniaves_network_status;
create trigger uniaves_connection_history after insert or update on public.uniaves_network_status for each row execute function public.uniaves_track_connection();
commit;

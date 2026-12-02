-- Unified SUDF impact reporting.
-- Story and administrator records remain the source records; this ledger is
-- the consolidated, auditable contribution layer used by public reporting.

alter table public.impact_metrics
  add column if not exists metric_key text,
  add column if not exists entry_type text not null default 'contribution'
    check (entry_type in ('contribution', 'adjustment')),
  add column if not exists updated_at timestamptz not null default now();

update public.impact_metrics
set metric_key = case
  when lower(regexp_replace(trim(metric_name), '[^a-z0-9]+', '_', 'g')) in ('people_reached', 'people_screened', 'communities_engaged', 'activities_documented')
    then lower(regexp_replace(trim(metric_name), '[^a-z0-9]+', '_', 'g'))
  else coalesce(metric_key, lower(regexp_replace(trim(metric_name), '[^a-z0-9]+', '_', 'g')))
end
where metric_key is null;

alter table public.impact_metrics
  alter column metric_key set not null;

-- Derive a stable key from the current admin form's metric name.
create or replace function public.normalise_impact_metric_key()
returns trigger
language plpgsql
set search_path = public
as $function$
begin
  -- Always derive the key from the current metric name. This also keeps
  -- edits to an existing metric name from retaining a stale previous key.
  new.metric_key := lower(regexp_replace(trim(new.metric_name), '[^a-zA-Z0-9]+', '_', 'g'));
  return new;
end;
$function$;

drop trigger if exists impact_metrics_normalise_key on public.impact_metrics;
create trigger impact_metrics_normalise_key
before insert or update of metric_name, metric_key on public.impact_metrics
for each row execute function public.normalise_impact_metric_key();

create table if not exists public.impact_contributions (
  id uuid primary key default gen_random_uuid(),
  metric_key text not null,
  amount numeric not null,
  contribution_date date,
  source_type text not null check (source_type in ('field_story', 'admin_metric')),
  source_id uuid not null,
  source_label text,
  community_key text,
  is_active boolean not null default true,
  is_verified boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint impact_contributions_source_metric_unique unique (source_type, source_id, metric_key)
);

create index if not exists impact_contributions_metric_active_idx
  on public.impact_contributions (metric_key, is_active, is_verified);

create index if not exists impact_contributions_community_idx
  on public.impact_contributions (community_key)
  where community_key is not null and is_active;

alter table public.impact_contributions enable row level security;
revoke all on public.impact_contributions from anon, authenticated;
grant all on public.impact_contributions to service_role;

-- Keep story-derived contributions in sync on publish, edit, unpublish and delete.
create or replace function public.sync_field_story_impact_contributions()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  story_id uuid;
  story_status text;
  story_title text;
  story_date date;
  story_community text;
  reached integer;
  screened integer;
begin
  if tg_op = 'DELETE' then
    story_id := old.id;
  else
    story_id := new.id;
  end if;

  delete from public.impact_contributions
  where source_type = 'field_story' and source_id = story_id;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if new.status <> 'published' then
    return new;
  end if;

  story_title := new.title;
  story_date := new.activity_date;
  story_community := nullif(lower(trim(concat_ws('|',
    nullif(trim(new.venue), ''),
    nullif(trim(new.lga), ''),
    nullif(trim(new.state), '')
  ))), '');

  if new.people_reached is not null then
    insert into public.impact_contributions
      (metric_key, amount, contribution_date, source_type, source_id, source_label, community_key, metadata)
    values
      ('people_reached', new.people_reached, story_date, 'field_story', story_id, story_title, story_community,
       jsonb_build_object('story_slug', new.slug));
  end if;

  if new.people_screened is not null then
    insert into public.impact_contributions
      (metric_key, amount, contribution_date, source_type, source_id, source_label, community_key, metadata)
    values
      ('people_screened', new.people_screened, story_date, 'field_story', story_id, story_title, story_community,
       jsonb_build_object('story_slug', new.slug));
  end if;

  insert into public.impact_contributions
    (metric_key, amount, contribution_date, source_type, source_id, source_label, community_key, metadata)
  values
    ('activities_documented', 1, story_date, 'field_story', story_id, story_title, story_community,
     jsonb_build_object('story_slug', new.slug));

  return new;
end;
$$;

drop trigger if exists field_stories_sync_impact_contributions on public.field_stories;
create trigger field_stories_sync_impact_contributions
after insert or update or delete on public.field_stories
for each row execute function public.sync_field_story_impact_contributions();

-- Keep verified administrator-entered metrics in the same ledger.
create or replace function public.sync_admin_impact_contribution()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  delete from public.impact_contributions
  where source_type = 'admin_metric'
    and source_id = case when tg_op = 'DELETE' then old.id else new.id end;

  if tg_op = 'DELETE' then
    return old;
  end if;

  if new.verified and new.metric_value is not null then
    insert into public.impact_contributions
      (metric_key, amount, contribution_date, source_type, source_id, source_label,
       is_active, is_verified, metadata)
    values
      (new.metric_key, case when new.entry_type = 'adjustment' then -abs(new.metric_value) else new.metric_value end,
       coalesce(new.period_end, new.period_start, current_date),
       'admin_metric', new.id, new.metric_name,
       true, true,
       jsonb_build_object(
         'entry_type', new.entry_type,
         'period_start', new.period_start,
         'period_end', new.period_end,
         'source_note', new.source_note
       ));
  end if;

  return new;
end;
$$;

drop trigger if exists impact_metrics_sync_contribution on public.impact_metrics;
create trigger impact_metrics_sync_contribution
after insert or update or delete on public.impact_metrics
for each row execute function public.sync_admin_impact_contribution();

-- Backfill currently published stories and already verified manual metrics.
do $$
declare r record;
begin
  for r in select * from public.field_stories where status = 'published' loop
    delete from public.impact_contributions
    where source_type = 'field_story' and source_id = r.id;

    if r.people_reached is not null then
      insert into public.impact_contributions
        (metric_key, amount, contribution_date, source_type, source_id, source_label, community_key, metadata)
      values ('people_reached', r.people_reached, r.activity_date, 'field_story', r.id, r.title,
        nullif(lower(trim(concat_ws('|', nullif(trim(r.venue), ''), nullif(trim(r.lga), ''), nullif(trim(r.state), '')))), ''),
        jsonb_build_object('story_slug', r.slug));
    end if;
    if r.people_screened is not null then
      insert into public.impact_contributions
        (metric_key, amount, contribution_date, source_type, source_id, source_label, community_key, metadata)
      values ('people_screened', r.people_screened, r.activity_date, 'field_story', r.id, r.title,
        nullif(lower(trim(concat_ws('|', nullif(trim(r.venue), ''), nullif(trim(r.lga), ''), nullif(trim(r.state), '')))), ''),
        jsonb_build_object('story_slug', r.slug));
    end if;
    insert into public.impact_contributions
      (metric_key, amount, contribution_date, source_type, source_id, source_label, community_key, metadata)
    values ('activities_documented', 1, r.activity_date, 'field_story', r.id, r.title,
      nullif(lower(trim(concat_ws('|', nullif(trim(r.venue), ''), nullif(trim(r.lga), ''), nullif(trim(r.state), '')))), ''),
      jsonb_build_object('story_slug', r.slug));
  end loop;

  for r in select * from public.impact_metrics where verified = true and metric_value is not null loop
    insert into public.impact_contributions
      (metric_key, amount, contribution_date, source_type, source_id, source_label, metadata)
    values (r.metric_key, case when r.entry_type = 'adjustment' then -abs(r.metric_value) else r.metric_value end, coalesce(r.period_end, r.period_start, current_date),
      'admin_metric', r.id, r.metric_name,
      jsonb_build_object('entry_type', r.entry_type, 'period_start', r.period_start,
        'period_end', r.period_end, 'source_note', r.source_note))
    on conflict (source_type, source_id, metric_key) do update
      set amount = excluded.amount, contribution_date = excluded.contribution_date,
          source_label = excluded.source_label, metadata = excluded.metadata,
          is_active = true, is_verified = true, updated_at = now();
  end loop;
end;
$$;

-- A single row per public metric. Community count is distinct locations, not
-- a sum of stories; stories lacking location metadata do not invent a community.
create or replace view public.impact_metric_totals
with (security_invoker = true)
as
select 'people_reached'::text as metric_key,
       coalesce(sum(amount), 0)::numeric as metric_value
from public.impact_contributions
where is_active and is_verified and metric_key = 'people_reached'
union all
select 'people_screened',
       coalesce(sum(amount), 0)::numeric
from public.impact_contributions
where is_active and is_verified and metric_key = 'people_screened'
union all
select 'activities_documented',
       coalesce(sum(amount), 0)::numeric
from public.impact_contributions
where is_active and is_verified and metric_key = 'activities_documented'
union all
select 'communities_engaged',
       (
         select count(distinct community_key)::numeric
         from public.impact_contributions
         where is_active and is_verified and source_type = 'field_story'
           and metric_key = 'activities_documented' and community_key is not null
       )
       + coalesce((
         select sum(amount)
         from public.impact_contributions
         where is_active and is_verified and source_type = 'admin_metric'
           and metric_key = 'communities_engaged'
       ), 0)::numeric;

revoke all on public.impact_metric_totals from anon, authenticated;
grant select on public.impact_metric_totals to service_role;

-- The homepage currently uses a service-role Supabase client. The view is
-- intentionally not publicly exposed; public figures are served server-side.

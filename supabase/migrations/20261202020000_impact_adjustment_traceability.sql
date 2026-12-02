-- Trace each impact adjustment to the source record it corrects.
alter table public.impact_metrics
  add column if not exists adjustment_reason text,
  add column if not exists adjusts_source_type text
    check (adjusts_source_type in ('field_story', 'admin_metric')),
  add column if not exists adjusts_source_id uuid,
  add column if not exists adjusts_source_label text;

create index if not exists impact_metrics_adjustment_source_idx
  on public.impact_metrics (adjusts_source_type, adjusts_source_id)
  where adjusts_source_id is not null;

-- Keep trace details with the ledger row used for public totals.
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
      (new.metric_key,
       case when new.entry_type = 'adjustment' then -abs(new.metric_value) else new.metric_value end,
       coalesce(new.period_end, new.period_start, current_date),
       'admin_metric', new.id, new.metric_name,
       true, true,
       jsonb_build_object(
         'entry_type', new.entry_type,
         'period_start', new.period_start,
         'period_end', new.period_end,
         'source_note', new.source_note,
         'adjustment_reason', new.adjustment_reason,
         'adjusts_source_type', new.adjusts_source_type,
         'adjusts_source_id', new.adjusts_source_id,
         'adjusts_source_label', new.adjusts_source_label
       ));
  end if;

  return new;
end;
$$;

-- Refresh all admin-ledger metadata after the trigger function is replaced.
do $$
declare r record;
begin
  for r in select * from public.impact_metrics where verified = true and metric_value is not null loop
    delete from public.impact_contributions where source_type = 'admin_metric' and source_id = r.id;
    insert into public.impact_contributions
      (metric_key, amount, contribution_date, source_type, source_id, source_label, metadata)
    values
      (r.metric_key, case when r.entry_type = 'adjustment' then -abs(r.metric_value) else r.metric_value end,
       coalesce(r.period_end, r.period_start, current_date), 'admin_metric', r.id, r.metric_name,
       jsonb_build_object('entry_type', r.entry_type, 'period_start', r.period_start,
         'period_end', r.period_end, 'source_note', r.source_note,
         'adjustment_reason', r.adjustment_reason,
         'adjusts_source_type', r.adjusts_source_type,
         'adjusts_source_id', r.adjusts_source_id,
         'adjusts_source_label', r.adjusts_source_label));
  end loop;
end;
$$;

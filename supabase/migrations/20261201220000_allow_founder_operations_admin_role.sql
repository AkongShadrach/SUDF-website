-- Keep the application role model and database constraints aligned.
-- admin_email is the stable role key displayed as "Founder & Operations".

alter table public.sudf_admin_users
  drop constraint if exists sudf_admin_users_role_check;

alter table public.sudf_admin_users
  add constraint sudf_admin_users_role_check
  check (role = any (array[
    'super_admin'::text,
    'content_editor'::text,
    'admin_email'::text
  ]));

alter table public.sudf_admin_audit_logs
  drop constraint if exists sudf_admin_audit_logs_actor_role_check;

alter table public.sudf_admin_audit_logs
  add constraint sudf_admin_audit_logs_actor_role_check
  check (
    actor_role is null
    or actor_role = any (array[
      'super_admin'::text,
      'content_editor'::text,
      'admin_email'::text
    ])
  );

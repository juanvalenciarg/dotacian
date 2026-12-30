-- Migración: las solicitudes obedecen la política de compras activa.
-- Ejecutar completa en el SQL Editor de Supabase (proyecto awuhvewotmwelurmjvmu),
-- DESPUÉS de supabase_migration_purchasing_portal.sql y supabase_migration_politica_compras.sql.
-- Se puede ejecutar más de una vez. No borra datos.
--
-- ⚠ Reemplaza purchase_add_option, purchase_choose y purchase_decide. Si algún día vuelves a
--   ejecutar la migración del portal, ejecuta esta de nuevo después: aquella restaura las
--   funciones sin política y abre las internas.
--
-- Con una política activa:
--   · Al elegir una opción, su monto define el tramo. Un pago mensual cuenta por 12 meses.
--   · Se exigen las cotizaciones del tramo, de proveedores distintos, salvo excepción justificada.
--   · Cada paso de aprobación lo decide su responsable, en orden. Quien pide no aprueba lo suyo.
-- Sin política activa, y en las compras que ya estaban en curso, todo sigue como antes.

begin;

-- ── 1. Tablas ───────────────────────────────────────────────────────────────
alter table purchase_processes add column if not exists policy_type text;       -- null = se deduce
alter table purchase_processes add column if not exists policy_version_id uuid references purchase_policy_versions(id);
alter table purchase_processes add column if not exists policy_tier text;
alter table purchase_processes add column if not exists policy_exception jsonb; -- { kind, reason, due_at, completed_at }

-- Quién cubre cada paso. area vacía = todas las áreas
create table if not exists purchase_approvers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  step text not null check (step in ('jefe', 'centro', 'finanzas', 'direccion', 'urgente')),
  area text not null default '',
  user_id uuid not null,
  created_by uuid,
  created_at timestamptz not null default now()
);
create unique index if not exists purchase_approvers_idx on purchase_approvers (company_id, step, lower(area), user_id);

create table if not exists purchase_approvals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  process_id uuid not null references purchase_processes(id) on delete cascade,
  position int not null,
  step text not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'aprobada')),
  decided_by uuid,
  decided_by_name text,
  note text,
  decided_at timestamptz,
  unique (process_id, position)
);

do $$
declare t text;
begin
  foreach t in array array['purchase_approvers', 'purchase_approvals'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('drop policy if exists purchase_read on %I', t);
  end loop;
end;
$$;
create policy purchase_read on purchase_approvers for select to authenticated
  using (purchase_role(company_id) in ('compras', 'aprobador'));
create policy purchase_read on purchase_approvals for select to authenticated
  using (process_id in (select id from purchase_processes));

-- ── 2. Reglas internas ──────────────────────────────────────────────────────
create or replace function purchase_step_name(p_step text) returns text
language sql immutable as $$
  select case p_step when 'jefe' then 'Jefe directo' when 'centro' then 'Centro de costo' when 'finanzas' then 'Finanzas'
    when 'direccion' then 'Dirección' when 'urgente' then 'Compras urgentes' else p_step end;
$$;

-- Tipo de compra de una solicitud. Igual que typeFor en portal-politica.js
create or replace function purchase_type_for(p_type text, p_category text, p_title text) returns text
language sql immutable as $$
  select case
    when p_type is not null then p_type
    when p_category in ('software', 'crm') then 'software'
    when p_category = 'equipos' then 'computo'
    when p_title ~* '(uniforme|dotaci[oó]n|calzado|playera|camisa|overol)' then 'uniformes'
    when p_title ~* '(merch|promocional|souvenir)' then 'merchandise'
    else 'servicios' end;
$$;

-- Qué pide la política activa para una solicitud y un precio. null = no hay política activa
create or replace function purchase_tier_rule(p_process uuid, p_amount numeric, p_monthly boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p purchase_processes; v purchase_policy_versions; v_type text; v_tiers jsonb; t jsonb; v_at int;
  v_total numeric := p_amount * case when p_monthly then 12 else 1 end;
begin
  select * into p from purchase_processes where id = p_process;
  select * into v from purchase_policy_versions where company_id = p.company_id and status = 'activa';
  if v.id is null then return null; end if;
  v_type := purchase_type_for(p.policy_type, p.category, p.title);
  v_tiers := v.config -> 'tiers';
  if (v.config -> 'types') ? v_type and coalesce(v.config -> 'details' -> v_type ? 'tiers', false) then
    v_tiers := v.config -> 'details' -> v_type -> 'tiers';
  end if;
  for i in 0..3 loop
    v_at := i; -- la variable del ciclo no existe fuera de él
    t := v_tiers -> i;
    exit when i = 3 or v_total < (t ->> 'max')::numeric;
  end loop;
  return jsonb_build_object('version_id', v.id, 'number', v.number, 'total', v_total,
    'tier', (array['Menor', 'Estándar', 'Relevante', 'Estratégica'])[v_at + 1],
    'quotes', (t ->> 'quotes')::int, 'steps', to_jsonb(string_to_array(t ->> 'route', '_')), 'urgent', v.config -> 'urgent');
end;
$$;

-- ¿Puede esta persona aprobar compras en la empresa?
create or replace function purchase_is_approver(p_company uuid, p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_user = p_company or exists (
    select 1 from company_user u join purchase_members m on m.user_id = u.id and m.company_id = p_company
    where u.id = p_user and u.company_id = p_company and m.role in ('compras', 'aprobador'));
$$;

-- Si le toca decidir a la persona logueada: 'asignado', 'respaldo' o null.
-- El respaldo solo existe cuando el paso no tiene a nadie distinto de quien pidió:
-- el dueño; si él pidió, otro aprobador; y si no hay nadie más, él mismo con motivo.
create or replace function purchase_approval_mode(p_process uuid) returns text
language plpgsql stable security definer set search_path = public as $$
declare p purchase_processes; v_step text; v_ids uuid[];
begin
  select * into p from purchase_processes where id = p_process;
  if p.stage is distinct from 'aprobacion' or not coalesce(purchase_is_approver(p.company_id, auth.uid()), false) then return null; end if;
  select step into v_step from purchase_approvals where process_id = p.id and status = 'pendiente' order by position limit 1;
  if v_step is null then return null; end if;
  select array_agg(a.user_id) into v_ids from purchase_approvers a
  where a.company_id = p.company_id and a.step = v_step and (a.area = '' or lower(a.area) = lower(p.area))
    and a.user_id <> p.requested_by and purchase_is_approver(p.company_id, a.user_id);
  if v_ids is not null then return case when auth.uid() = any (v_ids) then 'asignado' end; end if;
  if p.requested_by <> p.company_id then return case when auth.uid() = p.company_id then 'respaldo' end; end if;
  if auth.uid() <> p.requested_by or not exists (
    select 1 from company_user u where u.company_id = p.company_id and u.id <> p.requested_by and purchase_is_approver(p.company_id, u.id)) then
    return 'respaldo';
  end if;
  return null;
end;
$$;

-- ── 3. Opciones y elección ──────────────────────────────────────────────────
create or replace function purchase_add_option(p_process uuid, p_provider text, p_detail text, p_amount numeric, p_monthly boolean) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes; v_max int;
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras');
  if p.stage <> 'solicitud' then raise exception 'Esta solicitud ya avanzó de etapa'; end if;
  -- Un tramo puede pedir hasta 5 cotizaciones
  v_max := case when exists (select 1 from purchase_policy_versions where company_id = p.company_id and status = 'activa') then 5
    else coalesce((select options_count from purchase_policies where company_id = p.company_id), 3) end;
  if (select count(*) from purchase_options where process_id = p.id) >= v_max then
    raise exception 'La política permite hasta % opciones por solicitud', v_max;
  end if;
  insert into purchase_options (company_id, process_id, provider_name, detail, amount, monthly)
  values (p.company_id, p.id, btrim(p_provider), nullif(btrim(p_detail), ''), p_amount, coalesce(p_monthly, false));
end;
$$;

create or replace function purchase_choose_with(p_option uuid, p_kind text, p_reason text) returns text
language plpgsql security definer set search_path = public as $$
declare o purchase_options; p purchase_processes; r jsonb; v_provider uuid; v_role text; v_chooser text; v_count int; v_have int;
  v_steps text[]; v_reason text := left(btrim(coalesce(p_reason, '')), 400);
begin
  select * into o from purchase_options where id = p_option;
  perform purchase_require(o.company_id, 'compras', 'area');
  select * into p from purchase_processes where id = o.process_id for update;
  v_role := purchase_role(p.company_id);
  select coalesce(max(chooser), 'compras'), coalesce(max(options_count), 3) into v_chooser, v_count
  from purchase_policies where company_id = p.company_id;
  if v_role <> v_chooser then
    raise exception 'Según la política de compras, la opción la elige %', case v_chooser when 'area' then 'el área que pidió' else 'Compras' end;
  end if;
  if v_role = 'area' and p.requested_by <> auth.uid() and p.area is distinct from purchase_area(p.company_id) then
    raise exception 'Tu perfil no permite esta acción';
  end if;
  if p.stage <> 'solicitud' then raise exception 'Esta solicitud ya avanzó de etapa'; end if;

  r := purchase_tier_rule(p.id, o.amount, o.monthly);
  if r is null then
    if p_kind is not null then raise exception 'Las excepciones necesitan una política activa'; end if;
    if v_role = 'area' and (select count(*) from purchase_options where process_id = p.id) < v_count then
      raise exception 'Compras aún está completando las opciones';
    end if;
  else
    select count(distinct lower(btrim(provider_name))) into v_have from purchase_options where process_id = p.id;
    v_steps := array(select jsonb_array_elements_text(r -> 'steps'));
    if p_kind is null then
      if v_have < (r ->> 'quotes')::int then
        raise exception 'Este monto pide % cotizaciones de proveedores distintos y hay %', r ->> 'quotes', v_have;
      end if;
    elsif p_kind not in ('unico', 'urgente') then raise exception 'La excepción no es válida';
    elsif v_reason = '' then raise exception 'Explica el motivo de la excepción';
    elsif p_kind = 'urgente' then
      if (r -> 'urgent' ->> 'on')::boolean is not true then raise exception 'Tu política no permite compras urgentes'; end if;
      if (r ->> 'total')::numeric > (r -> 'urgent' ->> 'max')::numeric then
        raise exception 'El monto supera el máximo para compras urgentes';
      end if;
      if exists (select 1 from purchase_processes x where x.company_id = p.company_id and x.requested_by = p.requested_by and x.stage <> 'cancelado'
                 and x.policy_exception ->> 'kind' = 'urgente' and x.policy_exception ->> 'completed_at' is null
                 and (x.policy_exception ->> 'due_at')::timestamptz < now()) then
        raise exception 'Hay una compra urgente anterior con soportes vencidos. Complétala antes de pedir otra';
      end if;
      v_steps := array['urgente'];
    end if;
  end if;

  insert into purchase_providers (company_id, name, category) values (p.company_id, o.provider_name, p.category)
  on conflict (company_id, lower(name)) do nothing;
  select id into v_provider from purchase_providers where company_id = p.company_id and lower(name) = lower(o.provider_name);
  perform purchase_ask_formal(v_provider);
  update purchase_processes set provider_id = v_provider, provider_name = o.provider_name, amount = o.amount, monthly = o.monthly,
    policy_version_id = (r ->> 'version_id')::uuid, policy_tier = r ->> 'tier',
    policy_exception = case when p_kind is not null then jsonb_build_object('kind', p_kind, 'reason', v_reason) end
  where id = p.id;
  delete from purchase_approvals where process_id = p.id;
  if r is not null then
    insert into purchase_approvals (company_id, process_id, position, step)
    select p.company_id, p.id, s.ord, s.step from unnest(v_steps) with ordinality as s(step, ord);
    perform purchase_log(p.id, 'Política versión ' || (r ->> 'number') || ', tramo ' || (r ->> 'tier') || case p_kind
      when 'unico' then '. Proveedor único: ' || v_reason when 'urgente' then '. Compra urgente: ' || v_reason else '' end);
  end if;
  perform purchase_move(p.id, 'documentos', 'Se eligió a ' || o.provider_name);
  perform purchase_sync_documents(v_provider);
  return (select stage from purchase_processes where id = p.id);
end;
$$;

create or replace function purchase_choose(p_option uuid) returns text
language sql security definer set search_path = public as $$ select purchase_choose_with(p_option, null, null); $$;

create or replace function purchase_choose_exception(p_option uuid, p_kind text, p_reason text) returns text
language sql security definer set search_path = public as $$ select purchase_choose_with(p_option, coalesce(p_kind, ''), p_reason); $$;

-- ── 4. Aprobación por pasos ─────────────────────────────────────────────────
create or replace function purchase_decide(p_process uuid, p_approve boolean, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes; a purchase_approvals; v_mode text; v_note text := nullif(left(btrim(p_note), 400), '');
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras', 'aprobador');
  if p.stage <> 'aprobacion' then raise exception 'Esta compra ya no espera aprobación'; end if;

  if p.policy_version_id is not null then
    select * into a from purchase_approvals where process_id = p.id and status = 'pendiente' order by position limit 1;
    v_mode := purchase_approval_mode(p.id);
    if a.id is null or v_mode is null then raise exception 'Este paso le corresponde a otra persona'; end if;
    if p_approve is true then
      if v_mode = 'respaldo' and v_note is null then raise exception 'Este paso no tiene responsable. Explica por qué lo apruebas tú'; end if;
      update purchase_approvals set status = 'aprobada', decided_by = auth.uid(), decided_by_name = purchase_actor(), note = v_note, decided_at = now() where id = a.id;
      perform purchase_log(p.id, purchase_step_name(a.step) || ' aprobó' || case v_mode when 'respaldo' then ' (respaldo)' else '' end || coalesce(': ' || v_note, ''));
      if exists (select 1 from purchase_approvals where process_id = p.id and status = 'pendiente') then return; end if;
      if p.policy_exception ->> 'kind' = 'urgente' then
        update purchase_processes set policy_exception = policy_exception || jsonb_build_object('due_at', now() + interval '72 hours') where id = p.id;
      end if;
      perform purchase_move(p.id, 'contrato', 'Se aprobó la compra');
      return;
    end if;
  elsif p_approve is true then
    perform purchase_move(p.id, 'contrato', 'Se aprobó la compra' || coalesce(': ' || v_note, ''));
    return;
  end if;

  if v_note is null then raise exception 'Explica qué debe cambiar para devolver la compra'; end if;
  update purchase_processes
  set stage = 'solicitud', stage_dates = jsonb_build_object('solicitud', p.stage_dates -> 'solicitud'),
      provider_id = null, provider_name = null, amount = 0, monthly = false,
      policy_version_id = null, policy_tier = null, policy_exception = null
  where id = p.id;
  delete from purchase_approvals where process_id = p.id;
  perform purchase_log(p.id, 'Se devolvió a solicitud: ' || v_note);
end;
$$;

-- ── 5. Lo que usa el portal ─────────────────────────────────────────────────
-- La política activa la puede consultar cualquier perfil: el área necesita saber qué le piden
create or replace function purchase_active_policy(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras', 'aprobador', 'area');
  return (select jsonb_build_object('number', number, 'config', config) from purchase_policy_versions where company_id = p_company and status = 'activa');
end;
$$;

create or replace function purchase_my_turns(p_company uuid) returns table (process_id uuid, mode text)
language sql stable security definer set search_path = public as $$
  select t.id, t.mode from (
    select p.id, purchase_approval_mode(p.id) as mode from purchase_processes p
    where p.company_id = p_company and p.stage = 'aprobacion') t
  where t.mode is not null;
$$;

create or replace function purchase_approver_list(p_company uuid)
returns table (id uuid, step text, area text, user_id uuid, name text, valid boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras', 'aprobador');
  return query
  select a.id, a.step, a.area, a.user_id,
    coalesce((select coalesce(nullif(btrim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), ''), u.email)::text from company_user u where u.id = a.user_id limit 1), 'Persona sin acceso'),
    purchase_is_approver(p_company, a.user_id)
  from purchase_approvers a where a.company_id = p_company
  order by array_position(array['jefe', 'centro', 'finanzas', 'direccion', 'urgente'], a.step), a.area;
end;
$$;

create or replace function purchase_add_approver(p_company uuid, p_step text, p_area text, p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras');
  if not coalesce(purchase_is_approver(p_company, p_user), false) then
    raise exception 'Esa persona necesita el perfil Aprobador o Compras';
  end if;
  insert into purchase_approvers (company_id, step, area, user_id, created_by)
  values (p_company, p_step, left(btrim(coalesce(p_area, '')), 60), p_user, auth.uid())
  on conflict do nothing;
end;
$$;

create or replace function purchase_remove_approver(p_approver uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require((select company_id from purchase_approvers where id = p_approver), 'compras');
  delete from purchase_approvers where id = p_approver;
end;
$$;

create or replace function purchase_set_type(p_process uuid, p_type text) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes;
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras');
  if p.stage <> 'solicitud' then raise exception 'Esta solicitud ya avanzó de etapa'; end if;
  if not exists (select 1 from purchase_policy_versions where company_id = p.company_id and status = 'activa' and (config -> 'types') ? p_type) then
    raise exception 'Ese tipo no está en la política activa';
  end if;
  update purchase_processes set policy_type = p_type where id = p.id;
end;
$$;

create or replace function purchase_complete_exception(p_process uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes;
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras');
  if p.policy_exception ->> 'due_at' is null or p.policy_exception ->> 'completed_at' is not null then
    raise exception 'Esta compra no tiene soportes pendientes';
  end if;
  update purchase_processes set policy_exception = policy_exception || jsonb_build_object('completed_at', now()) where id = p.id;
  perform purchase_log(p.id, 'Se completaron los soportes de la compra urgente');
end;
$$;

-- ── 6. Quién puede llamar cada función ──────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname in (
             'purchase_step_name', 'purchase_type_for', 'purchase_tier_rule', 'purchase_is_approver', 'purchase_approval_mode', 'purchase_choose_with',
             'purchase_add_option', 'purchase_choose', 'purchase_choose_exception', 'purchase_decide', 'purchase_active_policy', 'purchase_my_turns',
             'purchase_approver_list', 'purchase_add_approver', 'purchase_remove_approver', 'purchase_set_type', 'purchase_complete_exception') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname not in ('purchase_step_name', 'purchase_type_for', 'purchase_tier_rule', 'purchase_is_approver', 'purchase_approval_mode', 'purchase_choose_with') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end;
$$;

commit;

notify pgrst, 'reload schema';

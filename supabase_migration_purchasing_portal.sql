-- Migración: portal de compras (/app) — procesos, proveedores, documentos,
-- contratos, pagos y perfiles.
-- Ejecutar completa en el SQL Editor de Supabase (proyecto awuhvewotmwelurmjvmu).
-- Solo crea objetos nuevos (purchase_*); no modifica ni borra tablas existentes.
-- Se puede ejecutar más de una vez.
--
-- Perfiles (por empresa):
--   compras    → todo. El dueño de la empresa (company_profile.id) siempre lo es.
--   aprobador  → ve todo; aprueba o devuelve compras.
--   area       → pide y ve solo lo suyo o lo de su área. Perfil inicial de
--                cualquier miembro (company_user) hasta que Compras lo cambie.
--
-- Las tablas solo se leen directamente (RLS). Toda escritura pasa por las
-- funciones de abajo, que validan el perfil y la etapa del proceso.

begin;

-- ── 1. Tablas ───────────────────────────────────────────────────────────────
create table if not exists purchase_members (
  user_id uuid primary key,
  company_id uuid not null references company_profile(id) on delete cascade,
  role text not null default 'area' check (role in ('compras', 'aprobador', 'area')),
  area text
);

create table if not exists purchase_policies (
  company_id uuid primary key references company_profile(id) on delete cascade,
  options_count int not null default 3 check (options_count between 3 and 5),
  chooser text not null default 'compras' check (chooser in ('compras', 'area'))
);

create table if not exists purchase_providers (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  category text,
  contact_name text,
  contact_email text,
  formal_requested_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists purchase_providers_name_idx on purchase_providers (company_id, lower(name));

create table if not exists purchase_documents (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  provider_id uuid not null references purchase_providers(id) on delete cascade,
  name text not null,
  position int not null default 0,
  status text not null default 'solicitado' check (status in ('solicitado', 'recibido')),
  expires_on date,
  unique (provider_id, name)
);

create table if not exists purchase_processes (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  number int not null,
  title text not null check (btrim(title) <> ''),
  area text not null,
  requested_by uuid not null,
  requested_by_name text not null,
  category text not null default 'servicio',
  brief jsonb not null default '[]',
  stage text not null default 'solicitud' check (stage in ('solicitud', 'documentos', 'aprobacion', 'contrato', 'cerrado')),
  stage_dates jsonb not null default '{}',
  provider_id uuid references purchase_providers(id),
  provider_name text,
  amount numeric(14,2) not null default 0,
  monthly boolean not null default false,
  created_at timestamptz not null default now(),
  unique (company_id, number)
);

create table if not exists purchase_options (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  process_id uuid not null references purchase_processes(id) on delete cascade,
  provider_name text not null check (btrim(provider_name) <> ''),
  detail text,
  amount numeric(14,2) not null check (amount >= 0),
  monthly boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists purchase_options_process_idx on purchase_options (process_id);

create table if not exists purchase_clauses (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  process_id uuid not null references purchase_processes(id) on delete cascade,
  title text not null,
  original text not null default '',
  proposed text not null,
  proposed_by text not null check (proposed_by in ('empresa', 'proveedor')),
  status text not null default 'abierta' check (status in ('abierta', 'aceptada', 'rechazada')),
  created_at timestamptz not null default now()
);
create index if not exists purchase_clauses_process_idx on purchase_clauses (process_id);

create table if not exists purchase_events (
  id bigint generated always as identity primary key,
  company_id uuid not null references company_profile(id) on delete cascade,
  process_id uuid not null references purchase_processes(id) on delete cascade,
  text text not null,
  actor_id uuid,
  actor_name text,
  created_at timestamptz not null default now()
);
create index if not exists purchase_events_process_idx on purchase_events (process_id);

create table if not exists purchase_payments (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  process_id uuid references purchase_processes(id) on delete set null,
  name text not null,
  provider_name text,
  amount numeric(14,2) not null check (amount >= 0),
  due_on date not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'renovar', 'cancelado'))
);
create index if not exists purchase_payments_company_idx on purchase_payments (company_id);

-- ── 2. Perfil del usuario logueado (null si no es de la empresa) ────────────
create or replace function purchase_role(p_company uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from company_profile where id = p_company and id = auth.uid()) then 'compras'
    else (select coalesce(m.role, 'area')
          from company_user u
          left join purchase_members m on m.user_id = u.id and m.company_id = u.company_id
          where u.id = auth.uid() and u.company_id = p_company)
  end;
$$;

create or replace function purchase_area(p_company uuid) returns text
language sql stable security definer set search_path = public as $$
  select area from purchase_members where user_id = auth.uid() and company_id = p_company;
$$;

create or replace function purchase_actor() returns text
language sql stable security definer set search_path = public as $$
  select coalesce((select coalesce(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), email)
                   from company_user where id = auth.uid()), 'Usuario');
$$;

-- Falla si el usuario no tiene uno de los perfiles pedidos
create or replace function purchase_require(p_company uuid, variadic p_roles text[]) returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if coalesce(purchase_role(p_company), '') <> all (p_roles) then
    raise exception 'Tu perfil no permite esta acción';
  end if;
end;
$$;

create or replace function purchase_log(p_process uuid, p_text text) returns void
language sql security definer set search_path = public as $$
  insert into purchase_events (company_id, process_id, text, actor_id, actor_name)
  select company_id, id, p_text, auth.uid(), purchase_actor() from purchase_processes where id = p_process;
$$;

-- ── 3. Lectura (RLS) ────────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['purchase_members','purchase_policies','purchase_providers','purchase_documents',
    'purchase_processes','purchase_options','purchase_clauses','purchase_events','purchase_payments'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('drop policy if exists purchase_read on %I', t);
  end loop;
  -- Información comercial: solo Compras y aprobadores
  foreach t in array array['purchase_members','purchase_providers','purchase_documents','purchase_clauses','purchase_payments'] loop
    execute format('create policy purchase_read on %I for select to authenticated using (purchase_role(company_id) in (''compras'', ''aprobador''))', t);
  end loop;
end;
$$;

create policy purchase_read on purchase_policies for select to authenticated
  using (purchase_role(company_id) is not null);

create policy purchase_read on purchase_processes for select to authenticated
  using (purchase_role(company_id) in ('compras', 'aprobador')
    or (purchase_role(company_id) = 'area' and (requested_by = auth.uid() or area = purchase_area(company_id))));

-- Siguen la visibilidad de su proceso
create policy purchase_read on purchase_options for select to authenticated
  using (process_id in (select id from purchase_processes));
create policy purchase_read on purchase_events for select to authenticated
  using (process_id in (select id from purchase_processes));

-- ── 4. Reglas internas ──────────────────────────────────────────────────────
create or replace function purchase_move(p_process uuid, p_stage text, p_text text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update purchase_processes
  set stage = p_stage, stage_dates = stage_dates || jsonb_build_object(p_stage, now())
  where id = p_process;
  perform purchase_log(p_process, p_text);
end;
$$;

create or replace function purchase_ask_formal(p_provider uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update purchase_providers set formal_requested_at = coalesce(formal_requested_at, now()) where id = p_provider;
  insert into purchase_documents (company_id, provider_id, name, position)
  select v.company_id, v.id, d.name, d.ord
  from purchase_providers v,
       unnest(array['Registro fiscal', 'Registro de la empresa', 'Certificado bancario', 'Póliza de seguro']) with ordinality as d(name, ord)
  where v.id = p_provider
  on conflict (provider_id, name) do nothing;
end;
$$;

-- Con todos los documentos vigentes, sus procesos pasan a aprobación
create or replace function purchase_sync_documents(p_provider uuid) returns int
language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  if not exists (select 1 from purchase_documents where provider_id = p_provider)
     or exists (select 1 from purchase_documents where provider_id = p_provider
                and (status <> 'recibido' or expires_on is null or expires_on < current_date)) then
    return 0;
  end if;
  for r in select id, provider_name from purchase_processes where provider_id = p_provider and stage = 'documentos' for update loop
    perform purchase_move(r.id, 'aprobacion', r.provider_name || ' tiene sus documentos completos');
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ── 5. Acciones del portal ──────────────────────────────────────────────────
create or replace function purchase_context(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_role text := purchase_role(p_company);
begin
  if v_role is null then return jsonb_build_object('role', null); end if;
  return jsonb_build_object('role', v_role, 'area', purchase_area(p_company), 'name', purchase_actor(),
    'options', coalesce((select options_count from purchase_policies where company_id = p_company), 3),
    'chooser', coalesce((select chooser from purchase_policies where company_id = p_company), 'compras'));
end;
$$;

create or replace function purchase_create_request(p_company uuid, p_title text, p_category text, p_brief jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_id uuid; v_number int; v_role text := purchase_role(p_company);
begin
  perform purchase_require(p_company, 'compras', 'aprobador', 'area');
  if jsonb_typeof(p_brief) is distinct from 'array' or length(p_brief::text) > 10000 then
    raise exception 'La ficha no es válida';
  end if;
  perform pg_advisory_xact_lock(hashtext('purchase' || p_company::text));
  select coalesce(max(number), 1000) + 1 into v_number from purchase_processes where company_id = p_company;
  insert into purchase_processes (company_id, number, title, area, requested_by, requested_by_name, category, brief, stage_dates)
  values (p_company, v_number, left(btrim(p_title), 120),
    coalesce(purchase_area(p_company), case when v_role = 'compras' then 'Compras' else 'Sin área' end),
    auth.uid(), purchase_actor(), p_category, p_brief, jsonb_build_object('solicitud', now()))
  returning id into v_id;
  perform purchase_log(v_id, 'Se creó la solicitud');
  return v_number;
end;
$$;

create or replace function purchase_add_option(p_process uuid, p_provider text, p_detail text, p_amount numeric, p_monthly boolean) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes; v_max int;
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras');
  if p.stage <> 'solicitud' then raise exception 'Esta solicitud ya avanzó de etapa'; end if;
  v_max := coalesce((select options_count from purchase_policies where company_id = p.company_id), 3);
  if (select count(*) from purchase_options where process_id = p.id) >= v_max then
    raise exception 'La política permite hasta % opciones por solicitud', v_max;
  end if;
  insert into purchase_options (company_id, process_id, provider_name, detail, amount, monthly)
  values (p.company_id, p.id, btrim(p_provider), nullif(btrim(p_detail), ''), p_amount, coalesce(p_monthly, false));
end;
$$;

create or replace function purchase_remove_option(p_option uuid) returns void
language plpgsql security definer set search_path = public as $$
declare o purchase_options;
begin
  select * into o from purchase_options where id = p_option;
  perform purchase_require(o.company_id, 'compras');
  if (select stage from purchase_processes where id = o.process_id) <> 'solicitud' then
    raise exception 'Esta solicitud ya avanzó de etapa';
  end if;
  delete from purchase_options where id = p_option;
end;
$$;

create or replace function purchase_log_contact(p_option uuid) returns void
language plpgsql security definer set search_path = public as $$
declare o purchase_options;
begin
  select * into o from purchase_options where id = p_option;
  perform purchase_require(o.company_id, 'compras');
  perform purchase_log(o.process_id, 'Se pidió información o demo a ' || o.provider_name);
end;
$$;

create or replace function purchase_choose(p_option uuid) returns text
language plpgsql security definer set search_path = public as $$
declare o purchase_options; p purchase_processes; v_provider uuid; v_role text; v_chooser text; v_count int;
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
  if v_role = 'area' then
    if p.requested_by <> auth.uid() and p.area is distinct from purchase_area(p.company_id) then
      raise exception 'Tu perfil no permite esta acción';
    end if;
    if (select count(*) from purchase_options where process_id = p.id) < v_count then
      raise exception 'Compras aún está completando las opciones';
    end if;
  end if;
  if p.stage <> 'solicitud' then raise exception 'Esta solicitud ya avanzó de etapa'; end if;

  insert into purchase_providers (company_id, name, category) values (p.company_id, o.provider_name, p.category)
  on conflict (company_id, lower(name)) do nothing;
  select id into v_provider from purchase_providers where company_id = p.company_id and lower(name) = lower(o.provider_name);
  perform purchase_ask_formal(v_provider);
  update purchase_processes set provider_id = v_provider, provider_name = o.provider_name, amount = o.amount, monthly = o.monthly where id = p.id;
  perform purchase_move(p.id, 'documentos', 'Se eligió a ' || o.provider_name);
  perform purchase_sync_documents(v_provider);
  return (select stage from purchase_processes where id = p.id);
end;
$$;

create or replace function purchase_add_provider(p_company uuid, p_name text, p_category text, p_contact text, p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras');
  if exists (select 1 from purchase_providers where company_id = p_company and lower(name) = lower(btrim(p_name))) then
    raise exception 'Ya tienes un proveedor con ese nombre';
  end if;
  insert into purchase_providers (company_id, name, category, contact_name, contact_email)
  values (p_company, btrim(p_name), btrim(p_category), btrim(p_contact), btrim(p_email));
end;
$$;

create or replace function purchase_update_provider(p_provider uuid, p_category text, p_contact text, p_email text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require((select company_id from purchase_providers where id = p_provider), 'compras');
  update purchase_providers set category = btrim(p_category), contact_name = btrim(p_contact), contact_email = btrim(p_email) where id = p_provider;
end;
$$;

create or replace function purchase_request_formal(p_provider uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require((select company_id from purchase_providers where id = p_provider), 'compras');
  perform purchase_ask_formal(p_provider);
end;
$$;

create or replace function purchase_request_document(p_document uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require((select company_id from purchase_documents where id = p_document), 'compras');
  update purchase_documents set status = 'solicitado' where id = p_document;
end;
$$;

create or replace function purchase_receive_document(p_document uuid, p_expires date) returns int
language plpgsql security definer set search_path = public as $$
declare d purchase_documents;
begin
  select * into d from purchase_documents where id = p_document;
  perform purchase_require(d.company_id, 'compras');
  if p_expires is null or p_expires < current_date then raise exception 'La fecha de vencimiento debe ser futura'; end if;
  update purchase_documents set status = 'recibido', expires_on = p_expires where id = p_document;
  return purchase_sync_documents(d.provider_id);
end;
$$;

create or replace function purchase_decide(p_process uuid, p_approve boolean, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes; v_note text := nullif(btrim(p_note), '');
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras', 'aprobador');
  if p.stage <> 'aprobacion' then raise exception 'Esta compra ya no espera aprobación'; end if;
  if p_approve is true then
    perform purchase_move(p.id, 'contrato', 'Se aprobó la compra' || coalesce(': ' || v_note, ''));
  else
    if v_note is null then raise exception 'Explica qué debe cambiar para devolver la compra'; end if;
    update purchase_processes
    set stage = 'solicitud', stage_dates = jsonb_build_object('solicitud', p.stage_dates -> 'solicitud'),
        provider_id = null, provider_name = null, amount = 0, monthly = false
    where id = p.id;
    perform purchase_log(p.id, 'Se devolvió a solicitud: ' || v_note);
  end if;
end;
$$;

create or replace function purchase_add_clause(p_process uuid, p_title text, p_original text, p_proposed text, p_by text) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes;
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras');
  if p.stage <> 'contrato' then raise exception 'El contrato no admite cambios en esta etapa'; end if;
  insert into purchase_clauses (company_id, process_id, title, original, proposed, proposed_by)
  values (p.company_id, p.id, btrim(p_title), btrim(coalesce(p_original, '')), btrim(p_proposed), p_by);
  perform purchase_log(p.id, btrim(p_title) || ': cambio propuesto por ' || case p_by when 'proveedor' then p.provider_name else 'la empresa' end);
end;
$$;

create or replace function purchase_resolve_clause(p_clause uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = public as $$
declare c purchase_clauses; v_stage text;
begin
  select * into c from purchase_clauses where id = p_clause for update;
  perform purchase_require(c.company_id, 'compras');
  select stage into v_stage from purchase_processes where id = c.process_id for update;
  if c.status <> 'abierta' or v_stage <> 'contrato' then raise exception 'Este cambio ya está resuelto'; end if;
  update purchase_clauses set status = case when p_accept is true then 'aceptada' else 'rechazada' end where id = c.id;
  perform purchase_log(c.process_id, c.title || ': cambio ' || case when p_accept is true then 'aceptado' else 'rechazado' end);
end;
$$;

create or replace function purchase_close(p_process uuid, p_first_payment date) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes;
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras');
  if p.stage <> 'contrato' then raise exception 'Este contrato no está en negociación'; end if;
  if exists (select 1 from purchase_clauses where process_id = p.id and status = 'abierta') then
    raise exception 'Quedan cambios por acordar';
  end if;
  if p.monthly then
    if p_first_payment is null then raise exception 'Indica la fecha del próximo pago'; end if;
    insert into purchase_payments (company_id, process_id, name, provider_name, amount, due_on)
    values (p.company_id, p.id, p.title, p.provider_name, p.amount, p_first_payment);
  end if;
  perform purchase_move(p.id, 'cerrado', 'Las dos partes acordaron la versión final');
end;
$$;

create or replace function purchase_add_payment(p_company uuid, p_name text, p_provider text, p_amount numeric, p_due date) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras');
  insert into purchase_payments (company_id, name, provider_name, amount, due_on)
  values (p_company, btrim(p_name), btrim(p_provider), p_amount, p_due);
end;
$$;

create or replace function purchase_set_payment(p_payment uuid, p_status text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require((select company_id from purchase_payments where id = p_payment), 'compras');
  update purchase_payments set status = p_status where id = p_payment;
end;
$$;

create or replace function purchase_set_policy(p_company uuid, p_options int, p_chooser text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras');
  insert into purchase_policies values (p_company, p_options, p_chooser)
  on conflict (company_id) do update set options_count = excluded.options_count, chooser = excluded.chooser;
end;
$$;

create or replace function purchase_team(p_company uuid)
returns table (user_id uuid, name text, email text, role text, area text, is_owner boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras');
  return query
  select u.id, btrim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, ''))::text, u.email::text,
    case when u.id = p_company then 'compras' else coalesce(m.role, 'area') end, m.area, u.id = p_company
  from company_user u
  left join purchase_members m on m.user_id = u.id and m.company_id = p_company
  where u.company_id = p_company or u.id = p_company
  order by (u.id = p_company) desc, 2;
end;
$$;

create or replace function purchase_set_member(p_company uuid, p_user uuid, p_role text, p_area text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras');
  if p_user = p_company then
    p_role := 'compras'; -- el dueño siempre es Compras; solo puede cambiar su área
  elsif not exists (select 1 from company_user where id = p_user and company_id = p_company) then
    raise exception 'Esa persona no pertenece a tu empresa';
  end if;
  insert into purchase_members (user_id, company_id, role, area)
  values (p_user, p_company, p_role, nullif(btrim(p_area), ''))
  on conflict (user_id) do update set company_id = excluded.company_id, role = excluded.role, area = excluded.area;
end;
$$;

-- ── 6. Quién puede llamar cada función ──────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname like 'purchase\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    -- Las internas no validan perfil: nadie las llama directamente
    if f.proname not in ('purchase_log', 'purchase_move', 'purchase_ask_formal', 'purchase_sync_documents', 'purchase_actor', 'purchase_require') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end;
$$;

commit;

notify pgrst, 'reload schema';

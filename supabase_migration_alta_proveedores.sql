-- Migración: alta de proveedores con sus documentos (/proveedor#<invitación>).
-- Ejecutar completa en el SQL Editor de Supabase (proyecto awuhvewotmwelurmjvmu),
-- DESPUÉS de supabase_migration_purchasing_portal.sql.
-- Se puede ejecutar más de una vez. No borra datos.
-- Si vuelves a ejecutar aquella, ejecuta esta otra vez al final: aquí se amplían dos
-- de sus funciones y se ajusta quién puede llamar las nuevas.
--
-- Compras invita → el proveedor abre su enlace y sube la Constancia de Situación Fiscal
-- y el Acta Constitutiva → la función alta-proveedor las lee y llena el perfil → el
-- proveedor lo aprueba → Compras lo revisa y queda dado de alta.
--
-- El enlace es la llave: quien lo tiene puede ver y enviar ese perfil mientras está
-- abierto. Vence a los 30 días y deja de mostrar datos en cuanto se envía.

begin;

-- ── 1. Tablas ───────────────────────────────────────────────────────────────
alter table purchase_providers
  add column if not exists rfc text,
  add column if not exists person_type text check (person_type in ('moral', 'fisica')),
  add column if not exists profile jsonb not null default '{}',
  add column if not exists verified_at timestamptz;
create unique index if not exists purchase_providers_rfc_idx on purchase_providers (company_id, rfc) where rfc is not null;

-- El acta constitutiva no vence
alter table purchase_documents add column if not exists permanent boolean not null default false;

create table if not exists purchase_provider_invites (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  provider_id uuid references purchase_providers(id) on delete cascade, -- si ya existía en la lista
  token text not null unique default replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
  email text not null,
  contact_name text not null check (btrim(contact_name) <> ''),
  status text not null default 'enviada' check (status in ('enviada', 'en_revision', 'devuelta', 'aprobada', 'cancelada')),
  profile jsonb not null default '{}',
  note text,
  reads int not null default 0,
  expires_at timestamptz not null default now() + interval '30 days',
  submitted_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists purchase_provider_invites_open_idx
  on purchase_provider_invites (company_id, email) where status in ('enviada', 'en_revision', 'devuelta');

create table if not exists purchase_provider_files (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  invite_id uuid not null references purchase_provider_invites(id) on delete cascade,
  provider_id uuid references purchase_providers(id) on delete cascade,
  kind text not null check (kind in ('constancia', 'acta')),
  path text not null unique,
  file_name text not null,
  data jsonb not null default '{}', -- lo que se leyó del documento, sin correcciones
  created_at timestamptz not null default now(),
  unique (invite_id, kind)
);

do $$
declare t text;
begin
  foreach t in array array['purchase_provider_invites', 'purchase_provider_files'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('drop policy if exists purchase_read on %I', t);
  end loop;
end;
$$;
-- La invitación lleva la llave del enlace: solo Compras
create policy purchase_read on purchase_provider_invites for select to authenticated
  using (purchase_role(company_id) = 'compras');
create policy purchase_read on purchase_provider_files for select to authenticated
  using (purchase_role(company_id) in ('compras', 'aprobador'));

-- ── 2. Archivos: privados. Solo escribe la función alta-proveedor ───────────
insert into storage.buckets (id, name, public) values ('provider-docs', 'provider-docs', false)
on conflict (id) do update set public = false;
-- Se ve un archivo si se puede ver su registro (RLS de la tabla de arriba)
drop policy if exists "provider_docs_select" on storage.objects;
create policy "provider_docs_select" on storage.objects for select to authenticated
  using (bucket_id = 'provider-docs' and exists (select 1 from public.purchase_provider_files f where f.path = objects.name));

-- ── 3. Funciones que ya existían ────────────────────────────────────────────
-- Una persona física no tiene acta constitutiva
create or replace function purchase_ask_formal(p_provider uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update purchase_providers set formal_requested_at = coalesce(formal_requested_at, now()) where id = p_provider;
  insert into purchase_documents (company_id, provider_id, name, position)
  select v.company_id, v.id, d.name, d.ord
  from purchase_providers v,
       unnest(array['Registro fiscal', 'Registro de la empresa', 'Certificado bancario', 'Póliza de seguro']) with ordinality as d(name, ord)
  where v.id = p_provider and not (d.name = 'Registro de la empresa' and v.person_type is not distinct from 'fisica')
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
                and (status <> 'recibido' or (not permanent and (expires_on is null or expires_on < current_date)))) then
    return 0;
  end if;
  for r in select id, provider_name from purchase_processes where provider_id = p_provider and stage = 'documentos' for update loop
    perform purchase_move(r.id, 'aprobacion', r.provider_name || ' tiene sus documentos completos');
    n := n + 1;
  end loop;
  return n;
end;
$$;

-- ── 4. Compras ──────────────────────────────────────────────────────────────
-- Crea la invitación y devuelve la llave del enlace
create or replace function purchase_invite_provider(p_company uuid, p_contact text, p_email text, p_provider uuid default null) returns text
language plpgsql security definer set search_path = public as $$
declare v_email text := lower(btrim(p_email)); v_token text;
begin
  perform purchase_require(p_company, 'compras');
  if coalesce(v_email, '') !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 200 then raise exception 'Escribe un correo válido'; end if;
  if p_provider is not null and not exists (select 1 from purchase_providers where id = p_provider and company_id = p_company) then
    raise exception 'Ese proveedor no está en tu lista';
  end if;
  update purchase_provider_invites set status = 'cancelada'
  where company_id = p_company and email = v_email and status in ('enviada', 'devuelta') and expires_at < now();
  if exists (select 1 from purchase_provider_invites where company_id = p_company and status in ('enviada', 'en_revision', 'devuelta')
             and (email = v_email or provider_id = p_provider)) then
    raise exception 'Ya hay una invitación abierta para ese proveedor';
  end if;
  insert into purchase_provider_invites (company_id, provider_id, email, contact_name)
  values (p_company, p_provider, v_email, left(btrim(p_contact), 80))
  returning token into v_token;
  return v_token;
end;
$$;

create or replace function purchase_cancel_invite(p_invite uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require((select company_id from purchase_provider_invites where id = p_invite), 'compras');
  update purchase_provider_invites set status = 'cancelada' where id = p_invite and status in ('enviada', 'en_revision', 'devuelta');
  if not found then raise exception 'Esta invitación ya está cerrada'; end if;
end;
$$;

-- Aprobar crea el proveedor, o completa el que ya estaba en la lista. Devolver reabre el enlace
create or replace function purchase_review_invite(p_invite uuid, p_approve boolean, p_note text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare i purchase_provider_invites; v_id uuid; v_rfc text; v_note text := nullif(btrim(p_note), ''); v_other text;
begin
  select * into i from purchase_provider_invites where id = p_invite for update;
  perform purchase_require(i.company_id, 'compras');
  if i.status <> 'en_revision' then raise exception 'Este registro ya no espera revisión'; end if;

  if p_approve is not true then
    if v_note is null then raise exception 'Explica qué debe corregir el proveedor'; end if;
    update purchase_provider_invites
    set status = 'devuelta', note = left(v_note, 600), reads = 0, expires_at = now() + interval '30 days' where id = i.id;
    return null;
  end if;

  v_rfc := i.profile ->> 'rfc';
  select id, name into v_id, v_other from purchase_providers where company_id = i.company_id and rfc = v_rfc;
  if i.provider_id is not null then
    if v_id <> i.provider_id then raise exception 'Ya tienes otro proveedor con ese RFC: %', v_other; end if;
    v_id := i.provider_id;
  elsif v_id is null then
    select id, rfc into v_id, v_other from purchase_providers where company_id = i.company_id and lower(name) = lower(i.profile ->> 'legal_name');
    if v_other is not null then raise exception 'Ya tienes un proveedor con ese nombre y otro RFC: %', v_other; end if;
  end if;
  if v_id is null then
    insert into purchase_providers (company_id, name) values (i.company_id, i.profile ->> 'legal_name') returning id into v_id;
  end if;

  update purchase_providers
  set rfc = v_rfc, person_type = i.profile ->> 'person_type', profile = i.profile, category = i.profile ->> 'sells',
      contact_name = i.profile ->> 'contact_name', contact_email = i.profile ->> 'contact_email', verified_at = now()
  where id = v_id;
  update purchase_provider_invites set status = 'aprobada', provider_id = v_id, note = null where id = i.id;
  update purchase_provider_files set provider_id = v_id where invite_id = i.id;

  -- Los mismos documentos que pide una compra. La constancia sirve 3 meses desde que se emite
  insert into purchase_documents (company_id, provider_id, name, position, status, expires_on)
  values (i.company_id, v_id, 'Registro fiscal', 1, 'recibido', ((i.profile ->> 'issued_on')::date + interval '3 months')::date)
  on conflict (provider_id, name) do update set status = 'recibido', expires_on = excluded.expires_on;
  if i.profile ->> 'person_type' = 'moral' then
    insert into purchase_documents (company_id, provider_id, name, position, status, permanent)
    values (i.company_id, v_id, 'Registro de la empresa', 2, 'recibido', true)
    on conflict (provider_id, name) do update set status = 'recibido', permanent = true, expires_on = null;
  else
    delete from purchase_documents where provider_id = v_id and name = 'Registro de la empresa';
  end if;
  perform purchase_sync_documents(v_id);
  return v_id;
end;
$$;

-- ── 5. El proveedor, con la llave de su enlace y sin cuenta ─────────────────
-- null si el enlace no existe. El perfil y los archivos solo se muestran mientras está abierto;
-- después, el enlace enseña el avance: fechas del registro y etapa de sus compras, sin montos
create or replace function purchase_invite_info(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare i purchase_provider_invites; v_company text; v_open boolean;
begin
  select * into i from purchase_provider_invites where token = p_token;
  if i.id is null then return null; end if;
  select company_name into v_company from company_profile where id = i.company_id;
  v_open := i.status in ('enviada', 'devuelta');
  if v_open and i.expires_at <= now() then return jsonb_build_object('company', v_company, 'status', 'vencida'); end if;
  if not v_open then
    return jsonb_build_object('company', v_company, 'status', i.status, 'submitted_at', i.submitted_at,
      'approved_at', case when i.status = 'aprobada' then (select verified_at from purchase_providers where id = i.provider_id) end,
      'purchases', case when i.status = 'aprobada' then
        (select coalesce(jsonb_agg(jsonb_build_object('title', p.title, 'stage', p.stage, 'dates', p.stage_dates) order by p.number desc), '[]')
         from purchase_processes p
         where p.company_id = i.company_id and p.provider_id = i.provider_id and p.stage in ('documentos', 'aprobacion', 'contrato', 'cerrado'))
        else '[]' end);
  end if;
  return jsonb_build_object('company', v_company, 'status', i.status, 'note', i.note, 'profile', i.profile,
    'contact_name', i.contact_name, 'contact_email', i.email,
    'files', coalesce((select jsonb_object_agg(kind, jsonb_build_object('name', file_name, 'data', data))
                       from purchase_provider_files where invite_id = i.id), '{}'));
end;
$$;

-- El proveedor aprueba su perfil y lo envía
create or replace function purchase_invite_submit(p_token text, p_profile jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare i purchase_provider_invites; v jsonb; k text; v_label text;
begin
  select * into i from purchase_provider_invites
  where token = p_token and status in ('enviada', 'devuelta') and expires_at > now() for update;
  if i.id is null then raise exception 'Este enlace ya no está abierto'; end if;
  if jsonb_typeof(p_profile) is distinct from 'object' then raise exception 'El perfil no es válido'; end if;

  -- Solo los datos conocidos, como texto y con un largo razonable
  select jsonb_object_agg(f, left(btrim(coalesce(p_profile ->> f, '')), 600)) into v
  from unnest(array['rfc', 'legal_name', 'tax_regime', 'address', 'zip', 'tax_status', 'activity', 'issued_on', 'incorporated_on',
    'deed_number', 'notary', 'purpose', 'legal_rep', 'sells', 'contact_name', 'contact_email', 'contact_phone']) f;
  v := v || jsonb_build_object('rfc', upper(regexp_replace(v ->> 'rfc', '[\s-]', '', 'g')), 'contact_email', lower(v ->> 'contact_email'));

  for k, v_label in select * from (values ('legal_name', 'la razón social'), ('address', 'el domicilio fiscal'), ('zip', 'el código postal'),
      ('issued_on', 'la fecha de la constancia'), ('sells', 'qué vendes'), ('contact_name', 'el contacto')) x loop
    if v ->> k = '' then raise exception 'Falta %', v_label; end if;
  end loop;
  if v ->> 'rfc' !~ '^[A-ZÑ&]{3,4}[0-9]{6}[A-Z0-9]{3}$' then raise exception 'Revisa el RFC'; end if;
  if v ->> 'contact_email' !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Revisa el correo de contacto'; end if;
  begin
    if (v ->> 'issued_on') !~ '^\d{4}-\d{2}-\d{2}$' or (v ->> 'issued_on')::date > current_date + 1 then raise exception 'fecha'; end if;
  exception when others then raise exception 'Revisa la fecha de la constancia'; end;

  -- 12 caracteres: empresa; 13: persona física
  v := v || jsonb_build_object('person_type', case length(v ->> 'rfc') when 12 then 'moral' else 'fisica' end);
  if not exists (select 1 from purchase_provider_files where invite_id = i.id and kind = 'constancia') then
    raise exception 'Falta subir la Constancia de Situación Fiscal';
  end if;
  if v ->> 'person_type' = 'moral' and not exists (select 1 from purchase_provider_files where invite_id = i.id and kind = 'acta') then
    raise exception 'Falta subir el Acta Constitutiva';
  end if;
  update purchase_provider_invites set status = 'en_revision', profile = v, submitted_at = now() where id = i.id;
end;
$$;

-- ── 6. Solo para la función alta-proveedor (service_role) ───────────────────
-- Valida el enlace y cuenta la lectura antes de gastar en la IA
create or replace function purchase_invite_begin_read(p_token text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare i purchase_provider_invites;
begin
  select * into i from purchase_provider_invites
  where token = p_token and status in ('enviada', 'devuelta') and expires_at > now() for update;
  if i.id is null then raise exception 'Este enlace ya no está abierto'; end if;
  if i.reads >= 12 then raise exception 'Ya subiste muchos archivos con este enlace. Pídele uno nuevo a tu cliente'; end if;
  update purchase_provider_invites set reads = reads + 1 where id = i.id;
  return jsonb_build_object('invite', i.id, 'company', i.company_id);
end;
$$;

-- Guarda el archivo leído y devuelve la ruta del que reemplaza, para borrarlo
create or replace function purchase_invite_save_file(p_token text, p_kind text, p_path text, p_name text, p_data jsonb) returns text
language plpgsql security definer set search_path = public as $$
declare i purchase_provider_invites; v_old text;
begin
  select * into i from purchase_provider_invites
  where token = p_token and status in ('enviada', 'devuelta') and expires_at > now() for update;
  if i.id is null then raise exception 'Este enlace ya no está abierto'; end if;
  select path into v_old from purchase_provider_files where invite_id = i.id and kind = p_kind;
  insert into purchase_provider_files (company_id, invite_id, kind, path, file_name, data)
  values (i.company_id, i.id, p_kind, p_path, left(p_name, 200), p_data)
  on conflict (invite_id, kind) do update set path = excluded.path, file_name = excluded.file_name, data = excluded.data, created_at = now();
  return v_old;
end;
$$;

-- ── 7. Quién puede llamar cada función ──────────────────────────────────────
revoke all on function purchase_ask_formal(uuid), purchase_sync_documents(uuid),
  purchase_invite_provider(uuid, text, text, uuid), purchase_cancel_invite(uuid), purchase_review_invite(uuid, boolean, text),
  purchase_invite_info(text), purchase_invite_submit(text, jsonb), purchase_invite_begin_read(text),
  purchase_invite_save_file(text, text, text, text, jsonb) from public, anon, authenticated;
grant execute on function purchase_invite_provider(uuid, text, text, uuid), purchase_cancel_invite(uuid),
  purchase_review_invite(uuid, boolean, text) to authenticated;
grant execute on function purchase_invite_info(text), purchase_invite_submit(text, jsonb) to anon, authenticated;
grant execute on function purchase_invite_begin_read(text), purchase_invite_save_file(text, text, text, text, jsonb) to service_role;

commit;

notify pgrst, 'reload schema';

-- Migración: política de compras por tipo de compra (/app/politica).
-- Ejecutar completa en el SQL Editor de Supabase (proyecto awuhvewotmwelurmjvmu),
-- DESPUÉS de supabase_migration_purchasing_portal.sql.
-- Solo crea objetos nuevos. Se puede ejecutar más de una vez. No borra datos.
--
-- Cada empresa tiene versiones: borrador → revision → activa → reemplazada.
--   · Una sola versión abierta (borrador o revision) y una sola activa a la vez.
--   · Una versión activa no se edita: guardar crea el borrador siguiente.
--   · Quien editó una versión no la aprueba, salvo que nadie más pueda hacerlo.
--
-- Todavía no cambia la ruta de las solicitudes (purchase_choose, purchase_decide).

begin;

-- ── 1. Tabla ────────────────────────────────────────────────────────────────
create table if not exists purchase_policy_versions (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  number int not null,
  status text not null default 'borrador' check (status in ('borrador', 'revision', 'activa', 'reemplazada')),
  config jsonb not null,
  reason text not null default '',
  edited_by uuid[] not null default '{}',
  edited_by_name text,
  updated_at timestamptz not null default now(),
  decided_by uuid,
  decided_by_name text,
  decision_note text not null default '',
  activated_at timestamptz,
  unique (company_id, number)
);
create unique index if not exists purchase_policy_versions_active_idx on purchase_policy_versions (company_id) where status = 'activa';
create unique index if not exists purchase_policy_versions_open_idx on purchase_policy_versions (company_id) where status in ('borrador', 'revision');

alter table purchase_policy_versions enable row level security;
revoke all on purchase_policy_versions from anon, authenticated;
grant select on purchase_policy_versions to authenticated;
drop policy if exists purchase_read on purchase_policy_versions;
create policy purchase_read on purchase_policy_versions for select to authenticated
  using (purchase_role(company_id) in ('compras', 'aprobador'));

-- ── 2. Reglas: las mismas de assets/js/portal-politica.js ───────────────────
create or replace function purchase_policy_tiers_ok(p_tiers jsonb) returns boolean
language plpgsql immutable set search_path = public as $$
declare t jsonb; i int; v_from numeric := 0; v_max numeric; v_quotes numeric;
begin
  if jsonb_typeof(p_tiers) is distinct from 'array' or jsonb_array_length(p_tiers) <> 4 then return false; end if;
  for i in 0..3 loop
    t := p_tiers -> i;
    if jsonb_typeof(t -> 'quotes') is distinct from 'number'
       or coalesce(t ->> 'route', '') not in ('jefe', 'centro', 'centro_finanzas', 'centro_finanzas_direccion') then return false; end if;
    v_quotes := (t ->> 'quotes')::numeric;
    if v_quotes not in (1, 2, 3, 4, 5) then return false; end if;
    if i < 3 then
      if jsonb_typeof(t -> 'max') is distinct from 'number' then return false; end if;
      v_max := (t ->> 'max')::numeric;
      if v_max <= v_from then return false; end if;
      v_from := v_max;
    elsif t ->> 'max' is not null then return false;
    end if;
  end loop;
  return true;
end;
$$;

-- Datos obligatorios que faltan. Vacío = la política está al 100 %
create or replace function purchase_policy_missing(p_config jsonb) returns text[]
language plpgsql immutable set search_path = public as $$
declare v_out text[] := '{}'; v_type text; v_key text; v_fields text[]; d jsonb; u jsonb := p_config -> 'urgent';
begin
  if jsonb_typeof(p_config -> 'types') is distinct from 'array' or jsonb_array_length(p_config -> 'types') = 0 then
    return array['Tipos de compra'];
  end if;
  if not purchase_policy_tiers_ok(p_config -> 'tiers') then v_out := v_out || 'Montos y aprobaciones'::text; end if;

  for v_type in select jsonb_array_elements_text(p_config -> 'types') loop
    v_fields := case v_type
      when 'servicios' then array['validador', 'sitio']
      when 'uniformes' then array['responsable', 'frecuencia']
      when 'hardware' then array['validador']
      when 'computo' then array['validador', 'perfiles']
      when 'merchandise' then array['marca']
      when 'software' then array['seguridad', 'aviso']
      else array['responsable'] end;
    d := p_config -> 'details' -> v_type;
    foreach v_key in array v_fields loop
      if btrim(coalesce(d ->> v_key, '')) = '' then v_out := v_out || (v_type || ': ' || v_key); end if;
    end loop;
    if d ? 'tiers' and not purchase_policy_tiers_ok(d -> 'tiers') then v_out := v_out || (v_type || ': montos propios'); end if;
  end loop;

  if jsonb_typeof(u -> 'on') is distinct from 'boolean' then
    v_out := v_out || 'Compras urgentes'::text;
  elsif (u ->> 'on')::boolean then
    if jsonb_typeof(u -> 'max') is distinct from 'number' or (u ->> 'max')::numeric <= 0 then v_out := v_out || 'Compras urgentes: monto máximo'::text; end if;
    if btrim(coalesce(u ->> 'approver', '')) = '' then v_out := v_out || 'Compras urgentes: quién autoriza'::text; end if;
  end if;
  return v_out;
end;
$$;

-- ── 3. Acciones ─────────────────────────────────────────────────────────────
create or replace function purchase_policy_save(p_company uuid, p_config jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v purchase_policy_versions; v_number int;
begin
  perform purchase_require(p_company, 'compras');
  if jsonb_typeof(p_config) is distinct from 'object' or length(p_config::text) > 60000 then
    raise exception 'La política no es válida';
  end if;
  perform pg_advisory_xact_lock(hashtext('politica' || p_company::text));
  select * into v from purchase_policy_versions where company_id = p_company and status in ('borrador', 'revision');
  if v.status = 'revision' then raise exception 'La política espera aprobación. Para editarla, primero hay que devolverla'; end if;
  if v.id is not null then
    update purchase_policy_versions
    set config = p_config, updated_at = now(), edited_by_name = purchase_actor(),
        edited_by = case when auth.uid() = any (edited_by) then edited_by else edited_by || auth.uid() end
    where id = v.id;
    return v.number;
  end if;
  select coalesce(max(number), 0) + 1 into v_number from purchase_policy_versions where company_id = p_company;
  insert into purchase_policy_versions (company_id, number, config, edited_by, edited_by_name)
  values (p_company, v_number, p_config, array[auth.uid()], purchase_actor());
  return v_number;
end;
$$;

create or replace function purchase_policy_submit(p_company uuid, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare v purchase_policy_versions; v_missing text[]; v_reason text := left(btrim(coalesce(p_reason, '')), 300);
begin
  perform purchase_require(p_company, 'compras');
  perform pg_advisory_xact_lock(hashtext('politica' || p_company::text));
  select * into v from purchase_policy_versions where company_id = p_company and status = 'borrador';
  if v.id is null then raise exception 'No hay un borrador por enviar'; end if;
  v_missing := purchase_policy_missing(v.config);
  if cardinality(v_missing) > 0 then raise exception 'Faltan datos: %', array_to_string(v_missing, ', '); end if;
  if v.number > 1 and v_reason = '' then raise exception 'Explica qué cambia frente a la versión anterior'; end if;
  update purchase_policy_versions set status = 'revision', reason = v_reason, decision_note = '', updated_at = now() where id = v.id;
end;
$$;

create or replace function purchase_policy_decide(p_company uuid, p_approve boolean, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare v purchase_policy_versions; v_note text := left(btrim(coalesce(p_note, '')), 400);
begin
  perform purchase_require(p_company, 'compras', 'aprobador');
  perform pg_advisory_xact_lock(hashtext('politica' || p_company::text));
  select * into v from purchase_policy_versions where company_id = p_company and status = 'revision';
  if v.id is null then raise exception 'No hay una versión por aprobar'; end if;

  if p_approve is not true then
    if v_note = '' then raise exception 'Explica qué debe cambiar para devolver la política'; end if;
    update purchase_policy_versions set status = 'borrador', decision_note = v_note, decided_by = auth.uid(), decided_by_name = purchase_actor() where id = v.id;
    return;
  end if;

  if auth.uid() = any (v.edited_by) then
    -- El dueño (id = empresa) siempre puede aprobar; los demás, según su perfil
    if not (p_company = any (v.edited_by)) or exists (
      select 1 from company_user u join purchase_members m on m.user_id = u.id and m.company_id = p_company
      where u.company_id = p_company and u.id <> p_company and m.role in ('compras', 'aprobador') and not (u.id = any (v.edited_by))) then
      raise exception 'Editaste esta versión. Debe aprobarla otra persona de Compras o un aprobador';
    end if;
    if v_note = '' then raise exception 'Eres la única persona que puede aprobarla. Explica el motivo en el comentario'; end if;
  end if;

  update purchase_policy_versions set status = 'reemplazada' where company_id = p_company and status = 'activa';
  update purchase_policy_versions
  set status = 'activa', activated_at = now(), decision_note = v_note, decided_by = auth.uid(), decided_by_name = purchase_actor()
  where id = v.id;
end;
$$;

-- ── 4. Quién puede llamar cada función ──────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig, p.proname from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.proname like 'purchase\_policy\_%' loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    if f.proname in ('purchase_policy_save', 'purchase_policy_submit', 'purchase_policy_decide') then
      execute format('grant execute on function %s to authenticated', f.sig);
    end if;
  end loop;
end;
$$;

commit;

notify pgrst, 'reload schema';

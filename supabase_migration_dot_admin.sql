-- Migración: habilitar Dot por empresa desde el panel de staff (admin.empresas.html).
-- Ejecutar completa en el SQL Editor de Supabase (proyecto awuhvewotmwelurmjvmu),
-- DESPUÉS de supabase_migration_dot_enlace.sql. Se puede ejecutar más de una vez. No borra datos.
-- Si vuelves a ejecutar supabase_migration_dot_compras.sql o supabase_migration_dot_enlace.sql,
-- ejecuta esta otra vez al final: aquí se reemplazan funciones de las dos.
--
-- Una empresa puede usar Dot, en el portal o por su enlace, solo si Dotacian la habilitó.
-- Las que ya tenían enlace quedan habilitadas. Después, Compras de cada empresa activa su
-- enlace y decide qué correos entran.

begin;

alter table purchase_dot_links add column if not exists allowed boolean not null default true;

-- Sin permiso de Dotacian, Compras no ve el enlace en su portal
drop policy if exists purchase_read on purchase_dot_links;
create policy purchase_read on purchase_dot_links for select to authenticated
  using (allowed and purchase_role(company_id) = 'compras');

-- ── 1. Panel de staff ───────────────────────────────────────────────────────
create or replace function admin_dot_companies() returns table (company_id uuid, slug text, allowed boolean, enabled boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not exists (select 1 from admin_profile where admin_profile.id = auth.uid()) then raise exception 'No autorizado'; end if;
  return query select l.company_id, l.slug, l.allowed, l.enabled from purchase_dot_links l;
end;
$$;

-- El slug se define la primera vez y no cambia: el enlace puede estar ya compartido.
-- Al deshabilitar se conservan los correos autorizados, para poder volver a habilitar.
create or replace function admin_set_dot(p_company uuid, p_allowed boolean, p_slug text default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_slug text := lower(btrim(coalesce(p_slug, '')));
begin
  if not exists (select 1 from admin_profile where admin_profile.id = auth.uid()) then raise exception 'No autorizado'; end if;
  update purchase_dot_links set allowed = p_allowed is true where company_id = p_company;
  if found or p_allowed is not true then return; end if;
  if v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(v_slug) > 60 then
    raise exception 'La dirección solo puede tener minúsculas sin tildes, números y guiones';
  end if;
  if exists (select 1 from purchase_dot_links where slug = v_slug) then
    raise exception 'Otra empresa ya usa esa dirección';
  end if;
  insert into purchase_dot_links (company_id, slug) values (p_company, v_slug);
end;
$$;

-- ── 2. El permiso se revisa en el portal, en la conversación y en el enlace ──
create or replace function purchase_dot_allowed(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select purchase_role(p_company) is not null
    and exists (select 1 from purchase_dot_links where company_id = p_company and allowed);
$$;

-- Igual que en supabase_migration_dot_compras.sql, más el permiso al recibir un mensaje.
-- Se revisa antes de llamar a la IA, así que una empresa sin permiso no genera gasto.
create or replace function purchase_dot_say(p_company uuid, p_chat uuid, p_role text, p_text text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras', 'aprobador', 'area');
  if btrim(coalesce(p_text, '')) = '' or length(p_text) > (case p_role when 'user' then 2000 else 8000 end)
     or length(coalesce(p_data, '{}')::text) > 20000 then
    raise exception 'El mensaje está vacío o es demasiado largo';
  end if;
  if p_role = 'user' then
    if not purchase_dot_allowed(p_company) then raise exception 'Dot no está habilitado para tu empresa'; end if;
    perform pg_advisory_xact_lock(hashtext('dot' || auth.uid()::text));
    if (select count(*) from purchase_dot_messages
        where user_id = auth.uid() and role = 'user' and created_at > now() - interval '24 hours') >= 150 then
      raise exception 'Llegaste al límite de mensajes por hoy';
    end if;
  end if;
  insert into purchase_dot_messages (company_id, user_id, chat_id, role, text, data)
  values (p_company, auth.uid(), p_chat, p_role, btrim(p_text), coalesce(p_data, '{}'));
end;
$$;

-- Iguales que en supabase_migration_dot_enlace.sql, más el permiso
create or replace function purchase_link_access(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from purchase_dot_links l join auth.users u on u.id = auth.uid()
    where l.company_id = p_company and l.enabled and l.allowed
      and (lower(u.email) = any (l.emails) or substring(lower(u.email) from '[^@]+$') = any (l.domains))
  ) and exists (
    select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]')) a
    where a ->> 'method' in ('otp', 'magiclink')
      and (a ->> 'timestamp')::numeric > coalesce(
        (select extract(epoch from changed_at) from purchase_email_changes where user_id = auth.uid()), 0)
  );
$$;

create or replace function purchase_link_info(p_slug text) returns text
language sql stable security definer set search_path = public as $$
  select c.company_name from purchase_dot_links l join company_profile c on c.id = l.company_id
  where l.slug = lower(p_slug) and l.enabled and l.allowed;
$$;

-- ── 3. Quién puede llamar cada función ──────────────────────────────────────
revoke all on function admin_dot_companies(), admin_set_dot(uuid, boolean, text), purchase_dot_allowed(uuid) from public, anon, authenticated;
grant execute on function admin_dot_companies(), admin_set_dot(uuid, boolean, text), purchase_dot_allowed(uuid) to authenticated;

commit;

notify pgrst, 'reload schema';

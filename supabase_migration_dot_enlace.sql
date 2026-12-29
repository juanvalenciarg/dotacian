-- Migración: enlace externo de Dot (/pedir/<empresa>).
-- Ejecutar completa en el SQL Editor de Supabase (proyecto awuhvewotmwelurmjvmu),
-- DESPUÉS de supabase_migration_purchasing_portal.sql y supabase_migration_dot_compras.sql.
-- Se puede ejecutar más de una vez. No borra datos.
-- Si vuelves a ejecutar una de las anteriores, ejecuta esta otra vez al final:
-- aquí se amplían cuatro funciones de la primera.
--
-- Con el enlace, una persona sin cuenta de empresa entra con un código que llega a
-- su correo de trabajo. Queda con perfil "area" y ve solo lo que ella misma pidió.
--
-- Una empresa tiene enlace solo si Dotacian lo crea aquí, en el SQL Editor:
--   insert into purchase_dot_links (company_id, slug)
--   select id, 'mi-empresa' from company_profile where company_name = 'Mi Empresa';
-- Después, Compras lo activa y decide qué correos entran desde el portal.

begin;

-- ── 1. Tablas ───────────────────────────────────────────────────────────────
create table if not exists purchase_dot_links (
  company_id uuid primary key references company_profile(id) on delete cascade,
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  enabled boolean not null default false,
  domains text[] not null default '{}', -- entra cualquier correo de estos dominios
  emails text[] not null default '{}'   -- y estos correos puntuales
);

create table if not exists purchase_guests (
  user_id uuid not null references auth.users(id) on delete cascade,
  company_id uuid not null references company_profile(id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  area text not null check (btrim(area) <> ''),
  updated_at timestamptz not null default now(),
  primary key (user_id, company_id)
);

-- Cuándo cambió el correo de una cuenta (ver purchase_link_access)
create table if not exists purchase_email_changes (
  user_id uuid primary key,
  changed_at timestamptz not null default now()
);

do $$
declare t text;
begin
  foreach t in array array['purchase_dot_links', 'purchase_guests', 'purchase_email_changes'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
  end loop;
end;
$$;
grant select on purchase_dot_links to authenticated;
drop policy if exists purchase_read on purchase_dot_links;
create policy purchase_read on purchase_dot_links for select to authenticated
  using (purchase_role(company_id) = 'compras');

-- ── 2. Correo comprobado ────────────────────────────────────────────────────
-- Este proyecto confirma los correos sin verificarlos: cualquiera puede crear una
-- cuenta con contraseña, o cambiar el correo de la suya, usando una dirección ajena.
-- Por eso el enlace exige una sesión abierta con el código del correo, y que la
-- cuenta no haya cambiado de correo después de ese código.
create or replace function purchase_note_email_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.purchase_email_changes (user_id) values (new.id)
  on conflict (user_id) do update set changed_at = now();
  return new;
end;
$$;
drop trigger if exists purchase_email_changed on auth.users;
create trigger purchase_email_changed after update on auth.users
  for each row when (old.email is distinct from new.email) execute function purchase_note_email_change();

-- ¿La sesión actual puede usar el enlace de esta empresa?
create or replace function purchase_link_access(p_company uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from purchase_dot_links l join auth.users u on u.id = auth.uid()
    where l.company_id = p_company and l.enabled
      and (lower(u.email) = any (l.emails) or substring(lower(u.email) from '[^@]+$') = any (l.domains))
  ) and exists (
    select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]')) a
    where a ->> 'method' in ('otp', 'magiclink')
      and (a ->> 'timestamp')::numeric > coalesce(
        (select extract(epoch from changed_at) from purchase_email_changes where user_id = auth.uid()), 0)
  );
$$;

-- ── 3. Funciones que ya existían, ahora con personas del enlace ─────────────
create or replace function purchase_role(p_company uuid) returns text
language sql stable security definer set search_path = public as $$
  select case
    when exists (select 1 from company_profile where id = p_company and id = auth.uid()) then 'compras'
    else coalesce(
      (select coalesce(m.role, 'area')
       from company_user u
       left join purchase_members m on m.user_id = u.id and m.company_id = u.company_id
       where u.id = auth.uid() and u.company_id = p_company),
      -- purchase_area queda en null: el área la escribe la persona y no debe abrirle solicitudes ajenas
      (select 'area' from purchase_guests g
       where g.user_id = auth.uid() and g.company_id = p_company and purchase_link_access(p_company)))
  end;
$$;

-- Nombre que queda en solicitudes e historial. Con el enlace incluye el correo comprobado
create or replace function purchase_actor() returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select coalesce(nullif(btrim(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ''), email)
     from company_user where id = auth.uid()),
    (select g.name || ' (' || u.email || ')' from purchase_guests g join auth.users u on u.id = g.user_id
     where g.user_id = auth.uid() order by g.updated_at desc limit 1),
    'Usuario');
$$;

create or replace function purchase_context(p_company uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_role text := purchase_role(p_company); g purchase_guests;
begin
  if v_role is null then return jsonb_build_object('role', null); end if;
  if not exists (select 1 from company_user where id = auth.uid()) then
    select * into g from purchase_guests where user_id = auth.uid() and company_id = p_company;
  end if;
  return jsonb_build_object('role', v_role, 'area', coalesce(purchase_area(p_company), g.area), 'name', coalesce(g.name, purchase_actor()),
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
    coalesce(purchase_area(p_company),
      (select area from purchase_guests where user_id = auth.uid() and company_id = p_company),
      case when v_role = 'compras' then 'Compras' else 'Sin área' end),
    auth.uid(), purchase_actor(), p_category, p_brief, jsonb_build_object('solicitud', now()))
  returning id into v_id;
  perform purchase_log(v_id, 'Se creó la solicitud');
  return v_number;
end;
$$;

-- ── 4. Entrada por el enlace ────────────────────────────────────────────────
-- Nombre de la empresa, sin iniciar sesión. null si el enlace no existe o está apagado
create or replace function purchase_link_info(p_slug text) returns text
language sql stable security definer set search_path = public as $$
  select c.company_name from purchase_dot_links l join company_profile c on c.id = l.company_id
  where l.slug = lower(p_slug) and l.enabled;
$$;

-- Entra con la sesión actual. Con nombre y área, además registra a la persona.
-- Si "role" llega en null, falta pedirle esos datos.
create or replace function purchase_link_enter(p_slug text, p_name text default null, p_area text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare v_company uuid;
begin
  select company_id into v_company from purchase_dot_links where slug = lower(p_slug) and enabled;
  if v_company is null then raise exception 'Este enlace no está activo'; end if;
  if not purchase_link_access(v_company) then
    raise exception 'Este correo no tiene acceso. Usa el de tu trabajo o pídele a Compras que lo autorice';
  end if;
  if btrim(p_name) <> '' and btrim(p_area) <> '' then
    insert into purchase_guests (user_id, company_id, name, area)
    values (auth.uid(), v_company, left(btrim(p_name), 80), left(btrim(p_area), 60))
    on conflict (user_id, company_id) do update set name = excluded.name, area = excluded.area, updated_at = now();
  end if;
  return purchase_context(v_company) || jsonb_build_object('company_id', v_company);
end;
$$;

-- Compras activa o apaga el enlace y decide qué correos entran
create or replace function purchase_set_link(p_company uuid, p_enabled boolean, p_domains text[], p_emails text[]) returns void
language plpgsql security definer set search_path = public as $$
declare v_domains text[]; v_emails text[]; v_bad text;
begin
  perform purchase_require(p_company, 'compras');
  select coalesce(array_agg(distinct d), '{}') into v_domains
  from (select ltrim(lower(btrim(x)), '@') as d from unnest(p_domains) x) s where d <> '';
  select coalesce(array_agg(distinct e), '{}') into v_emails
  from (select lower(btrim(x)) as e from unnest(p_emails) x) s where e <> '';
  if cardinality(v_domains) > 20 or cardinality(v_emails) > 500 then raise exception 'La lista es demasiado larga'; end if;

  select d into v_bad from unnest(v_domains) d where d !~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' limit 1;
  if v_bad is not null then raise exception '“%” no es un dominio válido', v_bad; end if;
  select e into v_bad from unnest(v_emails) e where e !~ '^[^@\s]+@[a-z0-9-]+(\.[a-z0-9-]+)+$' limit 1;
  if v_bad is not null then raise exception '“%” no es un correo válido', v_bad; end if;
  -- Un dominio público dejaría entrar a cualquiera
  select d into v_bad from unnest(v_domains) d
  where d ~ '^(gmail|googlemail|hotmail|outlook|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|gmx|zoho|mail|yandex)\.[a-z]{2,3}(\.[a-z]{2})?$' or d = 'pm.me' limit 1;
  if v_bad is not null then raise exception '“%” es un correo público. Agrega a esas personas una por una', v_bad; end if;
  if p_enabled and cardinality(v_domains) + cardinality(v_emails) = 0 then
    raise exception 'Agrega al menos un dominio o un correo para activar el enlace';
  end if;

  update purchase_dot_links set enabled = coalesce(p_enabled, false), domains = v_domains, emails = v_emails where company_id = p_company;
  if not found then raise exception 'Tu empresa todavía no tiene un enlace de Dot'; end if;
end;
$$;

-- ── 5. Quién puede llamar cada función ──────────────────────────────────────
revoke all on function purchase_note_email_change(), purchase_link_access(uuid), purchase_link_info(text),
  purchase_link_enter(text, text, text), purchase_set_link(uuid, boolean, text[], text[]) from public, anon, authenticated;
grant execute on function purchase_link_info(text) to anon, authenticated;
grant execute on function purchase_link_enter(text, text, text), purchase_set_link(uuid, boolean, text[], text[]) to authenticated;

commit;

notify pgrst, 'reload schema';

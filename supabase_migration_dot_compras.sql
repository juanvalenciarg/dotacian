-- Migración: Dot, el agente que recibe lo que piden las áreas (/app/solicitudes).
-- Ejecutar completa en el SQL Editor de Supabase (proyecto awuhvewotmwelurmjvmu),
-- DESPUÉS de supabase_migration_purchasing_portal.sql.
-- Se puede ejecutar más de una vez. No borra datos.
--
-- Agrega:
--   1. Estado "cancelado" para los procesos.
--   2. purchase_policies.rules: las políticas de compra que escribe Compras.
--   3. purchase_change_requests: cambios y cancelaciones que pide un área.
--      Nada cambia en la solicitud hasta que Compras los acepta.
--   4. purchase_dot_messages: conversaciones con Dot. Cada persona ve solo las suyas.

begin;

-- ── 1. Estado cancelado ─────────────────────────────────────────────────────
alter table purchase_processes drop constraint if exists purchase_processes_stage_check;
alter table purchase_processes add constraint purchase_processes_stage_check
  check (stage in ('solicitud', 'documentos', 'aprobacion', 'contrato', 'cerrado', 'cancelado'));

-- ── 2. Políticas escritas por Compras ───────────────────────────────────────
alter table purchase_policies add column if not exists rules text not null default '';

-- ── 3. Tablas ───────────────────────────────────────────────────────────────
create table if not exists purchase_change_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references company_profile(id) on delete cascade,
  process_id uuid not null references purchase_processes(id) on delete cascade,
  kind text not null check (kind in ('cambio', 'cancelacion')),
  changes jsonb not null default '[]', -- [[dato, valor nuevo], …]
  reason text not null default '',
  requested_by uuid not null,
  requested_by_name text not null,
  status text not null default 'pendiente' check (status in ('pendiente', 'aceptada', 'rechazada')),
  response text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists purchase_change_requests_company_idx on purchase_change_requests (company_id);
-- Una petición pendiente a la vez por solicitud
create unique index if not exists purchase_change_requests_pending_idx
  on purchase_change_requests (process_id) where status = 'pendiente';

create table if not exists purchase_dot_messages (
  id bigint generated always as identity primary key,
  company_id uuid not null references company_profile(id) on delete cascade,
  user_id uuid not null,
  chat_id uuid not null,
  role text not null check (role in ('user', 'dot')),
  text text not null,
  data jsonb not null default '{}', -- { draft, change, sent }
  created_at timestamptz not null default now()
);
create index if not exists purchase_dot_messages_user_idx on purchase_dot_messages (user_id, id);

do $$
declare t text;
begin
  foreach t in array array['purchase_change_requests', 'purchase_dot_messages'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
    execute format('grant select on %I to authenticated', t);
    execute format('drop policy if exists purchase_read on %I', t);
  end loop;
end;
$$;

-- Siguen la visibilidad de su proceso
create policy purchase_read on purchase_change_requests for select to authenticated
  using (process_id in (select id from purchase_processes));
create policy purchase_read on purchase_dot_messages for select to authenticated
  using (user_id = auth.uid() and purchase_role(company_id) is not null);

-- ── 4. Conversación ─────────────────────────────────────────────────────────
-- Guarda un mensaje de la persona logueada. Máximo 150 mensajes suyos en 24 horas.
create or replace function purchase_dot_say(p_company uuid, p_chat uuid, p_role text, p_text text, p_data jsonb) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras', 'aprobador', 'area');
  if btrim(coalesce(p_text, '')) = '' or length(p_text) > (case p_role when 'user' then 2000 else 8000 end)
     or length(coalesce(p_data, '{}')::text) > 20000 then
    raise exception 'El mensaje está vacío o es demasiado largo';
  end if;
  if p_role = 'user' then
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

-- Envía la ficha confirmada y lo deja anotado en la conversación
create or replace function purchase_dot_send(p_company uuid, p_chat uuid, p_title text, p_category text, p_brief jsonb) returns int
language plpgsql security definer set search_path = public as $$
declare v_number int;
begin
  v_number := purchase_create_request(p_company, p_title, p_category, p_brief);
  perform purchase_dot_say(p_company, p_chat, 'dot',
    'Listo, Compras ya tiene tu solicitud. Quedó con el número #' || v_number || '.', jsonb_build_object('sent', v_number));
  return v_number;
end;
$$;

-- ── 5. Cambios y cancelaciones ──────────────────────────────────────────────
create or replace function purchase_request_change(p_process uuid, p_kind text, p_changes jsonb, p_reason text, p_chat uuid) returns void
language plpgsql security definer set search_path = public as $$
declare p purchase_processes; v_role text; v_changes jsonb := '[]';
begin
  select * into p from purchase_processes where id = p_process for update;
  perform purchase_require(p.company_id, 'compras', 'area', 'aprobador');
  v_role := purchase_role(p.company_id);
  -- "is not true": si la persona no tiene área, la comparación da null y no debe pasar
  if v_role <> 'compras' and (p.requested_by = auth.uid() or (v_role = 'area' and p.area = purchase_area(p.company_id))) is not true then
    raise exception 'Solo puedes pedir cambios en solicitudes tuyas o de tu área';
  end if;
  if p.stage in ('cerrado', 'cancelado') then raise exception 'Esta solicitud ya terminó'; end if;
  if exists (select 1 from purchase_change_requests where process_id = p.id and status = 'pendiente') then
    raise exception 'Ya hay una petición esperando respuesta de Compras';
  end if;

  if p_kind = 'cambio' then
    if p.stage = 'contrato' then raise exception 'La compra ya se aprobó y su ficha no se puede cambiar. Puedes pedir que se cancele'; end if;
    if jsonb_typeof(p_changes) is distinct from 'array' or length(p_changes::text) > 6000 then
      raise exception 'Los cambios no son válidos';
    end if;
    select coalesce(jsonb_agg(jsonb_build_array(btrim(x ->> 0), btrim(x ->> 1)) order by ord), '[]') into v_changes
    from jsonb_array_elements(p_changes) with ordinality as c(x, ord)
    where btrim(coalesce(x ->> 0, '')) <> '' and btrim(coalesce(x ->> 1, '')) <> ''
      and lower(btrim(x ->> 0)) <> 'pedido original'; -- lo que la persona escribió no se reescribe
    if jsonb_array_length(v_changes) not between 1 and 14 then raise exception 'Indica qué dato debe cambiar'; end if;
  end if;

  insert into purchase_change_requests (company_id, process_id, kind, changes, reason, requested_by, requested_by_name)
  values (p.company_id, p.id, p_kind, v_changes, left(btrim(coalesce(p_reason, '')), 600), auth.uid(), purchase_actor());
  perform purchase_log(p.id, case p_kind when 'cambio' then 'Se pidió un cambio en la ficha' else 'Se pidió cancelar la solicitud' end);
  if p_chat is not null then
    perform purchase_dot_say(p.company_id, p_chat, 'dot',
      'Envié tu petición sobre la #' || p.number || ' a Compras. Nada cambia hasta que la acepten.', jsonb_build_object('asked', p.number));
  end if;
end;
$$;

create or replace function purchase_resolve_change(p_change uuid, p_accept boolean, p_note text) returns void
language plpgsql security definer set search_path = public as $$
declare c purchase_change_requests; p purchase_processes; v_note text := nullif(left(btrim(p_note), 600), ''); v_what text;
begin
  -- Mismo orden de bloqueo que purchase_request_change: primero el proceso
  select * into p from purchase_processes
  where id = (select process_id from purchase_change_requests where id = p_change) for update;
  perform purchase_require(p.company_id, 'compras');
  select * into c from purchase_change_requests where id = p_change for update;
  if c.status <> 'pendiente' then raise exception 'Esta petición ya tiene respuesta'; end if;

  if p_accept is true then
    if p.stage in ('cerrado', 'cancelado') then raise exception 'Esta solicitud ya terminó. Solo puedes rechazar la petición'; end if;
    if c.kind = 'cancelacion' then
      perform purchase_move(p.id, 'cancelado', 'Se canceló la solicitud' || coalesce(': ' || nullif(c.reason, ''), ''));
    else
      if p.stage = 'contrato' then raise exception 'La compra ya se aprobó y su ficha no se puede cambiar. Solo puedes rechazar la petición'; end if;
      select string_agg((x ->> 0) || ': ' || (x ->> 1), ' · ' order by ord) into v_what
      from jsonb_array_elements(c.changes) with ordinality as n(x, ord);
      update purchase_processes set brief =
        -- los datos que ya estaban, con su valor nuevo si cambió
        (select coalesce(jsonb_agg(case when n.v is null then b.x else jsonb_build_array(b.x ->> 0, n.v) end order by b.ord), '[]')
         from jsonb_array_elements(p.brief) with ordinality as b(x, ord)
         left join lateral (select y ->> 1 as v from jsonb_array_elements(c.changes) y
                            where lower(y ->> 0) = lower(b.x ->> 0) limit 1) n on true)
        -- más los que no estaban
        || (select coalesce(jsonb_agg(y order by ord), '[]') from jsonb_array_elements(c.changes) with ordinality as m(y, ord)
            where not exists (select 1 from jsonb_array_elements(p.brief) b where lower(b ->> 0) = lower(y ->> 0)))
      where id = p.id;
      perform purchase_log(p.id, 'Compras aceptó el cambio. ' || v_what);
    end if;
  else
    if v_note is null then raise exception 'Explica por qué no se acepta'; end if;
    perform purchase_log(p.id, case c.kind when 'cambio' then 'Compras no aceptó el cambio: ' else 'Compras no aceptó la cancelación: ' end || v_note);
  end if;
  update purchase_change_requests
  set status = case when p_accept is true then 'aceptada' else 'rechazada' end, response = v_note, resolved_at = now()
  where id = c.id;
end;
$$;

-- ── 6. Texto de las políticas ───────────────────────────────────────────────
create or replace function purchase_set_rules(p_company uuid, p_rules text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform purchase_require(p_company, 'compras');
  if length(p_rules) > 20000 then raise exception 'El texto supera los 20.000 caracteres'; end if;
  insert into purchase_policies (company_id, rules) values (p_company, btrim(coalesce(p_rules, '')))
  on conflict (company_id) do update set rules = excluded.rules;
end;
$$;

-- ── 7. Quién puede llamar cada función ──────────────────────────────────────
do $$
declare f record;
begin
  for f in select p.oid::regprocedure as sig from pg_proc p
           where p.pronamespace = 'public'::regnamespace
             and p.proname in ('purchase_dot_say', 'purchase_dot_send', 'purchase_request_change', 'purchase_resolve_change', 'purchase_set_rules') loop
    execute format('revoke all on function %s from public, anon, authenticated', f.sig);
    execute format('grant execute on function %s to authenticated', f.sig);
  end loop;
end;
$$;

commit;

notify pgrst, 'reload schema';

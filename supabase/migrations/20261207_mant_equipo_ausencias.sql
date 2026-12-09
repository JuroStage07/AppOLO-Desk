-- Mantenimiento: equipo fijo del área, ausencias (vacaciones / incapacidad) con
-- suplente, cobertura automática de tareas y copia de avisos al jefe.
--
-- * mant_personal: quién es del equipo de mantenimiento (jefe / técnico), por
--   bodega o para todas las bodegas de la compañía (bodega_id null).
-- * mant_ausencias: persona ausente entre dos fechas, con suplente opcional.
--   Mientras dure, lo que le toque pasa al suplente (o al jefe si no hay).
-- * mant__alertar: redirige el aviso si el destinatario está ausente y manda
--   copia al jefe de las asignaciones, OTs nuevas, coberturas, vencidos y
--   ausencias.
-- * mant_usuarios_bodega: la lista para asignar es el equipo (si la bodega lo
--   tiene); con p_todos = true, toda la bodega más el equipo.

-- ─── Tablas ──────────────────────────────────────────────────────────────────

create table if not exists public.mant_personal (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  company text not null,
  bodega_id text,                       -- null = todas las bodegas de la compañía
  usuario_id uuid not null references public.app_perfiles(id),
  rol text not null check (rol in ('jefe', 'tecnico')),
  activo boolean not null default true,
  created_at timestamptz not null default now(),
  created_by uuid,
  updated_at timestamptz not null default now()
);
create unique index if not exists mant_personal_uk
  on public.mant_personal (tenant_id, company, coalesce(bodega_id, ''), usuario_id);

create table if not exists public.mant_ausencias (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  company text not null,
  usuario_id uuid not null references public.app_perfiles(id),
  desde date not null,
  hasta date not null,
  motivo text not null check (motivo in ('vacaciones', 'incapacidad', 'permiso', 'otro')),
  suplente_id uuid references public.app_perfiles(id),
  nota text,
  aplicada_at timestamptz,              -- cuando ya se pasaron sus OTs al suplente
  anulada_at timestamptz,
  anulada_por uuid,
  created_at timestamptz not null default now(),
  created_by uuid,
  check (hasta >= desde),
  check (suplente_id is null or suplente_id <> usuario_id)
);
create index if not exists mant_ausencias_usuario_idx
  on public.mant_ausencias (usuario_id, desde, hasta) where anulada_at is null;

alter table public.mant_ejecuciones add column if not exists cubre_a uuid;
alter table public.mant_ots add column if not exists cubre jsonb not null default '[]'::jsonb;

alter table public.mant_personal enable row level security;
alter table public.mant_ausencias enable row level security;

-- Solo lectura desde el cliente; se escriben por RPC.
drop policy if exists mant_personal_select on public.mant_personal;
create policy mant_personal_select on public.mant_personal for select to authenticated
  using (tenant_id = public.dd_tenant_id() and company = public.dd_company()
         and (bodega_id is null or bodega_id = public.dd_bodega_id())
         and (public.mant_puede_ver() or public.ot_puede('ver')));
drop policy if exists mant_ausencias_select on public.mant_ausencias;
create policy mant_ausencias_select on public.mant_ausencias for select to authenticated
  using (tenant_id = public.dd_tenant_id() and company = public.dd_company()
         and (public.mant_puede_ver() or public.ot_puede('ver')));

grant select on public.mant_personal, public.mant_ausencias to authenticated;

-- ─── Helpers ─────────────────────────────────────────────────────────────────

create or replace function public.mant__nombre(p_id uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(display_name, ''), username, email, 'Usuario') from public.app_perfiles where id = p_id;
$$;

-- Ausencia vigente de una persona en una fecha.
create or replace function public.mant__ausencia(p_usuario uuid, p_t text, p_c text, p_fecha date)
returns public.mant_ausencias
language sql stable security definer set search_path = public, pg_temp as $$
  select a.* from public.mant_ausencias a
   where a.usuario_id = p_usuario and a.tenant_id = p_t and a.company = p_c
     and a.anulada_at is null and p_fecha between a.desde and a.hasta
   order by a.created_at desc
   limit 1;
$$;

-- Jefes activos de una bodega (los de la bodega y los de "todas").
create or replace function public.mant__jefes(p_t text, p_c text, p_b text)
returns setof uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select distinct m.usuario_id
    from public.mant_personal m
    join public.app_perfiles p on p.id = m.usuario_id and p.active
   where m.activo and m.rol = 'jefe' and m.tenant_id = p_t and m.company = p_c
     and (m.bodega_id is null or m.bodega_id = p_b);
$$;

-- Quién atiende lo de p_usuario en p_fecha: él mismo, o si está ausente su
-- suplente (si no está ausente también), o un jefe disponible.
create or replace function public.mant__cubrir(p_usuario uuid, p_fecha date, p_t text, p_c text, p_b text)
returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_a public.mant_ausencias; v_j uuid;
begin
  if p_usuario is null then return null; end if;
  v_a := public.mant__ausencia(p_usuario, p_t, p_c, p_fecha);
  if v_a.id is null then return p_usuario; end if;
  if v_a.suplente_id is not null
     and (public.mant__ausencia(v_a.suplente_id, p_t, p_c, p_fecha)).id is null then
    return v_a.suplente_id;
  end if;
  select j into v_j from public.mant__jefes(p_t, p_c, p_b) j
   where j <> p_usuario and (public.mant__ausencia(j, p_t, p_c, p_fecha)).id is null
   limit 1;
  return coalesce(v_j, p_usuario);
end;
$$;

-- Quién puede administrar el equipo y las ausencias: rol dev, permiso explícito
-- «Gestionar planes» o ser jefe de mantenimiento de la bodega.
create or replace function public.mant_puede_equipo() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select p.active and (p.role = 'dev' or p.permisos -> 'mantPlanesGestionar' = 'true'::jsonb
      or auth.uid() in (select public.mant__jefes(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id())))
    from public.app_perfiles p where p.id = auth.uid()
  ), false);
$$;

-- ─── Avisos: redirección por ausencia + copia al jefe ───────────────────────

drop function if exists public.mant__alertar(uuid, text, text, text, text, text, uuid, uuid);
create or replace function public.mant__alertar(
  p_dest uuid, p_t text, p_c text, p_b text, p_tipo text, p_msg text,
  p_ejecucion uuid default null, p_ot uuid default null, p_fecha date default null
) returns int
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_fecha date := coalesce(p_fecha, (now() at time zone 'America/Costa_Rica')::date);
  v_dest uuid;
  v_msg text := p_msg;
  v_j uuid;
  v_n int := 0;
  v_k int;
begin
  if p_dest is null then return 0; end if;
  v_dest := public.mant__cubrir(p_dest, v_fecha, p_t, p_c, p_b);
  if v_dest is distinct from p_dest then
    v_msg := format('(Cubrís a %s) %s', public.mant__nombre(p_dest), p_msg);
  end if;

  insert into public.mant_alertas (tenant_id, company, bodega_id, destinatario_id, tipo, mensaje, ejecucion_id, ot_id, fecha)
  values (p_t, p_c, p_b, v_dest, p_tipo, v_msg, p_ejecucion, p_ot, v_fecha)
  on conflict do nothing;
  get diagnostics v_n = row_count;

  -- Copia al jefe (o a quien lo cubra), salvo que el aviso ya sea para él o que
  -- él mismo haya hecho la acción.
  if p_tipo in ('ot_creada', 'ot_asignada', 'cobertura', 'preventivo_vencido', 'ausencia') then
    for v_j in select public.mant__cubrir(j, v_fecha, p_t, p_c, p_b) from public.mant__jefes(p_t, p_c, p_b) j loop
      continue when v_j is null or v_j = v_dest or v_j = p_dest or v_j is not distinct from auth.uid();
      insert into public.mant_alertas (tenant_id, company, bodega_id, destinatario_id, tipo, mensaje, ejecucion_id, ot_id, fecha)
      values (p_t, p_c, p_b, v_j, 'jefe_' || p_tipo,
              format('Aviso a %s: %s', public.mant__nombre(v_dest), v_msg), p_ejecucion, p_ot, v_fecha)
      on conflict do nothing;
      get diagnostics v_k = row_count;
      v_n := v_n + v_k;
    end loop;
  end if;
  return v_n;
end;
$$;
revoke all on function public.mant__alertar(uuid, text, text, text, text, text, uuid, uuid, date) from public, anon, authenticated;

-- Aviso solo a los jefes (ausencias, coberturas sin destinatario propio).
create or replace function public.mant__avisar_jefes(p_t text, p_c text, p_b text, p_tipo text, p_msg text,
  p_ejecucion uuid default null, p_ot uuid default null)
returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_j uuid; v_hoy date := (now() at time zone 'America/Costa_Rica')::date;
begin
  for v_j in select distinct public.mant__cubrir(j, v_hoy, p_t, p_c, p_b) from public.mant__jefes(p_t, p_c, p_b) j loop
    continue when v_j is null or v_j is not distinct from auth.uid();
    insert into public.mant_alertas (tenant_id, company, bodega_id, destinatario_id, tipo, mensaje, ejecucion_id, ot_id, fecha)
    values (p_t, p_c, p_b, v_j, 'jefe_' || p_tipo, p_msg, p_ejecucion, p_ot, v_hoy)
    on conflict do nothing;
  end loop;
end;
$$;
revoke all on function public.mant__avisar_jefes(text, text, text, text, text, uuid, uuid) from public, anon, authenticated;

-- ─── Aplicar una ausencia: pasar checklists y OTs al suplente ───────────────

create or replace function public.mant__aplicar_ausencia(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_a public.mant_ausencias;
  v_hoy date := (now() at time zone 'America/Costa_Rica')::date;
  v_r record;
  v_sup uuid;
  v_ej int := 0;
  v_ots int := 0;
  v_quien text;
begin
  select * into v_a from public.mant_ausencias where id = p_id;
  if v_a.id is null or v_a.anulada_at is not null or v_a.hasta < v_hoy then
    return jsonb_build_object('checklists', 0, 'ots', 0);
  end if;
  v_quien := public.mant__nombre(v_a.usuario_id);

  -- Checklists abiertos que vencen dentro de la ausencia.
  for v_r in
    select x.* from public.mant_ejecuciones x
     where x.tenant_id = v_a.tenant_id and x.company = v_a.company
       and x.asignado_id = v_a.usuario_id
       and x.estado in ('pendiente', 'en_curso', 'con_ots')
       and x.fecha_programada <= v_a.hasta
       and (x.fecha_programada >= v_a.desde or v_a.desde <= v_hoy)
  loop
    v_sup := public.mant__cubrir(v_a.usuario_id, greatest(v_a.desde, least(v_r.fecha_programada, v_a.hasta)),
                                 v_r.tenant_id, v_r.company, v_r.bodega_id);
    continue when v_sup is null or v_sup = v_a.usuario_id;
    update public.mant_ejecuciones set asignado_id = v_sup, cubre_a = v_a.usuario_id where id = v_r.id;
    perform public.mant__registrar(v_r.tenant_id, v_r.company, v_r.bodega_id, 'ejecucion', v_r.id, 'cobertura',
      format('"%s" pasa de %s a %s (%s)', v_r.titulo, v_quien, public.mant__nombre(v_sup), v_a.motivo),
      jsonb_build_object('ausenciaId', v_a.id, 'de', v_a.usuario_id, 'a', v_sup));
    perform public.mant__alertar(v_sup, v_r.tenant_id, v_r.company, v_r.bodega_id, 'cobertura',
      format('Cubrís a %s (%s): checklist "%s" del %s.', v_quien, v_a.motivo, v_r.titulo,
             to_char(v_r.fecha_programada, 'DD/MM/YYYY')), v_r.id, null);
    v_ej := v_ej + 1;
  end loop;

  -- OTs abiertas: solo cuando la ausencia ya empezó.
  if v_a.desde <= v_hoy then
    for v_r in
      select o.* from public.mant_ots o
       where o.tenant_id = v_a.tenant_id and o.company = v_a.company
         and v_a.usuario_id = any(o.responsables)
         and o.estado not in ('finalizada', 'anulada')
    loop
      v_sup := public.mant__cubrir(v_a.usuario_id, v_hoy, v_r.tenant_id, v_r.company, v_r.bodega_id);
      continue when v_sup is null or v_sup = v_a.usuario_id;
      update public.mant_ots
         set responsables = (select array_agg(distinct x) from unnest(array_replace(responsables, v_a.usuario_id, v_sup)) x),
             cubre = cubre || jsonb_build_array(jsonb_build_object('de', v_a.usuario_id, 'a', v_sup, 'ausenciaId', v_a.id, 'at', now()))
       where id = v_r.id;
      perform public.mant__registrar(v_r.tenant_id, v_r.company, v_r.bodega_id, 'ot', v_r.id, 'cobertura',
        format('%s pasa de %s a %s (%s)', v_r.numero_formateado, v_quien, public.mant__nombre(v_sup), v_a.motivo),
        jsonb_build_object('ausenciaId', v_a.id, 'de', v_a.usuario_id, 'a', v_sup));
      perform public.mant__alertar(v_sup, v_r.tenant_id, v_r.company, v_r.bodega_id, 'cobertura',
        format('Cubrís a %s (%s): %s %s.', v_quien, v_a.motivo, v_r.numero_formateado, v_r.titulo), null, v_r.id);
      v_ots := v_ots + 1;
    end loop;
    update public.mant_ausencias set aplicada_at = now() where id = v_a.id;
  end if;

  return jsonb_build_object('checklists', v_ej, 'ots', v_ots);
end;
$$;
revoke all on function public.mant__aplicar_ausencia(uuid) from public, anon, authenticated;

-- ─── Generación diaria (cron) con cobertura ─────────────────────────────────

create or replace function public.mant__generar(p_plan_id uuid default null, p_hoy date default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_hoy date := coalesce(p_hoy, (now() at time zone 'America/Costa_Rica')::date);
  v_p record;
  v_e record;
  v_ej uuid;
  v_nuevas int := 0;
  v_alertas int := 0;
  v_tipo text;
  v_msg text;
  v_asig uuid;
  v_dest uuid;
  v_aus uuid;
begin
  -- Ausencias que empiezan hoy (o que quedaron sin aplicar).
  if p_plan_id is null then
    for v_aus in
      select id from public.mant_ausencias
       where anulada_at is null and aplicada_at is null and desde <= v_hoy and hasta >= v_hoy
    loop
      perform public.mant__aplicar_ausencia(v_aus);
    end loop;
  end if;

  for v_p in
    select p.*, coalesce(z.nombre, e.nombre, e.codigo) as objetivo
      from public.mant_planes p
      left join public.mant_zonas z on z.id = p.zona_id
      left join public.mant_equipos e on e.id = p.equipo_id
     where p.activo
       and (p_plan_id is null or p.id = p_plan_id)
       and p.proxima_fecha - p.dias_aviso <= v_hoy
       and not exists (select 1 from public.mant_ejecuciones x
                        where x.plan_id = p.id and x.fecha_programada = p.proxima_fecha)
  loop
    v_asig := public.mant__cubrir(v_p.asignado_id, v_p.proxima_fecha, v_p.tenant_id, v_p.company, v_p.bodega_id);
    insert into public.mant_ejecuciones (plan_id, tenant_id, company, bodega_id, tipo, zona_id, equipo_id,
                                         titulo, fecha_programada, asignado_id, encargado_id, cubre_a)
    values (v_p.id, v_p.tenant_id, v_p.company, v_p.bodega_id, v_p.tipo, v_p.zona_id, v_p.equipo_id,
            v_p.nombre || coalesce(' · ' || v_p.objetivo, ''), v_p.proxima_fecha, v_asig, v_p.encargado_id,
            case when v_asig is distinct from v_p.asignado_id then v_p.asignado_id end)
    returning id into v_ej;

    insert into public.mant_ejecucion_items (ejecucion_id, plan_item_id, orden, descripcion)
    select v_ej, i.id, i.orden, i.descripcion
      from public.mant_plan_items i
     where i.plan_id = v_p.id and i.activo
     order by i.orden, i.created_at;

    perform public.mant__registrar(v_p.tenant_id, v_p.company, v_p.bodega_id, 'ejecucion', v_ej,
      'ejecucion_creada', format('Checklist "%s" programado para %s', v_p.nombre, to_char(v_p.proxima_fecha, 'DD/MM/YYYY')));
    if v_asig is distinct from v_p.asignado_id then
      perform public.mant__alertar(v_asig, v_p.tenant_id, v_p.company, v_p.bodega_id, 'cobertura',
        format('Cubrís a %s: checklist "%s" del %s.', public.mant__nombre(v_p.asignado_id), v_p.nombre,
               to_char(v_p.proxima_fecha, 'DD/MM/YYYY')), v_ej, null, v_hoy);
    end if;
    v_nuevas := v_nuevas + 1;
  end loop;

  -- Avisos del día: uno por destinatario y checklist abierto (mant__alertar
  -- redirige si el destinatario está ausente y copia al jefe los vencidos).
  for v_e in
    select x.* from public.mant_ejecuciones x
     where x.estado in ('pendiente', 'en_curso', 'con_ots')
       and (p_plan_id is null or x.plan_id = p_plan_id)
  loop
    if v_e.fecha_programada > v_hoy then
      v_tipo := 'preventivo_proximo';
      v_msg := format('Mantenimiento preventivo "%s" el %s (en %s día(s)).', v_e.titulo,
                      to_char(v_e.fecha_programada, 'DD/MM/YYYY'), v_e.fecha_programada - v_hoy);
    elsif v_e.fecha_programada = v_hoy then
      v_tipo := 'preventivo_hoy';
      v_msg := format('Hoy toca el mantenimiento preventivo "%s".', v_e.titulo);
    else
      v_tipo := 'preventivo_vencido';
      v_msg := format('Mantenimiento preventivo "%s" vencido desde el %s.', v_e.titulo,
                      to_char(v_e.fecha_programada, 'DD/MM/YYYY'));
    end if;
    if v_e.estado = 'con_ots' then
      v_msg := v_msg || ' Tiene OTs abiertas.';
    end if;

    foreach v_dest in array array_remove(array[v_e.asignado_id, v_e.encargado_id], null) loop
      v_alertas := v_alertas + public.mant__alertar(v_dest, v_e.tenant_id, v_e.company, v_e.bodega_id,
                                                    v_tipo, v_msg, v_e.id, null, v_hoy);
    end loop;
  end loop;

  return jsonb_build_object('ejecuciones', v_nuevas, 'alertas', v_alertas, 'hoy', v_hoy);
end;
$$;

-- ─── Asignar OT: no a personas ausentes; el jefe recibe copia ───────────────

create or replace function public.mant_ot_asignar(p_ot_id uuid, p_responsables uuid[], p_prioridad text default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_o public.mant_ots%rowtype;
  v_r uuid;
  v_a public.mant_ausencias;
  v_hoy date := (now() at time zone 'America/Costa_Rica')::date;
begin
  select * into v_o from public.mant_ots where id = p_ot_id for update;
  if not found then raise exception 'La OT no existe.' using errcode = 'no_data_found'; end if;
  if not public.mant_en_scope(v_o.tenant_id, v_o.company, v_o.bodega_id) or not public.ot_puede('gestionar') then
    raise exception 'No tenés permiso para gestionar OTs.' using errcode = 'insufficient_privilege';
  end if;
  if v_o.estado in ('finalizada', 'anulada') then
    raise exception 'La OT ya está cerrada.' using errcode = 'check_violation';
  end if;
  foreach v_r in array coalesce(p_responsables, '{}') loop
    if not v_r = any(v_o.responsables) then
      v_a := public.mant__ausencia(v_r, v_o.tenant_id, v_o.company, v_hoy);
      if v_a.id is not null then
        raise exception '% está ausente (%) hasta el %. Asigná a otra persona%.',
          public.mant__nombre(v_r), v_a.motivo, to_char(v_a.hasta, 'DD/MM/YYYY'),
          coalesce(' (su suplente es ' || public.mant__nombre(v_a.suplente_id) || ')', '')
          using errcode = 'check_violation';
      end if;
    end if;
  end loop;

  update public.mant_ots
     set responsables = coalesce(p_responsables, '{}'),
         prioridad = coalesce(nullif(p_prioridad, ''), prioridad)
   where id = p_ot_id;
  foreach v_r in array coalesce(p_responsables, '{}') loop
    if not v_r = any(v_o.responsables) then
      perform public.mant__alertar(v_r, v_o.tenant_id, v_o.company, v_o.bodega_id, 'ot_asignada',
        format('Te asignaron la %s: %s', v_o.numero_formateado, v_o.titulo), null, v_o.id);
    end if;
  end loop;
  perform public.mant__registrar(v_o.tenant_id, v_o.company, v_o.bodega_id, 'ot', v_o.id, 'ot_asignada',
    format('%s: responsables actualizados', v_o.numero_formateado), jsonb_build_object('responsables', p_responsables));
  return jsonb_build_object('ok', true);
end;
$$;

-- ─── Lista de personal para asignar ─────────────────────────────────────────

drop function if exists public.mant_usuarios_bodega(boolean);
create or replace function public.mant_usuarios_bodega(p_todos boolean default false)
returns table(id uuid, nombre text, username text, mantenimiento boolean, equipo_rol text,
              ausente_desde date, ausente_hasta date, ausencia_motivo text, suplente_id uuid)
language sql stable security definer set search_path = public, pg_temp as $$
  with eq as (
    select m.usuario_id, min(m.rol) as rol          -- 'jefe' < 'tecnico'
      from public.mant_personal m
     where m.activo and m.tenant_id = public.dd_tenant_id() and m.company = public.dd_company()
       and (m.bodega_id is null or m.bodega_id = public.dd_bodega_id())
     group by m.usuario_id
  ), hoy as (select (now() at time zone 'America/Costa_Rica')::date as d)
  select p.id, coalesce(nullif(p.display_name, ''), p.username, p.email) as nombre, p.username,
         exists (select 1 from jsonb_each(p.permisos) j
                  where j.key in ('mantenimiento', 'mantChecklistEjecutar', 'mantPlanesGestionar', 'otsGestionar', 'otsFinalizar')
                    and j.value = 'true'::jsonb) or eq.usuario_id is not null as mantenimiento,
         eq.rol as equipo_rol,
         a.desde, a.hasta, a.motivo, a.suplente_id
    from public.app_perfiles p
    left join eq on eq.usuario_id = p.id
    cross join hoy
    left join lateral (
      select x.desde, x.hasta, x.motivo, x.suplente_id from public.mant_ausencias x
       where x.usuario_id = p.id and x.tenant_id = p.tenant_id and x.company = p.company
         and x.anulada_at is null and hoy.d between x.desde and x.hasta
       order by x.created_at desc limit 1
    ) a on true
   where p.active
     and p.tenant_id = public.dd_tenant_id()
     and p.company = public.dd_company()
     and public.dd_bodega_id() <> ''
     and (public.mant_puede_ver() or public.ot_puede('ver'))
     and (eq.usuario_id is not null or p.bodega_id = public.dd_bodega_id() or public.dd_bodega_id() = any(p.bodega_ids))
     and (
       p_todos
       or eq.usuario_id is not null
       -- bodega sin equipo configurado: comportamiento anterior (permisos de mantenimiento)
       or (not exists (select 1 from eq)
           and exists (select 1 from jsonb_each(p.permisos) j
                        where j.key in ('mantenimiento', 'mantChecklistEjecutar', 'mantPlanesGestionar', 'otsGestionar', 'otsFinalizar')
                          and j.value = 'true'::jsonb))
     )
   order by (eq.rol is null), eq.rol, 2;
$$;
grant execute on function public.mant_usuarios_bodega(boolean) to authenticated;

-- ─── RPC: equipo y ausencias ────────────────────────────────────────────────

-- Estado para la pestaña «Equipo»: integrantes, ausencias vigentes y futuras.
create or replace function public.mant_equipo_estado()
returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select case when not (public.mant_puede_ver() or public.ot_puede('ver')) or public.dd_bodega_id() = '' then null else
    jsonb_build_object(
      'puedeEditar', public.mant_puede_equipo(),
      'personal', coalesce((
        select jsonb_agg(jsonb_build_object('id', m.id, 'usuarioId', m.usuario_id, 'nombre', public.mant__nombre(m.usuario_id),
                                            'rol', m.rol, 'todas', m.bodega_id is null, 'bodegaId', m.bodega_id)
                         order by m.rol, public.mant__nombre(m.usuario_id))
          from public.mant_personal m
         where m.activo and m.tenant_id = public.dd_tenant_id() and m.company = public.dd_company()
           and (m.bodega_id is null or m.bodega_id = public.dd_bodega_id())), '[]'::jsonb),
      'ausencias', coalesce((
        select jsonb_agg(jsonb_build_object('id', a.id, 'usuarioId', a.usuario_id, 'nombre', public.mant__nombre(a.usuario_id),
                                            'desde', a.desde, 'hasta', a.hasta, 'motivo', a.motivo, 'nota', a.nota,
                                            'suplenteId', a.suplente_id,
                                            'suplente', case when a.suplente_id is not null then public.mant__nombre(a.suplente_id) end)
                         order by a.desde)
          from public.mant_ausencias a
         where a.anulada_at is null and a.tenant_id = public.dd_tenant_id() and a.company = public.dd_company()
           and a.hasta >= (now() at time zone 'America/Costa_Rica')::date), '[]'::jsonb)
    ) end;
$$;
grant execute on function public.mant_equipo_estado() to authenticated;

-- Agregar / cambiar rol / quitar del equipo. p_activo = false lo quita.
create or replace function public.mant_personal_guardar(p_usuario uuid, p_rol text, p_todas boolean default true,
                                                        p_activo boolean default true)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_b text; v_id uuid;
begin
  if public.dd_tenant_id() = '' or not public.mant_puede_equipo() then
    raise exception 'Solo el jefe de mantenimiento o Desarrollo pueden cambiar el equipo.' using errcode = 'insufficient_privilege';
  end if;
  if p_rol not in ('jefe', 'tecnico') then
    raise exception 'Rol no válido: %.', p_rol using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.app_perfiles where id = p_usuario and active
                   and tenant_id = public.dd_tenant_id() and company = public.dd_company()) then
    raise exception 'El usuario no existe o no es de esta compañía.' using errcode = 'no_data_found';
  end if;
  v_b := case when coalesce(p_todas, true) then null else public.dd_bodega_id() end;

  -- Una sola fila activa por persona en este alcance.
  update public.mant_personal set activo = false, updated_at = now()
   where tenant_id = public.dd_tenant_id() and company = public.dd_company() and usuario_id = p_usuario
     and (bodega_id is null or bodega_id = public.dd_bodega_id()) and coalesce(bodega_id, '') <> coalesce(v_b, '');

  insert into public.mant_personal (tenant_id, company, bodega_id, usuario_id, rol, activo, created_by)
  values (public.dd_tenant_id(), public.dd_company(), v_b, p_usuario, p_rol, coalesce(p_activo, true), auth.uid())
  on conflict (tenant_id, company, coalesce(bodega_id, ''), usuario_id)
  do update set rol = excluded.rol, activo = excluded.activo, updated_at = now()
  returning id into v_id;

  perform public.mant__registrar(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), 'personal', v_id,
    case when coalesce(p_activo, true) then 'personal_guardado' else 'personal_quitado' end,
    format('%s %s del equipo de mantenimiento%s', public.mant__nombre(p_usuario),
           case when coalesce(p_activo, true) then 'queda como ' || p_rol else 'sale' end,
           case when v_b is null then ' (todas las bodegas)' else '' end));
  return jsonb_build_object('id', v_id);
end;
$$;
grant execute on function public.mant_personal_guardar(uuid, text, boolean, boolean) to authenticated;

-- Registrar o editar una ausencia y pasar sus tareas al suplente (o al jefe).
create or replace function public.mant_ausencia_guardar(p jsonb)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_u uuid := nullif(p ->> 'usuarioId', '')::uuid;
  v_s uuid := nullif(p ->> 'suplenteId', '')::uuid;
  v_desde date := (p ->> 'desde')::date;
  v_hasta date := (p ->> 'hasta')::date;
  v_motivo text := coalesce(nullif(p ->> 'motivo', ''), 'vacaciones');
  v_res jsonb;
  v_quien text;
  v_cubre text;
begin
  if public.dd_tenant_id() = '' or not public.mant_puede_equipo() then
    raise exception 'Solo el jefe de mantenimiento o Desarrollo pueden registrar ausencias.' using errcode = 'insufficient_privilege';
  end if;
  if v_u is null or v_desde is null or v_hasta is null then
    raise exception 'Indicá la persona y las fechas.' using errcode = 'check_violation';
  end if;
  if v_hasta < v_desde then
    raise exception 'La fecha final no puede ser antes de la inicial.' using errcode = 'check_violation';
  end if;
  if v_s = v_u then
    raise exception 'El suplente no puede ser la misma persona.' using errcode = 'check_violation';
  end if;
  if v_motivo not in ('vacaciones', 'incapacidad', 'permiso', 'otro') then
    raise exception 'Motivo no válido: %.', v_motivo using errcode = 'check_violation';
  end if;
  if not exists (select 1 from public.app_perfiles where id = v_u and tenant_id = public.dd_tenant_id() and company = public.dd_company())
     or (v_s is not null and not exists (select 1 from public.app_perfiles where id = v_s and active
                                           and tenant_id = public.dd_tenant_id() and company = public.dd_company())) then
    raise exception 'La persona o el suplente no son de esta compañía.' using errcode = 'no_data_found';
  end if;
  if exists (select 1 from public.mant_ausencias a where a.usuario_id = v_u and a.anulada_at is null
               and a.tenant_id = public.dd_tenant_id() and a.company = public.dd_company()
               and a.id is distinct from v_id and a.desde <= v_hasta and a.hasta >= v_desde) then
    raise exception 'Ya hay una ausencia de esa persona que se cruza con esas fechas.' using errcode = 'check_violation';
  end if;

  if v_id is null then
    insert into public.mant_ausencias (tenant_id, company, usuario_id, desde, hasta, motivo, suplente_id, nota, created_by)
    values (public.dd_tenant_id(), public.dd_company(), v_u, v_desde, v_hasta, v_motivo, v_s,
            nullif(btrim(coalesce(p ->> 'nota', '')), ''), auth.uid())
    returning id into v_id;
  else
    update public.mant_ausencias
       set usuario_id = v_u, desde = v_desde, hasta = v_hasta, motivo = v_motivo, suplente_id = v_s,
           nota = nullif(btrim(coalesce(p ->> 'nota', '')), ''), aplicada_at = null
     where id = v_id and anulada_at is null and tenant_id = public.dd_tenant_id() and company = public.dd_company();
    if not found then raise exception 'La ausencia no existe.' using errcode = 'no_data_found'; end if;
  end if;

  v_res := public.mant__aplicar_ausencia(v_id);
  v_quien := public.mant__nombre(v_u);
  v_cubre := coalesce(public.mant__nombre(v_s), 'el jefe de mantenimiento');

  perform public.mant__registrar(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), 'ausencia', v_id,
    'ausencia_registrada', format('%s: %s del %s al %s; cubre %s', v_quien, v_motivo,
      to_char(v_desde, 'DD/MM/YYYY'), to_char(v_hasta, 'DD/MM/YYYY'), v_cubre), v_res);
  if v_s is not null then
    perform public.mant__alertar(v_s, public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), 'cobertura',
      format('Vas a cubrir a %s (%s) del %s al %s.', v_quien, v_motivo,
             to_char(v_desde, 'DD/MM/YYYY'), to_char(v_hasta, 'DD/MM/YYYY')));
  end if;
  perform public.mant__avisar_jefes(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), 'ausencia',
    format('%s: %s del %s al %s. Cubre %s. Pasaron %s checklist(s) y %s OT(s).', v_quien, v_motivo,
           to_char(v_desde, 'DD/MM/YYYY'), to_char(v_hasta, 'DD/MM/YYYY'), v_cubre,
           v_res ->> 'checklists', v_res ->> 'ots'));
  return jsonb_build_object('id', v_id) || v_res;
end;
$$;
grant execute on function public.mant_ausencia_guardar(jsonb) to authenticated;

-- Anular una ausencia (no devuelve lo que ya se reasignó).
create or replace function public.mant_ausencia_anular(p_id uuid)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_a public.mant_ausencias;
begin
  if public.dd_tenant_id() = '' or not public.mant_puede_equipo() then
    raise exception 'Solo el jefe de mantenimiento o Desarrollo pueden anular ausencias.' using errcode = 'insufficient_privilege';
  end if;
  update public.mant_ausencias set anulada_at = now(), anulada_por = auth.uid()
   where id = p_id and anulada_at is null and tenant_id = public.dd_tenant_id() and company = public.dd_company()
  returning * into v_a;
  if v_a.id is null then raise exception 'La ausencia no existe.' using errcode = 'no_data_found'; end if;
  perform public.mant__registrar(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), 'ausencia', v_a.id,
    'ausencia_anulada', format('Ausencia de %s anulada', public.mant__nombre(v_a.usuario_id)));
  return jsonb_build_object('ok', true);
end;
$$;
grant execute on function public.mant_ausencia_anular(uuid) to authenticated;

revoke all on function public.mant__cubrir(uuid, date, text, text, text) from public, anon, authenticated;
revoke all on function public.mant__jefes(text, text, text) from public, anon, authenticated;
revoke all on function public.mant__ausencia(uuid, text, text, date) from public, anon, authenticated;

revoke all on function public.mant__nombre(uuid) from public, anon, authenticated;

-- ─── Equipo inicial (CR / OLO, todas las bodegas) ───────────────────────────
-- Rudy (rcubero) = jefe de mantenimiento; Henry (hzamora) = técnico.
insert into public.mant_personal (tenant_id, company, bodega_id, usuario_id, rol)
select p.tenant_id, p.company, null, p.id, case p.username when 'rcubero' then 'jefe' else 'tecnico' end
  from public.app_perfiles p
 where p.username in ('rcubero', 'hzamora') and p.active and p.tenant_id = 'CR' and p.company = 'OLO'
on conflict (tenant_id, company, coalesce(bodega_id, ''), usuario_id) do nothing;

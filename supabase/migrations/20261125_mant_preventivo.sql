-- =============================================================================
-- Mantenimiento preventivo + OTs (Supabase)
-- =============================================================================
--
--   PLAN ──(llega la fecha)──► EJECUCIÓN (checklist) ──(línea "requiere
--   trabajo")──► OT automática ──(OT finalizada)──► línea resuelta ──► cuando
--   no queda nada abierto, la ejecución se completa y el plan pasa a la
--   próxima fecha.
--
-- Dos tipos de plan con la misma mecánica: 'infraestructura' (por zona) y
-- 'equipo' (por equipo; mant_equipos es un espejo de Firestore `equipos`).
--
-- Seguridad
--   * Scope: tenant/company/bodega del JWT (dd_tenant_id/dd_company/dd_bodega_id).
--   * Permisos: app_puede() lee app_perfiles (espejo de profiles de Firestore,
--     functions/perfilSupabaseCore.js) por auth.uid(). Roles administrativo y
--     dev pasan siempre.
--   * Catálogos (zonas, planes, ítems): escritura directa con RLS
--     (mantPlanesGestionar). Nada se borra: se desactiva (activo = false).
--   * Ejecuciones, ítems, OTs, alertas e historial: SOLO por RPCs
--     SECURITY DEFINER; los clientes no tienen INSERT/UPDATE/DELETE.
-- =============================================================================

-- ─── Permisos ────────────────────────────────────────────────────────────────

-- ¿El usuario de la sesión tiene el permiso `p_key` (o uno que lo implique)?
-- Mismo criterio que canDo() de Desk: rol admin/dev, clave explícita o impliedBy.
create or replace function public.app_puede(p_key text, p_implied text[] default '{}')
returns boolean
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  select coalesce((
    select p.active and (
         p.role in ('administrativo', 'dev')
      or p.permisos -> p_key = 'true'::jsonb
      or exists (select 1 from unnest(p_implied) k where p.permisos -> k = 'true'::jsonb)
    )
    from public.app_perfiles p
    where p.id = auth.uid()
  ), false);
$$;

create or replace function public.mant_puede_ver() returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.app_puede('mantPreventivoVer',
    array['mantenimiento', 'mantPlanesGestionar', 'mantChecklistEjecutar']);
$$;

create or replace function public.mant_puede_gestionar() returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.app_puede('mantPlanesGestionar');
$$;

create or replace function public.mant_puede_ejecutar() returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select public.app_puede('mantChecklistEjecutar', array['mantenimiento']);
$$;

-- Acciones de OT (otAccess.js): `mantenimiento` da todas; cualquier acción da "ver".
create or replace function public.ot_puede(p_accion text) returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case p_accion
    when 'ver' then public.app_puede('otsVer',
      array['mantenimiento', 'otsCrear', 'otsGestionar', 'otsFinalizar', 'otsEliminar', 'otsProgramado'])
    when 'crear' then public.app_puede('otsCrear', array['mantenimiento'])
    when 'gestionar' then public.app_puede('otsGestionar', array['mantenimiento'])
    when 'finalizar' then public.app_puede('otsFinalizar', array['mantenimiento'])
    when 'eliminar' then public.app_puede('otsEliminar', array['mantenimiento'])
    else false
  end;
$$;

-- ¿La fila es del scope de la sesión?
create or replace function public.mant_en_scope(p_tenant text, p_company text, p_bodega text)
returns boolean
language sql stable set search_path to 'public', 'pg_temp' as $$
  select public.dd_tenant_id() <> '' and public.dd_company() <> '' and public.dd_bodega_id() <> ''
     and p_tenant = public.dd_tenant_id()
     and p_company = public.dd_company()
     and p_bodega = public.dd_bodega_id();
$$;

-- ─── Tablas ──────────────────────────────────────────────────────────────────

create table if not exists public.mant_zonas (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null default public.dd_tenant_id(),
  company text not null default public.dd_company(),
  bodega_id text not null default public.dd_bodega_id(),
  nombre text not null check (char_length(btrim(nombre)) between 2 and 80),
  descripcion text,
  encargado_id uuid references public.app_perfiles(id),
  activo boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists mant_zonas_nombre_uk
  on public.mant_zonas (tenant_id, company, bodega_id, lower(btrim(nombre)));

-- Espejo de Firestore `equipos` (id = id del documento: lo usan las etiquetas QR).
create table if not exists public.mant_equipos (
  id text primary key,
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  codigo text,
  nombre text,
  familia text,
  marca text,
  propiedad text,
  responsable text,
  estado text,
  falla_activa boolean not null default false,
  activo boolean not null default true,
  encargado_id uuid references public.app_perfiles(id),
  sincronizado_at timestamptz not null default now()
);
create index if not exists mant_equipos_scope_idx on public.mant_equipos (tenant_id, company, bodega_id);

create table if not exists public.mant_planes (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null default public.dd_tenant_id(),
  company text not null default public.dd_company(),
  bodega_id text not null default public.dd_bodega_id(),
  tipo text not null check (tipo in ('infraestructura', 'equipo')),
  zona_id uuid references public.mant_zonas(id),
  equipo_id text references public.mant_equipos(id),
  nombre text not null check (char_length(btrim(nombre)) between 2 and 120),
  descripcion text,
  frecuencia_dias integer not null check (frecuencia_dias between 1 and 730),
  dias_aviso integer not null default 3 check (dias_aviso between 0 and 60),
  proxima_fecha date not null,
  asignado_id uuid references public.app_perfiles(id),
  encargado_id uuid references public.app_perfiles(id),
  activo boolean not null default true,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint mant_planes_objetivo_chk check (
    (tipo = 'infraestructura' and zona_id is not null and equipo_id is null)
    or (tipo = 'equipo' and equipo_id is not null)
  )
);
create index if not exists mant_planes_scope_idx on public.mant_planes (tenant_id, company, bodega_id, activo, proxima_fecha);

create table if not exists public.mant_plan_items (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.mant_planes(id),
  orden integer not null default 0,
  descripcion text not null check (char_length(btrim(descripcion)) between 2 and 200),
  activo boolean not null default true,
  created_at timestamptz not null default now()
);
create index if not exists mant_plan_items_plan_idx on public.mant_plan_items (plan_id, orden);

create table if not exists public.mant_ejecuciones (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.mant_planes(id),
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  tipo text not null,
  zona_id uuid references public.mant_zonas(id),
  equipo_id text references public.mant_equipos(id),
  titulo text not null,
  fecha_programada date not null,
  estado text not null default 'pendiente'
    check (estado in ('pendiente', 'en_curso', 'con_ots', 'completada', 'omitida')),
  asignado_id uuid references public.app_perfiles(id),
  encargado_id uuid references public.app_perfiles(id),
  iniciada_at timestamptz,
  completada_at timestamptz,
  completada_por uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plan_id, fecha_programada)
);
create index if not exists mant_ejecuciones_scope_idx
  on public.mant_ejecuciones (tenant_id, company, bodega_id, estado, fecha_programada);
create index if not exists mant_ejecuciones_asignado_idx on public.mant_ejecuciones (asignado_id, estado);

create sequence if not exists public.mant_ot_seq;

create table if not exists public.mant_ots (
  id uuid primary key default gen_random_uuid(),
  numero bigint not null default nextval('public.mant_ot_seq') unique,
  numero_formateado text generated always as ('OT-' || lpad(numero::text, 6, '0')) stored,
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  origen text not null default 'manual' check (origen in ('manual', 'preventivo', 'legacy')),
  ambito text not null default 'general' check (ambito in ('infraestructura', 'equipo', 'general')),
  titulo text not null,
  descripcion text,
  tipo_problema text,
  lugar text,
  departamento text,
  zona_id uuid references public.mant_zonas(id),
  equipo_id text references public.mant_equipos(id),
  ejecucion_item_id uuid,
  prioridad text not null default 'media' check (prioridad in ('alta', 'media', 'baja')),
  estado text not null default 'solicitada'
    check (estado in ('solicitada', 'en_proceso', 'en_revision', 'finalizada', 'anulada')),
  solicitante_id uuid,
  solicitante_nombre text,
  responsables uuid[] not null default '{}',
  notas text,
  iniciada_at timestamptz,
  finalizada_at timestamptz,
  finalizada_por uuid,
  anulada_motivo text,
  legacy_id text unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists mant_ots_scope_idx on public.mant_ots (tenant_id, company, bodega_id, estado, created_at desc);
create index if not exists mant_ots_responsables_idx on public.mant_ots using gin (responsables);

create table if not exists public.mant_ejecucion_items (
  id uuid primary key default gen_random_uuid(),
  ejecucion_id uuid not null references public.mant_ejecuciones(id),
  plan_item_id uuid references public.mant_plan_items(id),
  orden integer not null default 0,
  descripcion text not null,
  resultado text not null default 'pendiente'
    check (resultado in ('pendiente', 'ok', 'no_aplica', 'requiere_trabajo', 'resuelto')),
  nota text,
  foto_path text,
  ot_id uuid references public.mant_ots(id),
  respondido_por uuid,
  respondido_at timestamptz
);
create index if not exists mant_ejecucion_items_ej_idx on public.mant_ejecucion_items (ejecucion_id, orden);

alter table public.mant_ots
  drop constraint if exists mant_ots_item_fk,
  add constraint mant_ots_item_fk foreign key (ejecucion_item_id) references public.mant_ejecucion_items(id);

create table if not exists public.mant_alertas (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  destinatario_id uuid not null references public.app_perfiles(id),
  tipo text not null,
  mensaje text not null,
  ejecucion_id uuid references public.mant_ejecuciones(id),
  ot_id uuid references public.mant_ots(id),
  fecha date not null default (now() at time zone 'America/Costa_Rica')::date,
  leida_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists mant_alertas_dia_uk
  on public.mant_alertas (destinatario_id, tipo, coalesce(ejecucion_id, ot_id), fecha);
create index if not exists mant_alertas_dest_idx on public.mant_alertas (destinatario_id, leida_at, created_at desc);

create table if not exists public.mant_historial (
  id bigint generated always as identity primary key,
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  entidad text not null,
  entidad_id uuid not null,
  tipo text not null,
  descripcion text not null,
  detalle jsonb not null default '{}',
  actor_id uuid default auth.uid(),
  created_at timestamptz not null default now()
);
create index if not exists mant_historial_entidad_idx on public.mant_historial (entidad, entidad_id, created_at);

-- ─── updated_at ──────────────────────────────────────────────────────────────

create or replace function public.mant_tocar_updated_at() returns trigger
language plpgsql set search_path to 'public', 'pg_temp' as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['mant_zonas', 'mant_planes', 'mant_ejecuciones', 'mant_ots'] loop
    execute format('drop trigger if exists %I_updated_at on public.%I', t, t);
    execute format('create trigger %I_updated_at before update on public.%I
                    for each row execute function public.mant_tocar_updated_at()', t, t);
  end loop;
end $$;

-- ─── Reglas de consistencia de catálogos ─────────────────────────────────────

-- Plan: scope igual al de su zona/equipo; encargado por defecto = el de la zona/equipo.
create or replace function public.mant_planes_validar() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_t text; v_c text; v_b text; v_enc uuid;
begin
  if new.tipo = 'infraestructura' then
    select tenant_id, company, bodega_id, encargado_id into v_t, v_c, v_b, v_enc
      from public.mant_zonas where id = new.zona_id;
  else
    select tenant_id, company, bodega_id, encargado_id into v_t, v_c, v_b, v_enc
      from public.mant_equipos where id = new.equipo_id;
  end if;
  if v_t is distinct from new.tenant_id or v_c is distinct from new.company or v_b is distinct from new.bodega_id then
    raise exception 'La zona o el equipo no es de esta bodega.' using errcode = 'check_violation';
  end if;
  if new.encargado_id is null then new.encargado_id := v_enc; end if;
  return new;
end;
$$;
drop trigger if exists mant_planes_validar on public.mant_planes;
create trigger mant_planes_validar before insert or update of tipo, zona_id, equipo_id, tenant_id, company, bodega_id, encargado_id
  on public.mant_planes for each row execute function public.mant_planes_validar();

-- ─── Núcleo: generar ejecuciones y alertas ───────────────────────────────────

create or replace function public.mant__registrar(
  p_t text, p_c text, p_b text, p_entidad text, p_id uuid, p_tipo text, p_desc text, p_detalle jsonb default '{}'
) returns void
language sql security definer set search_path to 'public', 'pg_temp' as $$
  insert into public.mant_historial (tenant_id, company, bodega_id, entidad, entidad_id, tipo, descripcion, detalle)
  values (p_t, p_c, p_b, p_entidad, p_id, p_tipo, p_desc, coalesce(p_detalle, '{}'));
$$;

create or replace function public.mant__alertar(
  p_dest uuid, p_t text, p_c text, p_b text, p_tipo text, p_msg text,
  p_ejecucion uuid default null, p_ot uuid default null
) returns void
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if p_dest is null then return; end if;
  insert into public.mant_alertas (tenant_id, company, bodega_id, destinatario_id, tipo, mensaje, ejecucion_id, ot_id)
  values (p_t, p_c, p_b, p_dest, p_tipo, p_msg, p_ejecucion, p_ot)
  on conflict do nothing;
end;
$$;

-- Crea las ejecuciones que ya entraron en su ventana de aviso y genera las
-- alertas del día. p_plan_id = null: todos los planes (cron diario).
create or replace function public.mant__generar(p_plan_id uuid default null, p_hoy date default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_hoy date := coalesce(p_hoy, (now() at time zone 'America/Costa_Rica')::date);
  v_p record;
  v_e record;
  v_ej uuid;
  v_nuevas int := 0;
  v_alertas int := 0;
  v_tipo text;
  v_msg text;
  v_dest uuid;
  v_n int;
begin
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
    insert into public.mant_ejecuciones (plan_id, tenant_id, company, bodega_id, tipo, zona_id, equipo_id,
                                         titulo, fecha_programada, asignado_id, encargado_id)
    values (v_p.id, v_p.tenant_id, v_p.company, v_p.bodega_id, v_p.tipo, v_p.zona_id, v_p.equipo_id,
            v_p.nombre || coalesce(' · ' || v_p.objetivo, ''), v_p.proxima_fecha, v_p.asignado_id, v_p.encargado_id)
    returning id into v_ej;

    insert into public.mant_ejecucion_items (ejecucion_id, plan_item_id, orden, descripcion)
    select v_ej, i.id, i.orden, i.descripcion
      from public.mant_plan_items i
     where i.plan_id = v_p.id and i.activo
     order by i.orden, i.created_at;

    perform public.mant__registrar(v_p.tenant_id, v_p.company, v_p.bodega_id, 'ejecucion', v_ej,
      'ejecucion_creada', format('Checklist "%s" programado para %s', v_p.nombre, to_char(v_p.proxima_fecha, 'DD/MM/YYYY')));
    v_nuevas := v_nuevas + 1;
  end loop;

  -- Alertas del día: una por destinatario y ejecución abierta.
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
      insert into public.mant_alertas (tenant_id, company, bodega_id, destinatario_id, tipo, mensaje, ejecucion_id, fecha)
      values (v_e.tenant_id, v_e.company, v_e.bodega_id, v_dest, v_tipo, v_msg, v_e.id, v_hoy)
      on conflict do nothing;
      get diagnostics v_n = row_count;
      v_alertas := v_alertas + v_n;
    end loop;
  end loop;

  return jsonb_build_object('ejecuciones', v_nuevas, 'alertas', v_alertas, 'hoy', v_hoy);
end;
$$;

-- Recalcula el estado de una ejecución. Si quedó completa, adelanta el plan.
create or replace function public.mant__recalcular(p_ejecucion_id uuid)
returns text
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_e public.mant_ejecuciones%rowtype;
  v_pend int; v_abiertas int; v_resp int;
  v_estado text;
  v_plan public.mant_planes%rowtype;
  v_next date;
  v_hoy date := (now() at time zone 'America/Costa_Rica')::date;
begin
  select * into v_e from public.mant_ejecuciones where id = p_ejecucion_id for update;
  if not found or v_e.estado in ('completada', 'omitida') then return v_e.estado; end if;

  select count(*) filter (where resultado = 'pendiente'),
         count(*) filter (where resultado = 'requiere_trabajo'),
         count(*) filter (where resultado <> 'pendiente')
    into v_pend, v_abiertas, v_resp
    from public.mant_ejecucion_items where ejecucion_id = p_ejecucion_id;

  v_estado := case
    when v_pend = 0 and v_abiertas = 0 then 'completada'
    when v_pend = 0 then 'con_ots'
    when v_resp > 0 then 'en_curso'
    else 'pendiente' end;

  update public.mant_ejecuciones
     set estado = v_estado,
         iniciada_at = coalesce(iniciada_at, case when v_resp > 0 then now() end),
         completada_at = case when v_estado = 'completada' then now() end,
         completada_por = case when v_estado = 'completada' then auth.uid() end
   where id = p_ejecucion_id;

  if v_estado = 'completada' then
    select * into v_plan from public.mant_planes where id = v_e.plan_id for update;
    if v_plan.proxima_fecha = v_e.fecha_programada then
      v_next := v_e.fecha_programada + v_plan.frecuencia_dias;
      while v_next < v_hoy loop v_next := v_next + v_plan.frecuencia_dias; end loop;
      update public.mant_planes set proxima_fecha = v_next where id = v_plan.id;
    end if;
    perform public.mant__registrar(v_e.tenant_id, v_e.company, v_e.bodega_id, 'ejecucion', v_e.id,
      'ejecucion_completada', format('Checklist "%s" completado', v_e.titulo));
    update public.mant_alertas set leida_at = coalesce(leida_at, now())
     where ejecucion_id = v_e.id and leida_at is null;
  end if;

  return v_estado;
end;
$$;

-- ─── RPCs del checklist ──────────────────────────────────────────────────────

-- Responder una línea. 'requiere_trabajo' crea la OT automática.
create or replace function public.mant_responder_item(
  p_item_id uuid,
  p_resultado text,
  p_nota text default null,
  p_foto_path text default null,
  p_prioridad text default 'media'
) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_i public.mant_ejecucion_items%rowtype;
  v_e public.mant_ejecuciones%rowtype;
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_ot uuid;
  v_ot_num text;
  v_estado text;
  v_nombre text;
begin
  select * into v_i from public.mant_ejecucion_items where id = p_item_id for update;
  if not found then raise exception 'La línea no existe.' using errcode = 'no_data_found'; end if;
  select * into v_e from public.mant_ejecuciones where id = v_i.ejecucion_id for update;

  if not public.mant_en_scope(v_e.tenant_id, v_e.company, v_e.bodega_id) then
    raise exception 'No tienes acceso a este checklist.' using errcode = 'insufficient_privilege';
  end if;
  if not (auth.uid() = v_e.asignado_id or auth.uid() = v_e.encargado_id or public.mant_puede_ejecutar()) then
    raise exception 'Solo el asignado, el encargado del área o quien tenga «Ejecutar checklist» puede llenarlo.'
      using errcode = 'insufficient_privilege';
  end if;
  if v_e.estado in ('completada', 'omitida') then
    raise exception 'El checklist ya está cerrado.' using errcode = 'check_violation';
  end if;
  if v_i.resultado in ('requiere_trabajo', 'resuelto') then
    raise exception 'Esta línea ya tiene una OT; se cierra sola cuando la OT se finalice.' using errcode = 'check_violation';
  end if;
  if p_resultado not in ('pendiente', 'ok', 'no_aplica', 'requiere_trabajo') then
    raise exception 'Resultado no válido: %.', p_resultado using errcode = 'check_violation';
  end if;
  if p_prioridad not in ('alta', 'media', 'baja') then
    raise exception 'Prioridad no válida: %.', p_prioridad using errcode = 'check_violation';
  end if;

  if p_resultado = 'requiere_trabajo' then
    if char_length(coalesce(v_nota, '')) < 5 then
      raise exception 'Describí qué hay que trabajar (mínimo 5 caracteres).' using errcode = 'check_violation';
    end if;
    select coalesce(display_name, email) into v_nombre from public.app_perfiles where id = auth.uid();

    insert into public.mant_ots (tenant_id, company, bodega_id, origen, ambito, titulo, descripcion,
                                 zona_id, equipo_id, ejecucion_item_id, prioridad,
                                 solicitante_id, solicitante_nombre, responsables)
    values (v_e.tenant_id, v_e.company, v_e.bodega_id, 'preventivo', v_e.tipo,
            v_i.descripcion || ' — ' || v_e.titulo, v_nota,
            v_e.zona_id, v_e.equipo_id, v_i.id, p_prioridad,
            auth.uid(), v_nombre, array_remove(array[v_e.asignado_id], null))
    returning id, numero_formateado into v_ot, v_ot_num;

    perform public.mant__registrar(v_e.tenant_id, v_e.company, v_e.bodega_id, 'ot', v_ot, 'ot_creada',
      format('%s creada desde el preventivo "%s" (línea: %s)', v_ot_num, v_e.titulo, v_i.descripcion),
      jsonb_build_object('ejecucionId', v_e.id, 'itemId', v_i.id));
    perform public.mant__alertar(v_e.encargado_id, v_e.tenant_id, v_e.company, v_e.bodega_id, 'ot_creada',
      format('%s: "%s" requiere trabajo (%s).', v_ot_num, v_i.descripcion, v_e.titulo), null, v_ot);
    if v_e.asignado_id is distinct from v_e.encargado_id then
      perform public.mant__alertar(v_e.asignado_id, v_e.tenant_id, v_e.company, v_e.bodega_id, 'ot_creada',
        format('%s: "%s" requiere trabajo (%s).', v_ot_num, v_i.descripcion, v_e.titulo), null, v_ot);
    end if;
  end if;

  update public.mant_ejecucion_items
     set resultado = p_resultado,
         nota = v_nota,
         foto_path = coalesce(nullif(btrim(coalesce(p_foto_path, '')), ''), foto_path),
         ot_id = coalesce(v_ot, ot_id),
         respondido_por = case when p_resultado = 'pendiente' then null else auth.uid() end,
         respondido_at = case when p_resultado = 'pendiente' then null else now() end
   where id = p_item_id;

  v_estado := public.mant__recalcular(v_e.id);
  return jsonb_build_object('estado', v_estado, 'otId', v_ot, 'ot', v_ot_num);
end;
$$;

-- Omitir un checklist (no se hizo y no se hará). Adelanta el plan.
create or replace function public.mant_omitir_ejecucion(p_ejecucion_id uuid, p_motivo text)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_e public.mant_ejecuciones%rowtype;
  v_plan public.mant_planes%rowtype;
  v_next date;
  v_hoy date := (now() at time zone 'America/Costa_Rica')::date;
begin
  select * into v_e from public.mant_ejecuciones where id = p_ejecucion_id for update;
  if not found then raise exception 'El checklist no existe.' using errcode = 'no_data_found'; end if;
  if not public.mant_en_scope(v_e.tenant_id, v_e.company, v_e.bodega_id) or not public.mant_puede_gestionar() then
    raise exception 'Solo quien tenga «Gestionar planes» puede omitir un checklist.' using errcode = 'insufficient_privilege';
  end if;
  if v_e.estado not in ('pendiente', 'en_curso') then
    raise exception 'Solo se omite un checklist sin OTs abiertas y sin cerrar.' using errcode = 'check_violation';
  end if;
  if char_length(btrim(coalesce(p_motivo, ''))) < 10 then
    raise exception 'El motivo es obligatorio (mínimo 10 caracteres).' using errcode = 'check_violation';
  end if;

  update public.mant_ejecuciones set estado = 'omitida', completada_at = now(), completada_por = auth.uid()
   where id = v_e.id;
  select * into v_plan from public.mant_planes where id = v_e.plan_id for update;
  if v_plan.proxima_fecha = v_e.fecha_programada then
    v_next := v_e.fecha_programada + v_plan.frecuencia_dias;
    while v_next < v_hoy loop v_next := v_next + v_plan.frecuencia_dias; end loop;
    update public.mant_planes set proxima_fecha = v_next where id = v_plan.id;
  end if;
  update public.mant_alertas set leida_at = coalesce(leida_at, now()) where ejecucion_id = v_e.id and leida_at is null;
  perform public.mant__registrar(v_e.tenant_id, v_e.company, v_e.bodega_id, 'ejecucion', v_e.id,
    'ejecucion_omitida', format('Checklist "%s" omitido', v_e.titulo), jsonb_build_object('motivo', btrim(p_motivo)));
  return jsonb_build_object('estado', 'omitida');
end;
$$;

-- ─── RPCs de OTs ─────────────────────────────────────────────────────────────

create or replace function public.mant_ot_crear(p jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_ot uuid; v_num text; v_nombre text;
  v_ambito text := coalesce(nullif(p ->> 'ambito', ''), 'general');
  v_titulo text := btrim(coalesce(p ->> 'titulo', ''));
begin
  if public.dd_tenant_id() = '' then
    raise exception 'Tu sesión no tiene scope (tenant/compañía/bodega).' using errcode = 'insufficient_privilege';
  end if;
  if not public.ot_puede('crear') then
    raise exception 'No tenés permiso para crear OTs.' using errcode = 'insufficient_privilege';
  end if;
  if char_length(v_titulo) < 3 then
    raise exception 'El título es obligatorio.' using errcode = 'check_violation';
  end if;
  select coalesce(display_name, email) into v_nombre from public.app_perfiles where id = auth.uid();

  insert into public.mant_ots (tenant_id, company, bodega_id, origen, ambito, titulo, descripcion,
                               tipo_problema, lugar, departamento, zona_id, equipo_id, prioridad,
                               solicitante_id, solicitante_nombre)
  values (public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), 'manual', v_ambito, v_titulo,
          nullif(btrim(coalesce(p ->> 'descripcion', '')), ''),
          nullif(p ->> 'tipoProblema', ''), nullif(p ->> 'lugar', ''), nullif(p ->> 'departamento', ''),
          nullif(p ->> 'zonaId', '')::uuid, nullif(p ->> 'equipoId', ''),
          coalesce(nullif(p ->> 'prioridad', ''), 'media'), auth.uid(), v_nombre)
  returning id, numero_formateado into v_ot, v_num;

  perform public.mant__registrar(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), 'ot', v_ot,
    'ot_creada', format('%s creada', v_num));
  return jsonb_build_object('id', v_ot, 'numero', v_num);
end;
$$;

-- Asignar responsables / prioridad (Gestionar OTs).
create or replace function public.mant_ot_asignar(p_ot_id uuid, p_responsables uuid[], p_prioridad text default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_o public.mant_ots%rowtype; v_r uuid;
begin
  select * into v_o from public.mant_ots where id = p_ot_id for update;
  if not found then raise exception 'La OT no existe.' using errcode = 'no_data_found'; end if;
  if not public.mant_en_scope(v_o.tenant_id, v_o.company, v_o.bodega_id) or not public.ot_puede('gestionar') then
    raise exception 'No tenés permiso para gestionar OTs.' using errcode = 'insufficient_privilege';
  end if;
  if v_o.estado in ('finalizada', 'anulada') then
    raise exception 'La OT ya está cerrada.' using errcode = 'check_violation';
  end if;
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

-- Mover de estado. solicitada → en_proceso → en_revision → finalizada; anulada con motivo.
create or replace function public.mant_ot_estado(p_ot_id uuid, p_estado text, p_nota text default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_o public.mant_ots%rowtype;
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_resp boolean;
begin
  select * into v_o from public.mant_ots where id = p_ot_id for update;
  if not found then raise exception 'La OT no existe.' using errcode = 'no_data_found'; end if;
  if not public.mant_en_scope(v_o.tenant_id, v_o.company, v_o.bodega_id) then
    raise exception 'No tienes acceso a esta OT.' using errcode = 'insufficient_privilege';
  end if;
  if v_o.estado in ('finalizada', 'anulada') then
    raise exception 'La OT ya está cerrada.' using errcode = 'check_violation';
  end if;
  v_resp := auth.uid() = any(v_o.responsables);

  if p_estado in ('solicitada', 'en_proceso', 'en_revision') then
    if not (public.ot_puede('gestionar') or v_resp) then
      raise exception 'No tenés permiso para mover esta OT.' using errcode = 'insufficient_privilege';
    end if;
  elsif p_estado = 'finalizada' then
    if not public.ot_puede('finalizar') then
      raise exception 'No tenés permiso para finalizar OTs.' using errcode = 'insufficient_privilege';
    end if;
  elsif p_estado = 'anulada' then
    if not public.ot_puede('eliminar') then
      raise exception 'No tenés permiso para anular OTs.' using errcode = 'insufficient_privilege';
    end if;
    if char_length(coalesce(v_nota, '')) < 10 then
      raise exception 'El motivo de anulación es obligatorio (mínimo 10 caracteres).' using errcode = 'check_violation';
    end if;
    if v_o.ejecucion_item_id is not null then
      raise exception 'Esta OT viene de un checklist preventivo: no se anula, se finaliza cuando el trabajo esté hecho.'
        using errcode = 'check_violation';
    end if;
  else
    raise exception 'Estado no válido: %.', p_estado using errcode = 'check_violation';
  end if;

  update public.mant_ots
     set estado = p_estado,
         iniciada_at = case when p_estado = 'en_proceso' then coalesce(iniciada_at, now()) else iniciada_at end,
         finalizada_at = case when p_estado = 'finalizada' then now() end,
         finalizada_por = case when p_estado = 'finalizada' then auth.uid() end,
         anulada_motivo = case when p_estado = 'anulada' then v_nota end,
         notas = case when v_nota is not null and p_estado <> 'anulada'
                      then concat_ws(E'\n', notas, v_nota) else notas end
   where id = p_ot_id;

  perform public.mant__registrar(v_o.tenant_id, v_o.company, v_o.bodega_id, 'ot', v_o.id, 'ot_' || p_estado,
    format('%s: %s → %s', v_o.numero_formateado, v_o.estado, p_estado), jsonb_build_object('nota', v_nota));
  return jsonb_build_object('estado', p_estado);
end;
$$;

-- OT finalizada → su línea del checklist queda resuelta → recalcula la ejecución.
create or replace function public.mant_ots_cerrar_item() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_ej uuid;
begin
  if new.estado = 'finalizada' and old.estado is distinct from 'finalizada' and new.ejecucion_item_id is not null then
    update public.mant_ejecucion_items
       set resultado = 'resuelto', respondido_at = now(), respondido_por = new.finalizada_por
     where id = new.ejecucion_item_id and resultado = 'requiere_trabajo'
    returning ejecucion_id into v_ej;
    if v_ej is not null then perform public.mant__recalcular(v_ej); end if;
  end if;
  return null;
end;
$$;
drop trigger if exists mant_ots_cerrar_item on public.mant_ots;
create trigger mant_ots_cerrar_item after update of estado on public.mant_ots
  for each row execute function public.mant_ots_cerrar_item();

create or replace function public.mant_alerta_leer(p_alerta_id uuid default null)
returns integer
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_n int;
begin
  update public.mant_alertas set leida_at = now()
   where destinatario_id = auth.uid() and leida_at is null
     and (p_alerta_id is null or id = p_alerta_id);
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;

-- ─── RLS ─────────────────────────────────────────────────────────────────────

alter table public.mant_zonas enable row level security;
alter table public.mant_equipos enable row level security;
alter table public.mant_planes enable row level security;
alter table public.mant_plan_items enable row level security;
alter table public.mant_ejecuciones enable row level security;
alter table public.mant_ejecucion_items enable row level security;
alter table public.mant_ots enable row level security;
alter table public.mant_alertas enable row level security;
alter table public.mant_historial enable row level security;

-- Zonas: ver (permiso o encargado); crear/editar con Gestionar planes. Sin DELETE.
drop policy if exists mant_zonas_select on public.mant_zonas;
create policy mant_zonas_select on public.mant_zonas for select to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id)
         and (public.mant_puede_ver() or encargado_id = auth.uid() or public.ot_puede('ver')));
drop policy if exists mant_zonas_insert on public.mant_zonas;
create policy mant_zonas_insert on public.mant_zonas for insert to authenticated
  with check (public.mant_en_scope(tenant_id, company, bodega_id) and public.mant_puede_gestionar());
drop policy if exists mant_zonas_update on public.mant_zonas;
create policy mant_zonas_update on public.mant_zonas for update to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id) and public.mant_puede_gestionar())
  with check (public.mant_en_scope(tenant_id, company, bodega_id) and public.mant_puede_gestionar());

-- Equipos: solo lectura (los escribe la sincronización desde Firestore).
drop policy if exists mant_equipos_select on public.mant_equipos;
create policy mant_equipos_select on public.mant_equipos for select to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id)
         and (public.mant_puede_ver() or public.ot_puede('ver')));

-- Planes.
drop policy if exists mant_planes_select on public.mant_planes;
create policy mant_planes_select on public.mant_planes for select to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id)
         and (public.mant_puede_ver() or asignado_id = auth.uid() or encargado_id = auth.uid()));
drop policy if exists mant_planes_insert on public.mant_planes;
create policy mant_planes_insert on public.mant_planes for insert to authenticated
  with check (public.mant_en_scope(tenant_id, company, bodega_id) and public.mant_puede_gestionar());
drop policy if exists mant_planes_update on public.mant_planes;
create policy mant_planes_update on public.mant_planes for update to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id) and public.mant_puede_gestionar())
  with check (public.mant_en_scope(tenant_id, company, bodega_id) and public.mant_puede_gestionar());

-- Líneas del plan: heredan del plan.
drop policy if exists mant_plan_items_select on public.mant_plan_items;
create policy mant_plan_items_select on public.mant_plan_items for select to authenticated
  using (exists (select 1 from public.mant_planes p where p.id = plan_id));
drop policy if exists mant_plan_items_insert on public.mant_plan_items;
create policy mant_plan_items_insert on public.mant_plan_items for insert to authenticated
  with check (public.mant_puede_gestionar() and exists (
    select 1 from public.mant_planes p where p.id = plan_id and public.mant_en_scope(p.tenant_id, p.company, p.bodega_id)));
drop policy if exists mant_plan_items_update on public.mant_plan_items;
create policy mant_plan_items_update on public.mant_plan_items for update to authenticated
  using (public.mant_puede_gestionar() and exists (
    select 1 from public.mant_planes p where p.id = plan_id and public.mant_en_scope(p.tenant_id, p.company, p.bodega_id)))
  with check (public.mant_puede_gestionar() and exists (
    select 1 from public.mant_planes p where p.id = plan_id and public.mant_en_scope(p.tenant_id, p.company, p.bodega_id)));

-- Ejecuciones e ítems: solo lectura (se escriben por RPC).
drop policy if exists mant_ejecuciones_select on public.mant_ejecuciones;
create policy mant_ejecuciones_select on public.mant_ejecuciones for select to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id)
         and (public.mant_puede_ver() or asignado_id = auth.uid() or encargado_id = auth.uid()));
drop policy if exists mant_ejecucion_items_select on public.mant_ejecucion_items;
create policy mant_ejecucion_items_select on public.mant_ejecucion_items for select to authenticated
  using (exists (select 1 from public.mant_ejecuciones e where e.id = ejecucion_id));

-- OTs: ver con permiso, o si sos solicitante, responsable o encargado de la zona.
drop policy if exists mant_ots_select on public.mant_ots;
create policy mant_ots_select on public.mant_ots for select to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id)
         and (public.ot_puede('ver')
              or solicitante_id = auth.uid()
              or auth.uid() = any(responsables)
              or exists (select 1 from public.mant_zonas z where z.id = zona_id and z.encargado_id = auth.uid())));

-- Alertas: solo las propias.
drop policy if exists mant_alertas_select on public.mant_alertas;
create policy mant_alertas_select on public.mant_alertas for select to authenticated
  using (destinatario_id = auth.uid());

-- Historial: quien ve el módulo o las OTs.
drop policy if exists mant_historial_select on public.mant_historial;
create policy mant_historial_select on public.mant_historial for select to authenticated
  using (public.mant_en_scope(tenant_id, company, bodega_id) and (public.mant_puede_ver() or public.ot_puede('ver')));

-- Privilegios: lectura + escritura solo donde hay política; nada para anon.
revoke all on public.mant_zonas, public.mant_equipos, public.mant_planes, public.mant_plan_items,
              public.mant_ejecuciones, public.mant_ejecucion_items, public.mant_ots, public.mant_alertas,
              public.mant_historial from anon, authenticated;
grant select on public.mant_zonas, public.mant_equipos, public.mant_planes, public.mant_plan_items,
                public.mant_ejecuciones, public.mant_ejecucion_items, public.mant_ots, public.mant_alertas,
                public.mant_historial to authenticated;
grant insert, update on public.mant_zonas to authenticated;
revoke all on sequence public.mant_ot_seq from anon, authenticated;

-- Funciones internas: nadie las llama desde el cliente.
revoke all on function public.mant__generar(uuid, date) from public, anon, authenticated;
revoke all on function public.mant__recalcular(uuid) from public, anon, authenticated;
revoke all on function public.mant__registrar(text, text, text, text, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.mant__alertar(uuid, text, text, text, text, text, uuid, uuid) from public, anon, authenticated;

-- RPCs públicas (validan permiso adentro).
revoke all on function public.mant_responder_item(uuid, text, text, text, text) from public, anon;
revoke all on function public.mant_omitir_ejecucion(uuid, text) from public, anon;
revoke all on function public.mant_ot_crear(jsonb) from public, anon;
revoke all on function public.mant_ot_asignar(uuid, uuid[], text) from public, anon;
revoke all on function public.mant_ot_estado(uuid, text, text) from public, anon;
revoke all on function public.mant_alerta_leer(uuid) from public, anon;
grant execute on function public.mant_responder_item(uuid, text, text, text, text),
                          public.mant_omitir_ejecucion(uuid, text),
                          public.mant_ot_crear(jsonb),
                          public.mant_ot_asignar(uuid, uuid[], text),
                          public.mant_ot_estado(uuid, text, text),
                          public.mant_alerta_leer(uuid),
                          public.app_puede(text, text[]),
                          public.mant_puede_ver(), public.mant_puede_gestionar(), public.mant_puede_ejecutar(),
                          public.ot_puede(text)
  to authenticated;

-- Tiempo real para alertas, checklists y OTs.
do $$
declare t text;
begin
  foreach t in array array['mant_alertas', 'mant_ejecuciones', 'mant_ejecucion_items', 'mant_ots'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

-- Cron diario 06:00 Costa Rica (12:00 UTC): genera checklists y alertas.
select cron.unschedule(jobid) from cron.job where jobname = 'mant_generar_diario';
select cron.schedule('mant_generar_diario', '0 12 * * *', $$select public.mant__generar()$$);

-- ─── Guardar plan + líneas en una sola operación ─────────────────────────────
-- El checklist se genera al final (si ya está en ventana), con las líneas
-- incluidas. Por eso ya no hay trigger de generación en mant_planes.
drop trigger if exists mant_planes_generar on public.mant_planes;
drop function if exists public.mant_planes_generar();

-- p: { id?, tipo, zonaId?, equipoId?, nombre, descripcion?, frecuenciaDias, diasAviso?,
--      proximaFecha (YYYY-MM-DD), asignadoId?, encargadoId?, activo?, items: [{ id?, descripcion }] }
-- Las líneas que no vienen se desactivan (no se borran). Aplican desde el
-- PRÓXIMO checklist; uno ya abierto conserva sus líneas.
create or replace function public.mant_guardar_plan(p jsonb)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_id uuid := nullif(p ->> 'id', '')::uuid;
  v_old public.mant_planes%rowtype;
  v_item jsonb;
  v_orden int := 0;
  v_keep uuid[] := '{}';
  v_item_id uuid;
  v_gen jsonb;
begin
  if public.dd_tenant_id() = '' or not public.mant_puede_gestionar() then
    raise exception 'No tenés permiso para gestionar planes de mantenimiento.' using errcode = 'insufficient_privilege';
  end if;
  if jsonb_typeof(coalesce(p -> 'items', '[]')) <> 'array'
     or jsonb_array_length(coalesce(p -> 'items', '[]')) = 0 then
    raise exception 'El plan necesita al menos una línea de revisión.' using errcode = 'check_violation';
  end if;

  if v_id is null then
    insert into public.mant_planes (tipo, zona_id, equipo_id, nombre, descripcion, frecuencia_dias, dias_aviso,
                                    proxima_fecha, asignado_id, encargado_id, activo)
    values (p ->> 'tipo', nullif(p ->> 'zonaId', '')::uuid, nullif(p ->> 'equipoId', ''),
            btrim(p ->> 'nombre'), nullif(btrim(coalesce(p ->> 'descripcion', '')), ''),
            (p ->> 'frecuenciaDias')::int, coalesce((p ->> 'diasAviso')::int, 3),
            (p ->> 'proximaFecha')::date, nullif(p ->> 'asignadoId', '')::uuid,
            nullif(p ->> 'encargadoId', '')::uuid, coalesce((p ->> 'activo')::boolean, true))
    returning id into v_id;
  else
    select * into v_old from public.mant_planes where id = v_id for update;
    if not found or not public.mant_en_scope(v_old.tenant_id, v_old.company, v_old.bodega_id) then
      raise exception 'El plan no existe.' using errcode = 'no_data_found';
    end if;
    update public.mant_planes
       set tipo = p ->> 'tipo',
           zona_id = nullif(p ->> 'zonaId', '')::uuid,
           equipo_id = nullif(p ->> 'equipoId', ''),
           nombre = btrim(p ->> 'nombre'),
           descripcion = nullif(btrim(coalesce(p ->> 'descripcion', '')), ''),
           frecuencia_dias = (p ->> 'frecuenciaDias')::int,
           dias_aviso = coalesce((p ->> 'diasAviso')::int, 3),
           proxima_fecha = (p ->> 'proximaFecha')::date,
           asignado_id = nullif(p ->> 'asignadoId', '')::uuid,
           encargado_id = nullif(p ->> 'encargadoId', '')::uuid,
           activo = coalesce((p ->> 'activo')::boolean, true)
     where id = v_id;
  end if;

  for v_item in select * from jsonb_array_elements(p -> 'items') loop
    v_orden := v_orden + 1;
    v_item_id := nullif(v_item ->> 'id', '')::uuid;
    if v_item_id is not null and exists (select 1 from public.mant_plan_items where id = v_item_id and plan_id = v_id) then
      update public.mant_plan_items
         set descripcion = btrim(v_item ->> 'descripcion'), orden = v_orden, activo = true
       where id = v_item_id;
    else
      insert into public.mant_plan_items (plan_id, orden, descripcion)
      values (v_id, v_orden, btrim(v_item ->> 'descripcion'))
      returning id into v_item_id;
    end if;
    v_keep := v_keep || v_item_id;
  end loop;
  update public.mant_plan_items set activo = false where plan_id = v_id and not (id = any(v_keep)) and activo;

  select tenant_id, company, bodega_id into v_old.tenant_id, v_old.company, v_old.bodega_id
    from public.mant_planes where id = v_id;
  perform public.mant__registrar(v_old.tenant_id, v_old.company, v_old.bodega_id, 'plan', v_id,
    case when nullif(p ->> 'id', '') is null then 'plan_creado' else 'plan_editado' end,
    format('Plan "%s" guardado', btrim(p ->> 'nombre')));

  v_gen := public.mant__generar(v_id);
  return jsonb_build_object('id', v_id, 'generado', v_gen);
end;
$$;

revoke all on function public.mant_guardar_plan(jsonb) from public, anon;
grant execute on function public.mant_guardar_plan(jsonb) to authenticated;

-- Los planes y líneas se escriben solo por mant_guardar_plan.
drop policy if exists mant_planes_insert on public.mant_planes;
drop policy if exists mant_planes_update on public.mant_planes;
drop policy if exists mant_plan_items_insert on public.mant_plan_items;
drop policy if exists mant_plan_items_update on public.mant_plan_items;
revoke insert, update on public.mant_planes, public.mant_plan_items from authenticated;

-- ─── Usuarios de la bodega (para asignar asignado / encargado / responsables) ─
-- app_perfiles solo deja leer el perfil propio; esto expone nombre y usuario de
-- los activos de la MISMA bodega a quien usa Mantenimiento u OTs.
create or replace function public.mant_usuarios_bodega()
returns table (id uuid, nombre text, username text)
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select p.id, coalesce(nullif(p.display_name, ''), p.username, p.email) as nombre, p.username
    from public.app_perfiles p
   where p.active
     and p.tenant_id = public.dd_tenant_id()
     and p.company = public.dd_company()
     and (p.bodega_id = public.dd_bodega_id() or public.dd_bodega_id() = any(p.bodega_ids))
     and public.dd_bodega_id() <> ''
     and (public.mant_puede_ver() or public.ot_puede('ver'))
   order by 2;
$$;
revoke all on function public.mant_usuarios_bodega() from public, anon;
grant execute on function public.mant_usuarios_bodega() to authenticated;

-- =============================================================================
-- Inventario de suministros (Supabase)
-- =============================================================================
--
--   SOLICITUD (coordinador, SOL-000123) ──enviar──► ORDEN CONSOLIDADA (admin,
--   OC-000045: suma por artículo; lo que hay en stock se aparta, el resto se
--   compra) ──► LISTA DE COMPRA (compras: completo / incompleto + cantidad,
--   a mano o con foto + IA) ──► RECEPCIÓN (admin valida; parcial = queda
--   pendiente o se cancela lo que falta) ──► ENTREGA a cada coordinador
--   (salida de inventario) ──► CIERRE.
--
-- Alcance: país (tenant_id) + compañía + almacén (bodega_id) de la sesión
-- (dd_tenant_id / dd_company / dd_bodega_id). El maestro de artículos es por
-- país + compañía; existencias, solicitudes y órdenes son por almacén.
--
-- Permisos (app_perfiles.permisos; roles administrativo y dev pasan siempre):
--   suministrosSolicitar  hacer solicitudes
--   suministrosAdmin      maestro, inventario, consolidar, recibir, entregar
--   suministrosCompras    lista de compra y reporte de lo comprado
--
-- Inventario: existencia física = suma de movimientos. Lo "comprometido" de
-- una orden abierta es lo que ya está en bodega para ella (apartado de stock
-- + recibido) y todavía no se entregó; disponible = existencia − comprometido.
--
-- Los clientes solo leen (RLS); todo cambio va por RPC SECURITY DEFINER.
-- =============================================================================

-- ─── Permisos y alcance ──────────────────────────────────────────────────────

create or replace function public.sum_puede(p_accion text) returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case p_accion
    when 'admin' then public.app_puede('suministrosAdmin')
    when 'compras' then public.app_puede('suministrosCompras', array['suministrosAdmin'])
    when 'solicitar' then public.app_puede('suministrosSolicitar', array['suministrosAdmin'])
    when 'ver' then public.app_puede('suministrosSolicitar', array['suministrosAdmin', 'suministrosCompras'])
    else false
  end;
$$;

create or replace function public.sum_en_scope(p_tenant text, p_company text, p_bodega text)
returns boolean language sql stable set search_path to 'public', 'pg_temp' as $$
  select public.dd_tenant_id() <> '' and public.dd_company() <> '' and public.dd_bodega_id() <> ''
     and p_tenant = public.dd_tenant_id() and p_company = public.dd_company()
     and p_bodega = public.dd_bodega_id();
$$;

create or replace function public.sum__exigir(p_accion text) returns void
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if auth.uid() is null or not public.sum_puede(p_accion) then
    raise exception 'No tenés permiso para esta acción de suministros.' using errcode = 'insufficient_privilege';
  end if;
  if public.dd_tenant_id() = '' or public.dd_company() = '' or public.dd_bodega_id() = '' then
    raise exception 'Tu sesión no tiene país, compañía y almacén.' using errcode = 'insufficient_privilege';
  end if;
end;
$$;

-- ─── Tablas ──────────────────────────────────────────────────────────────────

create sequence if not exists public.sum_articulo_seq;
create sequence if not exists public.sum_solicitud_seq;
create sequence if not exists public.sum_orden_seq;

create table if not exists public.sum_articulos (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  company text not null,
  codigo text not null,
  nombre text not null check (char_length(btrim(nombre)) between 2 and 120),
  categoria text not null default 'General',
  unidad text not null default 'Unidad',
  stock_minimo numeric not null default 0 check (stock_minimo >= 0),
  aprobado boolean not null default true,      -- false = lo propuso un coordinador
  activo boolean not null default true,
  propuesto_por uuid references public.app_perfiles(id),
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists sum_articulos_codigo_uk on public.sum_articulos (tenant_id, company, lower(codigo));
create unique index if not exists sum_articulos_nombre_uk on public.sum_articulos (tenant_id, company, lower(btrim(nombre)));

create table if not exists public.sum_existencias (
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  articulo_id uuid not null references public.sum_articulos(id),
  cantidad numeric not null default 0 check (cantidad >= 0),
  updated_at timestamptz not null default now(),
  primary key (tenant_id, company, bodega_id, articulo_id)
);

create table if not exists public.sum_movimientos (
  id uuid primary key default gen_random_uuid(),
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  articulo_id uuid not null references public.sum_articulos(id),
  tipo text not null check (tipo in ('entrada', 'salida', 'ajuste')),
  cantidad numeric not null check (cantidad <> 0),   -- con signo
  saldo numeric not null,
  ref_tipo text check (ref_tipo in ('orden', 'solicitud', 'manual')),
  ref_id uuid,
  motivo text,
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists sum_movimientos_art_idx on public.sum_movimientos (tenant_id, company, bodega_id, articulo_id, created_at desc);

create table if not exists public.sum_ordenes (
  id uuid primary key default gen_random_uuid(),
  numero bigint not null unique default nextval('public.sum_orden_seq'),
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  estado text not null default 'consolidada'
    check (estado in ('consolidada', 'en_compra', 'comprada', 'recibida_parcial', 'recibida', 'cerrada', 'cancelada')),
  nota text,
  creada_por uuid references public.app_perfiles(id),
  comprador_id uuid references public.app_perfiles(id),
  created_at timestamptz not null default now(),
  enviada_compra_at timestamptz,
  comprada_at timestamptz,
  comprada_por uuid,
  compra_foto_path text,
  compra_ocr jsonb,
  primera_recepcion_at timestamptz,
  recibida_at timestamptz,
  cerrada_at timestamptz,
  cancelada_at timestamptz,
  cancelada_motivo text,
  updated_at timestamptz not null default now()
);

create table if not exists public.sum_orden_lineas (
  id uuid primary key default gen_random_uuid(),
  orden_id uuid not null references public.sum_ordenes(id),
  renglon int not null,                         -- número impreso en la lista de compra
  articulo_id uuid not null references public.sum_articulos(id),
  cantidad_solicitada numeric not null check (cantidad_solicitada > 0),
  cantidad_stock numeric not null default 0 check (cantidad_stock >= 0),   -- apartado de inventario
  cantidad_comprar numeric not null default 0 check (cantidad_comprar >= 0),
  compra_estado text not null default 'pendiente' check (compra_estado in ('pendiente', 'completo', 'incompleto', 'no_comprado')),
  cantidad_comprada numeric,
  cantidad_recibida numeric not null default 0 check (cantidad_recibida >= 0),
  cantidad_cancelada numeric not null default 0 check (cantidad_cancelada >= 0),
  cantidad_entregada numeric not null default 0 check (cantidad_entregada >= 0),
  unique (orden_id, articulo_id),
  unique (orden_id, renglon)
);

create table if not exists public.sum_solicitudes (
  id uuid primary key default gen_random_uuid(),
  numero bigint not null unique default nextval('public.sum_solicitud_seq'),
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  solicitante_id uuid not null references public.app_perfiles(id),
  area text,
  nota text,
  estado text not null default 'borrador'
    check (estado in ('borrador', 'enviada', 'consolidada', 'parcial', 'entregada', 'incompleta', 'cancelada')),
  orden_id uuid references public.sum_ordenes(id),
  created_at timestamptz not null default now(),
  enviada_at timestamptz,
  consolidada_at timestamptz,
  entregada_at timestamptz,
  cancelada_at timestamptz,
  cancelada_motivo text,
  updated_at timestamptz not null default now()
);
create index if not exists sum_solicitudes_scope_idx on public.sum_solicitudes (tenant_id, company, bodega_id, estado);
create index if not exists sum_solicitudes_solicitante_idx on public.sum_solicitudes (solicitante_id, created_at desc);

create table if not exists public.sum_solicitud_lineas (
  id uuid primary key default gen_random_uuid(),
  solicitud_id uuid not null references public.sum_solicitudes(id) on delete cascade,
  articulo_id uuid not null references public.sum_articulos(id),
  cantidad numeric not null check (cantidad > 0),
  nota text,
  cantidad_entregada numeric not null default 0 check (cantidad_entregada >= 0),
  cantidad_no_entregada numeric not null default 0 check (cantidad_no_entregada >= 0),
  unique (solicitud_id, articulo_id)
);

create table if not exists public.sum_eventos (
  id bigserial primary key,
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  entidad text not null check (entidad in ('solicitud', 'orden', 'articulo', 'inventario')),
  entidad_id uuid,
  accion text not null,
  detalle text,
  datos jsonb,
  usuario_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists sum_eventos_ent_idx on public.sum_eventos (entidad, entidad_id, created_at);

-- ─── RLS (solo lectura) ──────────────────────────────────────────────────────

alter table public.sum_articulos enable row level security;
alter table public.sum_existencias enable row level security;
alter table public.sum_movimientos enable row level security;
alter table public.sum_ordenes enable row level security;
alter table public.sum_orden_lineas enable row level security;
alter table public.sum_solicitudes enable row level security;
alter table public.sum_solicitud_lineas enable row level security;
alter table public.sum_eventos enable row level security;

drop policy if exists sum_articulos_select on public.sum_articulos;
create policy sum_articulos_select on public.sum_articulos for select to authenticated
  using (tenant_id = public.dd_tenant_id() and company = public.dd_company() and public.sum_puede('ver'));

drop policy if exists sum_existencias_select on public.sum_existencias;
create policy sum_existencias_select on public.sum_existencias for select to authenticated
  using (public.sum_en_scope(tenant_id, company, bodega_id) and public.sum_puede('ver'));

drop policy if exists sum_movimientos_select on public.sum_movimientos;
create policy sum_movimientos_select on public.sum_movimientos for select to authenticated
  using (public.sum_en_scope(tenant_id, company, bodega_id) and public.sum_puede('compras'));

drop policy if exists sum_ordenes_select on public.sum_ordenes;
create policy sum_ordenes_select on public.sum_ordenes for select to authenticated
  using (public.sum_en_scope(tenant_id, company, bodega_id) and public.sum_puede('compras'));

drop policy if exists sum_orden_lineas_select on public.sum_orden_lineas;
create policy sum_orden_lineas_select on public.sum_orden_lineas for select to authenticated
  using (exists (select 1 from public.sum_ordenes o where o.id = orden_id
                 and public.sum_en_scope(o.tenant_id, o.company, o.bodega_id) and public.sum_puede('compras')));

drop policy if exists sum_solicitudes_select on public.sum_solicitudes;
create policy sum_solicitudes_select on public.sum_solicitudes for select to authenticated
  using (public.sum_en_scope(tenant_id, company, bodega_id)
         and (solicitante_id = auth.uid() or public.sum_puede('admin')));

drop policy if exists sum_solicitud_lineas_select on public.sum_solicitud_lineas;
create policy sum_solicitud_lineas_select on public.sum_solicitud_lineas for select to authenticated
  using (exists (select 1 from public.sum_solicitudes s where s.id = solicitud_id
                 and public.sum_en_scope(s.tenant_id, s.company, s.bodega_id)
                 and (s.solicitante_id = auth.uid() or public.sum_puede('admin'))));

drop policy if exists sum_eventos_select on public.sum_eventos;
create policy sum_eventos_select on public.sum_eventos for select to authenticated
  using (public.sum_en_scope(tenant_id, company, bodega_id) and public.sum_puede('compras'));

grant select on public.sum_articulos, public.sum_existencias, public.sum_movimientos, public.sum_ordenes,
  public.sum_orden_lineas, public.sum_solicitudes, public.sum_solicitud_lineas, public.sum_eventos to authenticated;

-- ─── Helpers internos ────────────────────────────────────────────────────────

create or replace function public.sum__evento(p_entidad text, p_id uuid, p_accion text, p_detalle text, p_datos jsonb default null)
returns void language sql security definer set search_path to 'public', 'pg_temp' as $$
  insert into public.sum_eventos (tenant_id, company, bodega_id, entidad, entidad_id, accion, detalle, datos, usuario_id)
  values (public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), p_entidad, p_id, p_accion, p_detalle, p_datos, auth.uid());
$$;

-- Mueve inventario del almacén de la sesión y devuelve el saldo.
create or replace function public.sum__mover(p_articulo uuid, p_tipo text, p_cantidad numeric,
  p_ref_tipo text, p_ref_id uuid, p_motivo text)
returns numeric language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_t text := public.dd_tenant_id(); v_c text := public.dd_company(); v_b text := public.dd_bodega_id();
        v_saldo numeric;
begin
  if p_cantidad = 0 then return null; end if;
  insert into public.sum_existencias (tenant_id, company, bodega_id, articulo_id, cantidad)
  values (v_t, v_c, v_b, p_articulo, 0)
  on conflict do nothing;
  update public.sum_existencias set cantidad = cantidad + p_cantidad, updated_at = now()
   where tenant_id = v_t and company = v_c and bodega_id = v_b and articulo_id = p_articulo
     and cantidad + p_cantidad >= 0
  returning cantidad into v_saldo;
  if v_saldo is null then
    raise exception 'No hay existencia suficiente de "%".',
      (select nombre from public.sum_articulos where id = p_articulo) using errcode = 'check_violation';
  end if;
  insert into public.sum_movimientos (tenant_id, company, bodega_id, articulo_id, tipo, cantidad, saldo,
    ref_tipo, ref_id, motivo, created_by)
  values (v_t, v_c, v_b, p_articulo, p_tipo, p_cantidad, v_saldo, p_ref_tipo, p_ref_id, p_motivo, auth.uid());
  return v_saldo;
end;
$$;

-- Lo que está en bodega apartado para órdenes abiertas y aún no se entregó.
create or replace function public.sum__comprometido(p_t text, p_c text, p_b text, p_articulo uuid)
returns numeric language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(sum(greatest(l.cantidad_stock + l.cantidad_recibida - l.cantidad_entregada, 0)), 0)
    from public.sum_orden_lineas l join public.sum_ordenes o on o.id = l.orden_id
   where o.tenant_id = p_t and o.company = p_c and o.bodega_id = p_b
     and o.estado not in ('cerrada', 'cancelada') and l.articulo_id = p_articulo;
$$;

create or replace function public.sum__disponible(p_t text, p_c text, p_b text, p_articulo uuid)
returns numeric language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select greatest(coalesce((select cantidad from public.sum_existencias
                             where tenant_id = p_t and company = p_c and bodega_id = p_b and articulo_id = p_articulo), 0)
                  - public.sum__comprometido(p_t, p_c, p_b, p_articulo), 0);
$$;

create or replace function public.sum__orden(p_id uuid) returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes;
begin
  select * into v from public.sum_ordenes where id = p_id for update;
  if v.id is null or not public.sum_en_scope(v.tenant_id, v.company, v.bodega_id) then
    raise exception 'La orden no existe en tu almacén.' using errcode = 'no_data_found';
  end if;
  return v;
end;
$$;

-- Recalcula el estado de recepción de una orden.
create or replace function public.sum__orden_estado_recepcion(p_id uuid) returns text
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_pend numeric; v_rec numeric; v_estado text;
begin
  select coalesce(sum(greatest(cantidad_comprar - cantidad_recibida - cantidad_cancelada, 0)), 0),
         coalesce(sum(cantidad_recibida), 0)
    into v_pend, v_rec from public.sum_orden_lineas where orden_id = p_id;
  select estado into v_estado from public.sum_ordenes where id = p_id;
  if v_estado in ('cerrada', 'cancelada') then return v_estado; end if;
  if v_pend = 0 then
    update public.sum_ordenes set estado = 'recibida', recibida_at = coalesce(recibida_at, now()), updated_at = now()
     where id = p_id and estado in ('consolidada', 'en_compra', 'comprada', 'recibida_parcial');
  elsif v_rec > 0 then
    update public.sum_ordenes set estado = 'recibida_parcial', updated_at = now()
     where id = p_id and estado in ('en_compra', 'comprada');
  end if;
  return (select estado from public.sum_ordenes where id = p_id);
end;
$$;

-- ─── Maestro de artículos ────────────────────────────────────────────────────

create or replace function public.sum_articulo_guardar(p jsonb) returns public.sum_articulos
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid; v public.sum_articulos;
        v_codigo text := nullif(btrim(p ->> 'codigo'), '');
begin
  perform public.sum__exigir('admin');
  if v_id is null then
    insert into public.sum_articulos (tenant_id, company, codigo, nombre, categoria, unidad, stock_minimo, created_by)
    values (public.dd_tenant_id(), public.dd_company(),
            coalesce(v_codigo, 'SUM-' || lpad(nextval('public.sum_articulo_seq')::text, 4, '0')),
            btrim(p ->> 'nombre'), coalesce(nullif(btrim(p ->> 'categoria'), ''), 'General'),
            coalesce(nullif(btrim(p ->> 'unidad'), ''), 'Unidad'),
            coalesce((p ->> 'stock_minimo')::numeric, 0), auth.uid())
    returning * into v;
    perform public.sum__evento('articulo', v.id, 'creado', v.nombre);
  else
    update public.sum_articulos set
      -- Al aprobar un artículo propuesto (NUEVO-xxxx) recibe código del maestro.
      codigo = coalesce(v_codigo, case when coalesce((p ->> 'aprobado')::boolean, false) and codigo like 'NUEVO-%'
                                       then 'SUM-' || lpad(nextval('public.sum_articulo_seq')::text, 4, '0')
                                       else codigo end),
      nombre = coalesce(nullif(btrim(p ->> 'nombre'), ''), nombre),
      categoria = coalesce(nullif(btrim(p ->> 'categoria'), ''), categoria),
      unidad = coalesce(nullif(btrim(p ->> 'unidad'), ''), unidad),
      stock_minimo = coalesce((p ->> 'stock_minimo')::numeric, stock_minimo),
      activo = coalesce((p ->> 'activo')::boolean, activo),
      aprobado = coalesce((p ->> 'aprobado')::boolean, aprobado),
      updated_at = now()
     where id = v_id and tenant_id = public.dd_tenant_id() and company = public.dd_company()
    returning * into v;
    if v.id is null then raise exception 'El artículo no existe.' using errcode = 'no_data_found'; end if;
  end if;
  return v;
exception when unique_violation then
  raise exception 'Ya existe un artículo con ese código o nombre.' using errcode = 'unique_violation';
end;
$$;

-- Un coordinador agrega algo que no está en la lista: si ya existe con ese
-- nombre se usa ese; si no, queda como artículo nuevo pendiente de revisar.
create or replace function public.sum_articulo_proponer(p_nombre text, p_unidad text default null, p_categoria text default null)
returns public.sum_articulos
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_articulos;
begin
  perform public.sum__exigir('solicitar');
  if char_length(btrim(coalesce(p_nombre, ''))) < 2 then
    raise exception 'Escribí el nombre del artículo.' using errcode = 'check_violation';
  end if;
  select * into v from public.sum_articulos
   where tenant_id = public.dd_tenant_id() and company = public.dd_company()
     and lower(btrim(nombre)) = lower(btrim(p_nombre));
  if v.id is not null then
    if not v.activo then
      update public.sum_articulos set activo = true, updated_at = now() where id = v.id returning * into v;
    end if;
    return v;
  end if;
  insert into public.sum_articulos (tenant_id, company, codigo, nombre, categoria, unidad, aprobado, propuesto_por, created_by)
  values (public.dd_tenant_id(), public.dd_company(),
          'NUEVO-' || lpad(nextval('public.sum_articulo_seq')::text, 4, '0'),
          btrim(p_nombre), coalesce(nullif(btrim(p_categoria), ''), 'Sin categoría'),
          coalesce(nullif(btrim(p_unidad), ''), 'Unidad'), false, auth.uid(), auth.uid())
  returning * into v;
  perform public.sum__evento('articulo', v.id, 'propuesto', v.nombre);
  return v;
end;
$$;

-- ─── Inventario ──────────────────────────────────────────────────────────────

-- Existencia, comprometido, disponible, consumo y cobertura por artículo.
create or replace function public.sum_inventario() returns table (
  articulo_id uuid, codigo text, nombre text, categoria text, unidad text, stock_minimo numeric,
  aprobado boolean, activo boolean, existencia numeric, comprometido numeric, disponible numeric,
  en_camino numeric, consumo_30 numeric, consumo_90 numeric, cobertura_dias numeric, ultima_salida timestamptz)
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare v_t text := public.dd_tenant_id(); v_c text := public.dd_company(); v_b text := public.dd_bodega_id();
begin
  if not public.sum_puede('ver') then return; end if;
  return query
  with mov as (
    select m.articulo_id,
           -sum(m.cantidad) filter (where m.tipo = 'salida' and m.created_at >= now() - interval '30 days') as c30,
           -sum(m.cantidad) filter (where m.tipo = 'salida' and m.created_at >= now() - interval '90 days') as c90,
           max(m.created_at) filter (where m.tipo = 'salida') as ult
      from public.sum_movimientos m
     where m.tenant_id = v_t and m.company = v_c and m.bodega_id = v_b
     group by m.articulo_id
  ), comp as (
    select l.articulo_id,
           sum(greatest(l.cantidad_stock + l.cantidad_recibida - l.cantidad_entregada, 0)) as comp,
           sum(greatest(l.cantidad_comprar - l.cantidad_recibida - l.cantidad_cancelada, 0)) as camino
      from public.sum_orden_lineas l join public.sum_ordenes o on o.id = l.orden_id
     where o.tenant_id = v_t and o.company = v_c and o.bodega_id = v_b and o.estado not in ('cerrada', 'cancelada')
     group by l.articulo_id
  )
  select a.id, a.codigo, a.nombre, a.categoria, a.unidad, a.stock_minimo, a.aprobado, a.activo,
         coalesce(e.cantidad, 0), coalesce(comp.comp, 0),
         greatest(coalesce(e.cantidad, 0) - coalesce(comp.comp, 0), 0),
         coalesce(comp.camino, 0),
         coalesce(mov.c30, 0), coalesce(mov.c90, 0),
         case when coalesce(mov.c90, 0) > 0
              then round(greatest(coalesce(e.cantidad, 0) - coalesce(comp.comp, 0), 0) / (mov.c90 / 90.0), 1) end,
         mov.ult
    from public.sum_articulos a
    left join public.sum_existencias e on e.articulo_id = a.id and e.tenant_id = v_t and e.company = v_c and e.bodega_id = v_b
    left join mov on mov.articulo_id = a.id
    left join comp on comp.articulo_id = a.id
   where a.tenant_id = v_t and a.company = v_c
   order by a.categoria, a.nombre;
end;
$$;

-- Entrada / salida / ajuste manual (ingreso sin orden, salida por QR, conteo).
create or replace function public.sum_movimiento_manual(p jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_tipo text := p ->> 'tipo'; v_cant numeric := (p ->> 'cantidad')::numeric;
        v_art uuid := (p ->> 'articulo_id')::uuid; v_saldo numeric; v_motivo text := nullif(btrim(p ->> 'motivo'), '');
begin
  perform public.sum__exigir('admin');
  if v_tipo not in ('entrada', 'salida', 'ajuste') then raise exception 'Tipo de movimiento inválido.'; end if;
  if v_cant is null or v_cant = 0 then raise exception 'Indicá la cantidad.'; end if;
  if v_motivo is null then raise exception 'Indicá el motivo del movimiento.'; end if;
  if not exists (select 1 from public.sum_articulos where id = v_art and tenant_id = public.dd_tenant_id() and company = public.dd_company()) then
    raise exception 'El artículo no existe.';
  end if;
  if v_tipo = 'entrada' then v_cant := abs(v_cant); elsif v_tipo = 'salida' then v_cant := -abs(v_cant); end if;
  if v_cant < 0 and -v_cant > public.sum__disponible(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), v_art)
     and v_tipo = 'salida' then
    raise exception 'Esa cantidad está apartada para órdenes abiertas; no hay disponible suficiente.';
  end if;
  v_saldo := public.sum__mover(v_art, v_tipo, v_cant, 'manual', null, v_motivo);
  perform public.sum__evento('inventario', v_art, v_tipo, v_motivo, jsonb_build_object('cantidad', v_cant, 'saldo', v_saldo));
  return jsonb_build_object('saldo', v_saldo);
end;
$$;

-- ─── Solicitudes (coordinadores) ─────────────────────────────────────────────

-- Crea o actualiza un borrador. p = {id?, area, nota, lineas:[{articulo_id, cantidad, nota}]}
create or replace function public.sum_solicitud_guardar(p jsonb) returns public.sum_solicitudes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_id uuid := nullif(p ->> 'id', '')::uuid; v public.sum_solicitudes; l jsonb;
begin
  perform public.sum__exigir('solicitar');
  if v_id is null then
    insert into public.sum_solicitudes (tenant_id, company, bodega_id, solicitante_id, area, nota)
    values (public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(), auth.uid(),
            nullif(btrim(p ->> 'area'), ''), nullif(btrim(p ->> 'nota'), ''))
    returning * into v;
    perform public.sum__evento('solicitud', v.id, 'creada', null);
  else
    select * into v from public.sum_solicitudes where id = v_id for update;
    if v.id is null or v.solicitante_id <> auth.uid() or not public.sum_en_scope(v.tenant_id, v.company, v.bodega_id) then
      raise exception 'La solicitud no existe o no es tuya.' using errcode = 'no_data_found';
    end if;
    if v.estado <> 'borrador' then raise exception 'La solicitud ya fue enviada; no se puede editar.'; end if;
    update public.sum_solicitudes set area = nullif(btrim(p ->> 'area'), ''), nota = nullif(btrim(p ->> 'nota'), ''),
           updated_at = now() where id = v_id returning * into v;
    delete from public.sum_solicitud_lineas where solicitud_id = v_id;
  end if;
  for l in select * from jsonb_array_elements(coalesce(p -> 'lineas', '[]'::jsonb)) loop
    if not exists (select 1 from public.sum_articulos a where a.id = (l ->> 'articulo_id')::uuid
                    and a.tenant_id = v.tenant_id and a.company = v.company and a.activo) then
      raise exception 'Hay un artículo que no existe o está inactivo.';
    end if;
    insert into public.sum_solicitud_lineas (solicitud_id, articulo_id, cantidad, nota)
    values (v.id, (l ->> 'articulo_id')::uuid, (l ->> 'cantidad')::numeric, nullif(btrim(l ->> 'nota'), ''))
    on conflict (solicitud_id, articulo_id) do update
      set cantidad = public.sum_solicitud_lineas.cantidad + excluded.cantidad;
  end loop;
  return v;
end;
$$;

create or replace function public.sum_solicitud_enviar(p_id uuid) returns public.sum_solicitudes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_solicitudes;
begin
  perform public.sum__exigir('solicitar');
  select * into v from public.sum_solicitudes where id = p_id for update;
  if v.id is null or v.solicitante_id <> auth.uid() or not public.sum_en_scope(v.tenant_id, v.company, v.bodega_id) then
    raise exception 'La solicitud no existe o no es tuya.' using errcode = 'no_data_found';
  end if;
  if v.estado <> 'borrador' then raise exception 'La solicitud ya fue enviada.'; end if;
  if not exists (select 1 from public.sum_solicitud_lineas where solicitud_id = p_id) then
    raise exception 'Agregá al menos un artículo antes de enviar.';
  end if;
  update public.sum_solicitudes set estado = 'enviada', enviada_at = now(), updated_at = now()
   where id = p_id returning * into v;
  perform public.sum__evento('solicitud', p_id, 'enviada', null);
  return v;
end;
$$;

-- El solicitante cancela su borrador o enviada; el admin, cualquiera sin consolidar.
create or replace function public.sum_solicitud_cancelar(p_id uuid, p_motivo text default null) returns public.sum_solicitudes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_solicitudes;
begin
  perform public.sum__exigir('solicitar');
  select * into v from public.sum_solicitudes where id = p_id for update;
  if v.id is null or not public.sum_en_scope(v.tenant_id, v.company, v.bodega_id)
     or (v.solicitante_id <> auth.uid() and not public.sum_puede('admin')) then
    raise exception 'La solicitud no existe.' using errcode = 'no_data_found';
  end if;
  if v.estado not in ('borrador', 'enviada') then
    raise exception 'La solicitud ya está en una orden; cancelala desde la orden.';
  end if;
  update public.sum_solicitudes set estado = 'cancelada', cancelada_at = now(),
         cancelada_motivo = nullif(btrim(p_motivo), ''), updated_at = now()
   where id = p_id returning * into v;
  perform public.sum__evento('solicitud', p_id, 'cancelada', p_motivo);
  return v;
end;
$$;

-- ─── Orden consolidada (admin) ───────────────────────────────────────────────

-- Junta solicitudes enviadas (todas si p_solicitudes es null). Por artículo
-- suma lo pedido, aparta lo disponible en inventario y el resto va a compra.
create or replace function public.sum_orden_crear(p_solicitudes uuid[] default null, p_nota text default null)
returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_t text := public.dd_tenant_id(); v_c text := public.dd_company(); v_b text := public.dd_bodega_id();
        v public.sum_ordenes; r record; v_n int := 0; v_disp numeric; v_stock numeric; v_ids uuid[];
begin
  perform public.sum__exigir('admin');
  perform 1 from public.sum_solicitudes s
   where s.tenant_id = v_t and s.company = v_c and s.bodega_id = v_b and s.estado = 'enviada'
     and (p_solicitudes is null or s.id = any(p_solicitudes))
  for update;
  select array_agg(s.id order by s.enviada_at) into v_ids
    from public.sum_solicitudes s
   where s.tenant_id = v_t and s.company = v_c and s.bodega_id = v_b and s.estado = 'enviada'
     and (p_solicitudes is null or s.id = any(p_solicitudes));
  if v_ids is null then raise exception 'No hay solicitudes enviadas para consolidar.'; end if;

  insert into public.sum_ordenes (tenant_id, company, bodega_id, creada_por, nota)
  values (v_t, v_c, v_b, auth.uid(), nullif(btrim(p_nota), '')) returning * into v;

  for r in
    select l.articulo_id, sum(l.cantidad) as total
      from public.sum_solicitud_lineas l join public.sum_articulos a on a.id = l.articulo_id
     where l.solicitud_id = any(v_ids)
     group by l.articulo_id, a.categoria, a.nombre
     order by a.categoria, a.nombre
  loop
    v_n := v_n + 1;
    v_disp := public.sum__disponible(v_t, v_c, v_b, r.articulo_id);
    v_stock := least(r.total, v_disp);
    insert into public.sum_orden_lineas (orden_id, renglon, articulo_id, cantidad_solicitada, cantidad_stock, cantidad_comprar)
    values (v.id, v_n, r.articulo_id, r.total, v_stock, r.total - v_stock);
  end loop;

  update public.sum_solicitudes set estado = 'consolidada', orden_id = v.id, consolidada_at = now(), updated_at = now()
   where id = any(v_ids);
  perform public.sum__evento('orden', v.id, 'consolidada', format('%s solicitudes', array_length(v_ids, 1)),
    jsonb_build_object('solicitudes', to_jsonb(v_ids)));
  return v;
end;
$$;

-- Ajusta cuánto se compra de un renglón antes de enviar a compras.
create or replace function public.sum_orden_linea_ajustar(p_linea uuid, p_comprar numeric) returns public.sum_orden_lineas
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_l public.sum_orden_lineas; v_o public.sum_ordenes;
begin
  perform public.sum__exigir('admin');
  select * into v_l from public.sum_orden_lineas where id = p_linea;
  if v_l.id is null then raise exception 'El renglón no existe.'; end if;
  v_o := public.sum__orden(v_l.orden_id);
  if v_o.estado <> 'consolidada' then raise exception 'La orden ya se envió a compras.'; end if;
  if p_comprar is null or p_comprar < 0 then raise exception 'Cantidad inválida.'; end if;
  update public.sum_orden_lineas set cantidad_comprar = p_comprar where id = p_linea returning * into v_l;
  perform public.sum__evento('orden', v_o.id, 'renglon_ajustado',
    format('Renglón %s: comprar %s', v_l.renglon, p_comprar));
  return v_l;
end;
$$;

create or replace function public.sum_orden_enviar_compra(p_id uuid, p_comprador uuid default null)
returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes;
begin
  perform public.sum__exigir('admin');
  v := public.sum__orden(p_id);
  if v.estado <> 'consolidada' then raise exception 'La orden ya se envió a compras.'; end if;
  if not exists (select 1 from public.sum_orden_lineas where orden_id = p_id and cantidad_comprar > 0) then
    -- Todo sale de inventario: no hay nada que comprar.
    update public.sum_ordenes set estado = 'recibida', recibida_at = now(), updated_at = now()
     where id = p_id returning * into v;
    perform public.sum__evento('orden', p_id, 'sin_compra', 'Todo se cubre con inventario');
    return v;
  end if;
  update public.sum_ordenes set estado = 'en_compra', enviada_compra_at = now(), comprador_id = p_comprador, updated_at = now()
   where id = p_id returning * into v;
  perform public.sum__evento('orden', p_id, 'enviada_compra', null);
  return v;
end;
$$;

-- Compras reporta lo que compró (a mano o confirmando la lectura de la foto).
-- p = {lineas:[{id, estado: completo|incompleto|no_comprado, cantidad}], foto_path, ocr}
create or replace function public.sum_compra_reportar(p_id uuid, p jsonb) returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes; l jsonb; v_estado text; v_cant numeric; v_ln public.sum_orden_lineas;
begin
  perform public.sum__exigir('compras');
  v := public.sum__orden(p_id);
  if v.estado not in ('en_compra', 'comprada', 'recibida_parcial') then
    raise exception 'La orden no está en compra.';
  end if;
  for l in select * from jsonb_array_elements(coalesce(p -> 'lineas', '[]'::jsonb)) loop
    select * into v_ln from public.sum_orden_lineas where id = (l ->> 'id')::uuid and orden_id = p_id;
    if v_ln.id is null then raise exception 'Un renglón no es de esta orden.'; end if;
    v_estado := l ->> 'estado';
    if v_estado not in ('completo', 'incompleto', 'no_comprado', 'pendiente') then raise exception 'Estado de compra inválido.'; end if;
    v_cant := case v_estado when 'completo' then coalesce((l ->> 'cantidad')::numeric, v_ln.cantidad_comprar)
                            when 'no_comprado' then 0
                            when 'pendiente' then null
                            else (l ->> 'cantidad')::numeric end;
    if v_estado = 'incompleto' and (v_cant is null or v_cant < 0) then
      raise exception 'Renglón %: indicá cuánto se compró.', v_ln.renglon;
    end if;
    update public.sum_orden_lineas set compra_estado = v_estado, cantidad_comprada = v_cant where id = v_ln.id;
  end loop;
  update public.sum_ordenes set
    estado = case when estado = 'en_compra' then 'comprada' else estado end,
    comprada_at = coalesce(comprada_at, now()), comprada_por = auth.uid(),
    compra_foto_path = coalesce(nullif(p ->> 'foto_path', ''), compra_foto_path),
    compra_ocr = coalesce(p -> 'ocr', compra_ocr), updated_at = now()
   where id = p_id returning * into v;
  perform public.sum__evento('orden', p_id, 'compra_reportada',
    case when p ? 'ocr' then 'Con lectura de foto' else 'Manual' end);
  return v;
end;
$$;

-- El admin valida lo que llegó (puede ser parcial). Entra a inventario.
-- p = {lineas:[{id, cantidad}], nota}
create or replace function public.sum_recepcion_registrar(p_id uuid, p jsonb) returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes; l jsonb; v_ln public.sum_orden_lineas; v_cant numeric; v_total numeric := 0;
begin
  perform public.sum__exigir('admin');
  v := public.sum__orden(p_id);
  if v.estado not in ('en_compra', 'comprada', 'recibida_parcial') then
    raise exception 'La orden no tiene compras pendientes de recibir.';
  end if;
  for l in select * from jsonb_array_elements(coalesce(p -> 'lineas', '[]'::jsonb)) loop
    v_cant := coalesce((l ->> 'cantidad')::numeric, 0);
    continue when v_cant = 0;
    if v_cant < 0 then raise exception 'Cantidad recibida inválida.'; end if;
    select * into v_ln from public.sum_orden_lineas where id = (l ->> 'id')::uuid and orden_id = p_id for update;
    if v_ln.id is null then raise exception 'Un renglón no es de esta orden.'; end if;
    update public.sum_orden_lineas set cantidad_recibida = cantidad_recibida + v_cant where id = v_ln.id;
    perform public.sum__mover(v_ln.articulo_id, 'entrada', v_cant, 'orden', p_id,
      format('Recepción OC-%s renglón %s', lpad(v.numero::text, 6, '0'), v_ln.renglon));
    v_total := v_total + v_cant;
  end loop;
  if v_total = 0 then raise exception 'Indicá al menos una cantidad recibida.'; end if;
  update public.sum_ordenes set primera_recepcion_at = coalesce(primera_recepcion_at, now()), updated_at = now() where id = p_id;
  perform public.sum__evento('orden', p_id, 'recepcion', nullif(btrim(p ->> 'nota'), ''), p -> 'lineas');
  perform public.sum__orden_estado_recepcion(p_id);
  return (select o from public.sum_ordenes o where o.id = p_id);
end;
$$;

-- Deja de esperar lo que falta por recibir (todos los renglones o algunos).
create or replace function public.sum_orden_cancelar_pendiente(p_id uuid, p_lineas uuid[] default null, p_motivo text default null)
returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes;
begin
  perform public.sum__exigir('admin');
  v := public.sum__orden(p_id);
  if v.estado in ('cerrada', 'cancelada') then raise exception 'La orden ya está cerrada.'; end if;
  update public.sum_orden_lineas
     set cantidad_cancelada = greatest(cantidad_comprar - cantidad_recibida, 0)
   where orden_id = p_id and (p_lineas is null or id = any(p_lineas));
  perform public.sum__evento('orden', p_id, 'pendiente_cancelado', nullif(btrim(p_motivo), ''));
  perform public.sum__orden_estado_recepcion(p_id);
  return (select o from public.sum_ordenes o where o.id = p_id);
end;
$$;

-- Anula la orden completa: solo si no se recibió ni entregó nada. Las
-- solicitudes vuelven a "enviada" para otra consolidación (o se cancelan).
create or replace function public.sum_orden_anular(p_id uuid, p_motivo text, p_cancelar_solicitudes boolean default false)
returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes;
begin
  perform public.sum__exigir('admin');
  v := public.sum__orden(p_id);
  if v.estado in ('cerrada', 'cancelada') then raise exception 'La orden ya está cerrada.'; end if;
  if char_length(btrim(coalesce(p_motivo, ''))) < 3 then raise exception 'Indicá el motivo.'; end if;
  if exists (select 1 from public.sum_orden_lineas where orden_id = p_id and (cantidad_recibida > 0 or cantidad_entregada > 0)) then
    raise exception 'La orden ya tiene recepciones o entregas: cancelá lo pendiente y cerrala.';
  end if;
  update public.sum_ordenes set estado = 'cancelada', cancelada_at = now(), cancelada_motivo = btrim(p_motivo), updated_at = now()
   where id = p_id returning * into v;
  if p_cancelar_solicitudes then
    update public.sum_solicitudes set estado = 'cancelada', cancelada_at = now(), cancelada_motivo = 'Orden anulada: ' || btrim(p_motivo),
           updated_at = now() where orden_id = p_id;
  else
    update public.sum_solicitudes set estado = 'enviada', orden_id = null, consolidada_at = null, updated_at = now()
     where orden_id = p_id;
  end if;
  perform public.sum__evento('orden', p_id, 'anulada', p_motivo);
  return v;
end;
$$;

-- ─── Entregas ────────────────────────────────────────────────────────────────

-- Reparto sugerido: lo que hay en bodega para la orden se reparte por orden de
-- envío de las solicitudes (primero en enviar, primero en recibir).
create or replace function public.sum_orden_reparto(p_id uuid) returns table (
  solicitud_id uuid, solicitud_numero bigint, solicitante_id uuid, solicitante text, numero_ficha text, area text,
  linea_id uuid, articulo_id uuid, codigo text, nombre text, unidad text,
  cantidad numeric, entregada numeric, pendiente numeric, sugerido numeric)
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if not public.sum_puede('admin') then return; end if;
  if not exists (select 1 from public.sum_ordenes o where o.id = p_id and public.sum_en_scope(o.tenant_id, o.company, o.bodega_id)) then
    return;
  end if;
  return query
  with lin as (
    select s.id as sid, s.numero, s.solicitante_id, s.area, s.enviada_at, sl.id as lid, sl.articulo_id,
           sl.cantidad, sl.cantidad_entregada,
           greatest(sl.cantidad - sl.cantidad_entregada - sl.cantidad_no_entregada, 0) as pend
      from public.sum_solicitudes s join public.sum_solicitud_lineas sl on sl.solicitud_id = s.id
     where s.orden_id = p_id
  ), pool as (
    select ol.articulo_id,
           least(greatest(ol.cantidad_stock + ol.cantidad_recibida - ol.cantidad_entregada, 0),
                 coalesce(e.cantidad, 0)) as pool
      from public.sum_orden_lineas ol
      join public.sum_ordenes o on o.id = ol.orden_id
      left join public.sum_existencias e on e.articulo_id = ol.articulo_id and e.tenant_id = o.tenant_id
            and e.company = o.company and e.bodega_id = o.bodega_id
     where ol.orden_id = p_id
  ), acum as (
    select lin.*, pool.pool,
           coalesce(sum(lin.pend) over (partition by lin.articulo_id order by lin.enviada_at, lin.numero
                    rows between unbounded preceding and 1 preceding), 0) as antes
      from lin join pool on pool.articulo_id = lin.articulo_id
  )
  select a.sid, a.numero, a.solicitante_id,
         coalesce(nullif(p.display_name, ''), p.username, p.email), p.numero_ficha, a.area,
         a.lid, a.articulo_id, ar.codigo, ar.nombre, ar.unidad,
         a.cantidad, a.cantidad_entregada, a.pend,
         greatest(least(a.pend, a.pool - a.antes), 0)
    from acum a
    join public.sum_articulos ar on ar.id = a.articulo_id
    left join public.app_perfiles p on p.id = a.solicitante_id
   order by a.numero, ar.categoria, ar.nombre;
end;
$$;

-- Registra entregas. p = {lineas:[{linea_id, cantidad}], nota}. Sale del inventario.
create or replace function public.sum_entregar(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes; l jsonb; v_sl public.sum_solicitud_lineas; v_ol public.sum_orden_lineas;
        v_cant numeric; v_s public.sum_solicitudes; v_n int := 0; v_sid uuid;
begin
  perform public.sum__exigir('admin');
  v := public.sum__orden(p_id);
  if v.estado in ('cerrada', 'cancelada') then raise exception 'La orden ya está cerrada.'; end if;
  for l in select * from jsonb_array_elements(coalesce(p -> 'lineas', '[]'::jsonb)) loop
    v_cant := coalesce((l ->> 'cantidad')::numeric, 0);
    continue when v_cant = 0;
    if v_cant < 0 then raise exception 'Cantidad inválida.'; end if;
    select sl.* into v_sl from public.sum_solicitud_lineas sl join public.sum_solicitudes s on s.id = sl.solicitud_id
     where sl.id = (l ->> 'linea_id')::uuid and s.orden_id = p_id for update of sl;
    if v_sl.id is null then raise exception 'Una línea no pertenece a esta orden.'; end if;
    if v_cant > v_sl.cantidad - v_sl.cantidad_entregada - v_sl.cantidad_no_entregada then
      raise exception 'Se intenta entregar más de lo pedido.';
    end if;
    select * into v_ol from public.sum_orden_lineas where orden_id = p_id and articulo_id = v_sl.articulo_id for update;
    if v_cant > v_ol.cantidad_stock + v_ol.cantidad_recibida - v_ol.cantidad_entregada then
      raise exception 'Renglón %: no hay suficiente recibido/apartado para entregar esa cantidad.', v_ol.renglon;
    end if;
    update public.sum_orden_lineas set cantidad_entregada = cantidad_entregada + v_cant where id = v_ol.id;
    update public.sum_solicitud_lineas set cantidad_entregada = cantidad_entregada + v_cant where id = v_sl.id;
    perform public.sum__mover(v_sl.articulo_id, 'salida', -v_cant, 'solicitud', v_sl.solicitud_id,
      format('Entrega SOL-%s', lpad((select numero from public.sum_solicitudes where id = v_sl.solicitud_id)::text, 6, '0')));
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then raise exception 'Indicá al menos una cantidad a entregar.'; end if;

  -- Estado de cada solicitud tocada.
  for v_sid in select distinct s.id from public.sum_solicitudes s where s.orden_id = p_id and s.estado in ('consolidada', 'parcial') loop
    update public.sum_solicitudes s set
      estado = case when not exists (select 1 from public.sum_solicitud_lineas x where x.solicitud_id = s.id
                                       and x.cantidad_entregada + x.cantidad_no_entregada < x.cantidad)
                    then 'entregada'
                    when exists (select 1 from public.sum_solicitud_lineas x where x.solicitud_id = s.id and x.cantidad_entregada > 0)
                    then 'parcial' else s.estado end,
      entregada_at = case when not exists (select 1 from public.sum_solicitud_lineas x where x.solicitud_id = s.id
                                             and x.cantidad_entregada + x.cantidad_no_entregada < x.cantidad)
                          then now() else s.entregada_at end,
      updated_at = now()
     where s.id = v_sid;
  end loop;
  perform public.sum__evento('orden', p_id, 'entrega', nullif(btrim(p ->> 'nota'), ''), p -> 'lineas');
  return jsonb_build_object('ok', true, 'lineas', v_n);
end;
$$;

-- Cierra la orden: lo que no se entregó queda como "no entregado".
create or replace function public.sum_orden_cerrar(p_id uuid, p_nota text default null) returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes;
begin
  perform public.sum__exigir('admin');
  v := public.sum__orden(p_id);
  if v.estado in ('cerrada', 'cancelada') then raise exception 'La orden ya está cerrada.'; end if;
  if exists (select 1 from public.sum_orden_lineas
              where orden_id = p_id and cantidad_comprar - cantidad_recibida - cantidad_cancelada > 0) then
    raise exception 'Todavía hay compras por recibir: registrá la recepción o cancelá lo pendiente.';
  end if;
  update public.sum_solicitud_lineas sl
     set cantidad_no_entregada = greatest(sl.cantidad - sl.cantidad_entregada, 0)
    from public.sum_solicitudes s
   where s.id = sl.solicitud_id and s.orden_id = p_id;
  update public.sum_solicitudes s set
    estado = case when exists (select 1 from public.sum_solicitud_lineas x where x.solicitud_id = s.id and x.cantidad_no_entregada > 0)
                  then 'incompleta' else 'entregada' end,
    entregada_at = coalesce(s.entregada_at, now()), updated_at = now()
   where s.orden_id = p_id and s.estado in ('consolidada', 'parcial', 'entregada');
  update public.sum_ordenes set estado = 'cerrada', cerrada_at = now(), updated_at = now()
   where id = p_id returning * into v;
  perform public.sum__evento('orden', p_id, 'cerrada', nullif(btrim(p_nota), ''));
  return v;
end;
$$;

-- ─── Reportes ────────────────────────────────────────────────────────────────

-- Tiempos por etapa (horas), artículos con más faltantes, consumo por área y
-- órdenes atrasadas, para el almacén de la sesión.
create or replace function public.sum_reporte(p_desde date default (current_date - 90), p_hasta date default current_date)
returns jsonb language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare v_t text := public.dd_tenant_id(); v_c text := public.dd_company(); v_b text := public.dd_bodega_id();
        v_ini timestamptz := p_desde::timestamptz; v_fin timestamptz := (p_hasta + 1)::timestamptz;
begin
  if not public.sum_puede('compras') then return null; end if;
  return jsonb_build_object(
    'tiempos', (
      select jsonb_build_object(
        'envio_a_consolidacion', round(avg(extract(epoch from s.consolidada_at - s.enviada_at) / 3600)::numeric, 1),
        'consolidacion_a_compra', round(avg(extract(epoch from o.enviada_compra_at - o.created_at) / 3600)::numeric, 1),
        'compra_a_reporte', round(avg(extract(epoch from o.comprada_at - o.enviada_compra_at) / 3600)::numeric, 1),
        'compra_a_recepcion', round(avg(extract(epoch from o.recibida_at - o.enviada_compra_at) / 3600)::numeric, 1),
        'envio_a_entrega', round(avg(extract(epoch from s.entregada_at - s.enviada_at) / 3600)::numeric, 1),
        'solicitudes', count(distinct s.id),
        'ordenes', count(distinct o.id))
        from public.sum_solicitudes s left join public.sum_ordenes o on o.id = s.orden_id
       where s.tenant_id = v_t and s.company = v_c and s.bodega_id = v_b
         and s.enviada_at >= v_ini and s.enviada_at < v_fin),
    'faltantes', coalesce((
      select jsonb_agg(x order by x.faltante desc) from (
        select a.codigo, a.nombre, a.unidad,
               sum(l.cantidad_comprar) as pedido_compra,
               sum(least(coalesce(l.cantidad_comprada, l.cantidad_recibida), l.cantidad_comprar)) as comprado,
               sum(greatest(l.cantidad_comprar - l.cantidad_recibida, 0)) as faltante,
               count(*) filter (where l.compra_estado in ('incompleto', 'no_comprado') or l.cantidad_cancelada > 0) as veces_en_falla,
               count(*) as veces_pedido
          from public.sum_orden_lineas l join public.sum_ordenes o on o.id = l.orden_id
          join public.sum_articulos a on a.id = l.articulo_id
         where o.tenant_id = v_t and o.company = v_c and o.bodega_id = v_b
           and o.created_at >= v_ini and o.created_at < v_fin and l.cantidad_comprar > 0
         group by a.codigo, a.nombre, a.unidad
        having sum(greatest(l.cantidad_comprar - l.cantidad_recibida, 0)) > 0
            or count(*) filter (where l.compra_estado in ('incompleto', 'no_comprado')) > 0
         limit 20) x), '[]'::jsonb),
    'cumplimiento', (
      select jsonb_build_object(
        'lineas', count(*),
        'completas', count(*) filter (where l.cantidad_recibida >= l.cantidad_comprar),
        'porcentaje', round(100.0 * count(*) filter (where l.cantidad_recibida >= l.cantidad_comprar) / nullif(count(*), 0), 1))
        from public.sum_orden_lineas l join public.sum_ordenes o on o.id = l.orden_id
       where o.tenant_id = v_t and o.company = v_c and o.bodega_id = v_b and o.estado in ('recibida', 'cerrada')
         and o.created_at >= v_ini and o.created_at < v_fin and l.cantidad_comprar > 0),
    'por_area', coalesce((
      select jsonb_agg(x order by x.solicitudes desc) from (
        select coalesce(s.area, 'Sin área') as area, count(distinct s.id) as solicitudes,
               sum(sl.cantidad) as unidades_pedidas, sum(sl.cantidad_entregada) as unidades_entregadas
          from public.sum_solicitudes s join public.sum_solicitud_lineas sl on sl.solicitud_id = s.id
         where s.tenant_id = v_t and s.company = v_c and s.bodega_id = v_b and s.estado <> 'cancelada'
           and s.created_at >= v_ini and s.created_at < v_fin
         group by 1) x), '[]'::jsonb),
    'abiertas', coalesce((
      select jsonb_agg(x order by x.horas desc) from (
        select 'SOL-' || lpad(s.numero::text, 6, '0') as numero, 'solicitud' as tipo, s.estado,
               round(extract(epoch from now() - coalesce(s.consolidada_at, s.enviada_at)) / 3600) as horas
          from public.sum_solicitudes s
         where s.tenant_id = v_t and s.company = v_c and s.bodega_id = v_b and s.estado in ('enviada', 'consolidada', 'parcial')
        union all
        select 'OC-' || lpad(o.numero::text, 6, '0'), 'orden', o.estado,
               round(extract(epoch from now() - coalesce(o.comprada_at, o.enviada_compra_at, o.created_at)) / 3600)
          from public.sum_ordenes o
         where o.tenant_id = v_t and o.company = v_c and o.bodega_id = v_b and o.estado not in ('cerrada', 'cancelada')
      ) x), '[]'::jsonb)
  );
end;
$$;

-- ─── Lecturas para las pantallas ─────────────────────────────────────────────

-- Solicitudes con solicitante (nombre y ficha) y sus líneas. El coordinador ve
-- las suyas; el admin, las de todo el almacén.
create or replace function public.sum_solicitudes_listar(p_estados text[] default null, p_limit int default 200,
  p_numero bigint default null)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
    select s.*, 'SOL-' || lpad(s.numero::text, 6, '0') as numero_formateado,
           coalesce(nullif(p.display_name, ''), p.username, p.email) as solicitante, p.numero_ficha,
           'OC-' || lpad(o.numero::text, 6, '0') as orden_numero,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', l.id, 'articulo_id', l.articulo_id, 'codigo', a.codigo, 'nombre', a.nombre,
                     'categoria', a.categoria, 'unidad', a.unidad, 'aprobado', a.aprobado,
                     'cantidad', l.cantidad, 'nota', l.nota, 'cantidad_entregada', l.cantidad_entregada,
                     'cantidad_no_entregada', l.cantidad_no_entregada) order by a.categoria, a.nombre), '[]'::jsonb)
              from public.sum_solicitud_lineas l join public.sum_articulos a on a.id = l.articulo_id
             where l.solicitud_id = s.id) as lineas
      from public.sum_solicitudes s
      left join public.app_perfiles p on p.id = s.solicitante_id
      left join public.sum_ordenes o on o.id = s.orden_id
     where public.sum_en_scope(s.tenant_id, s.company, s.bodega_id)
       and (s.solicitante_id = auth.uid() or public.sum_puede('admin'))
       and (p_estados is null or s.estado = any(p_estados))
       and (p_numero is null or s.numero = p_numero)
     order by s.created_at desc
     limit greatest(least(coalesce(p_limit, 200), 500), 1)
  ) x;
$$;

-- Órdenes con renglones (artículo, cantidades) y las solicitudes que agrupan.
create or replace function public.sum_ordenes_listar(p_abiertas boolean default true, p_limit int default 100,
  p_numero bigint default null)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
    select o.*, 'OC-' || lpad(o.numero::text, 6, '0') as numero_formateado,
           coalesce(nullif(pc.display_name, ''), pc.username) as creada_por_nombre,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', l.id, 'renglon', l.renglon, 'articulo_id', l.articulo_id, 'codigo', a.codigo,
                     'nombre', a.nombre, 'categoria', a.categoria, 'unidad', a.unidad, 'aprobado', a.aprobado,
                     'cantidad_solicitada', l.cantidad_solicitada, 'cantidad_stock', l.cantidad_stock,
                     'cantidad_comprar', l.cantidad_comprar, 'compra_estado', l.compra_estado,
                     'cantidad_comprada', l.cantidad_comprada, 'cantidad_recibida', l.cantidad_recibida,
                     'cantidad_cancelada', l.cantidad_cancelada, 'cantidad_entregada', l.cantidad_entregada)
                     order by l.renglon), '[]'::jsonb)
              from public.sum_orden_lineas l join public.sum_articulos a on a.id = l.articulo_id
             where l.orden_id = o.id) as lineas,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', s.id, 'numero', s.numero, 'numero_formateado', 'SOL-' || lpad(s.numero::text, 6, '0'),
                     'estado', s.estado, 'area', s.area, 'enviada_at', s.enviada_at,
                     'solicitante', coalesce(nullif(p.display_name, ''), p.username), 'numero_ficha', p.numero_ficha)
                     order by s.enviada_at), '[]'::jsonb)
              from public.sum_solicitudes s left join public.app_perfiles p on p.id = s.solicitante_id
             where s.orden_id = o.id) as solicitudes
      from public.sum_ordenes o
      left join public.app_perfiles pc on pc.id = o.creada_por
     where public.sum_en_scope(o.tenant_id, o.company, o.bodega_id) and public.sum_puede('compras')
       and (p_numero is not null or not p_abiertas or o.estado not in ('cerrada', 'cancelada'))
       and (p_numero is null or o.numero = p_numero)
     order by o.created_at desc
     limit greatest(least(coalesce(p_limit, 100), 300), 1)
  ) x;
$$;

-- ─── Grants ──────────────────────────────────────────────────────────────────

grant execute on function public.sum_solicitudes_listar(text[], int, bigint) to authenticated;
grant execute on function public.sum_ordenes_listar(boolean, int, bigint) to authenticated;

revoke all on function public.sum__exigir(text) from public, anon, authenticated;
revoke all on function public.sum__evento(text, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.sum__mover(uuid, text, numeric, text, uuid, text) from public, anon, authenticated;
revoke all on function public.sum__comprometido(text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.sum__disponible(text, text, text, uuid) from public, anon, authenticated;
revoke all on function public.sum__orden(uuid) from public, anon, authenticated;
revoke all on function public.sum__orden_estado_recepcion(uuid) from public, anon, authenticated;

grant execute on function public.sum_puede(text) to authenticated;
grant execute on function public.sum_articulo_guardar(jsonb) to authenticated;
grant execute on function public.sum_articulo_proponer(text, text, text) to authenticated;
grant execute on function public.sum_inventario() to authenticated;
grant execute on function public.sum_movimiento_manual(jsonb) to authenticated;
grant execute on function public.sum_solicitud_guardar(jsonb) to authenticated;
grant execute on function public.sum_solicitud_enviar(uuid) to authenticated;
grant execute on function public.sum_solicitud_cancelar(uuid, text) to authenticated;
grant execute on function public.sum_orden_crear(uuid[], text) to authenticated;
grant execute on function public.sum_orden_linea_ajustar(uuid, numeric) to authenticated;
grant execute on function public.sum_orden_enviar_compra(uuid, uuid) to authenticated;
grant execute on function public.sum_compra_reportar(uuid, jsonb) to authenticated;
grant execute on function public.sum_recepcion_registrar(uuid, jsonb) to authenticated;
grant execute on function public.sum_orden_cancelar_pendiente(uuid, uuid[], text) to authenticated;
grant execute on function public.sum_orden_anular(uuid, text, boolean) to authenticated;
grant execute on function public.sum_orden_reparto(uuid) to authenticated;
grant execute on function public.sum_entregar(uuid, jsonb) to authenticated;
grant execute on function public.sum_orden_cerrar(uuid, text) to authenticated;
grant execute on function public.sum_reporte(date, date) to authenticated;

-- ─── Fotos de la lista de compra (lectura con IA) ────────────────────────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('suministros', 'suministros', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Ruta: {tenant}/{company}/{bodega}/ordenes/{orden_id}/{archivo}
create or replace function public.sum_foto_en_scope(p_name text)
returns boolean language sql stable set search_path to 'public', 'pg_temp' as $$
  select public.dd_bodega_id() <> ''
     and split_part(p_name, '/', 1) = public.dd_tenant_id()
     and split_part(p_name, '/', 2) = public.dd_company()
     and split_part(p_name, '/', 3) = public.dd_bodega_id()
     and split_part(p_name, '/', 4) = 'ordenes';
$$;

drop policy if exists sum_fotos_insert on storage.objects;
create policy sum_fotos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'suministros' and public.sum_foto_en_scope(name) and public.sum_puede('compras'));
drop policy if exists sum_fotos_select on storage.objects;
create policy sum_fotos_select on storage.objects for select to authenticated
  using (bucket_id = 'suministros' and public.sum_foto_en_scope(name) and public.sum_puede('compras'));

-- ─── Tiempo real (las pantallas se refrescan solas) ──────────────────────────
do $$
declare t text;
begin
  foreach t in array array['sum_solicitudes', 'sum_ordenes', 'sum_existencias'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

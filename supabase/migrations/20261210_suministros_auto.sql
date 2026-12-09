-- =============================================================================
-- Suministros v2: corte automático, plazo en días hábiles, entrega con firma y
-- «Reporte para requisición».
-- =============================================================================
--
-- * Corte automático: cada almacén consolida solo (por defecto viernes 5:00 p. m.
--   hora de Costa Rica) todas las solicitudes enviadas antes del corte, crea la
--   OC y la manda a compras. Nadie consolida a mano (queda «Consolidar ahora»
--   solo para roles administrativo y dev). Lo configura el rol administrativo
--   o dev por almacén (sum_config): día y hora del corte, días hábiles de
--   gracia para entregar (2) y si sábado / domingo cuentan (no por defecto).
-- * Plazo: la OC lleva plazo_entrega = corte + N días hábiles.
-- * Entrega con firma: inventario prepara la entrega de cada solicitud (queda
--   «por firmar», apartada); al firmar quien recibe (en el dispositivo de
--   inventario o desde su propia sesión) se rebaja y cuenta como entregada.
-- * Reporte para requisición: el inventario real es de Softland; AppOLO genera
--   el reporte de lo ENTREGADO Y FIRMADO (consolidado por artículo + detalle por
--   solicitante con su firma) para registrar la requisición en Softland.
--   Se genera solo al completarse/cerrarse la orden, o a mano para entregas
--   parciales; cada entrega firmada entra en un solo reporte.
-- =============================================================================

-- ─── Configuración por almacén ───────────────────────────────────────────────

create table if not exists public.sum_config (
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  auto_consolidar boolean not null default true,
  dia_corte int not null default 5 check (dia_corte between 0 and 6),   -- 0 = domingo … 5 = viernes
  hora_corte time not null default '17:00',
  dias_gracia int not null default 2 check (dias_gracia between 0 and 30),
  contar_sabado boolean not null default false,
  contar_domingo boolean not null default false,
  ultimo_corte_at timestamptz,
  updated_by uuid,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, company, bodega_id)
);
alter table public.sum_config enable row level security;
drop policy if exists sum_config_select on public.sum_config;
create policy sum_config_select on public.sum_config for select to authenticated
  using (public.sum_en_scope(tenant_id, company, bodega_id) and public.sum_puede('ver'));
grant select on public.sum_config to authenticated;

-- Rol de acceso total (administrativo / dev).
create or replace function public.sum__full() returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce((select p.active and p.role in ('administrativo', 'dev') from public.app_perfiles p where p.id = auth.uid()), false);
$$;

create or replace function public.sum__config(p_t text, p_c text, p_b text) returns public.sum_config
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_config;
begin
  select * into v from public.sum_config where tenant_id = p_t and company = p_c and bodega_id = p_b;
  if v.tenant_id is null then
    v.tenant_id := p_t; v.company := p_c; v.bodega_id := p_b;
    v.auto_consolidar := true; v.dia_corte := 5; v.hora_corte := '17:00'; v.dias_gracia := 2;
    v.contar_sabado := false; v.contar_domingo := false;
  end if;
  return v;
end;
$$;

-- Último corte programado que ya pasó (hora de Costa Rica).
create or replace function public.sum__corte_anterior(p_cfg public.sum_config, p_ahora timestamptz default now())
returns timestamptz language plpgsql stable set search_path to 'public', 'pg_temp' as $$
declare v_local timestamp := p_ahora at time zone 'America/Costa_Rica'; v_dia date; v_corte timestamp;
begin
  v_dia := v_local::date - ((extract(dow from v_local)::int - p_cfg.dia_corte + 7) % 7);
  v_corte := v_dia + p_cfg.hora_corte;
  if v_corte > v_local then v_corte := v_corte - interval '7 days'; end if;
  return v_corte at time zone 'America/Costa_Rica';
end;
$$;

-- Suma días hábiles (los sábados / domingos cuentan solo si se configuró).
create or replace function public.sum__sumar_habiles(p_desde timestamptz, p_dias int, p_sab boolean, p_dom boolean)
returns timestamptz language plpgsql immutable set search_path to 'public', 'pg_temp' as $$
declare v timestamp := p_desde at time zone 'America/Costa_Rica'; n int := 0; d int;
begin
  if p_desde is null then return null; end if;
  while n < coalesce(p_dias, 0) loop
    v := v + interval '1 day';
    d := extract(dow from v)::int;
    if (d = 6 and not p_sab) or (d = 0 and not p_dom) then continue; end if;
    n := n + 1;
  end loop;
  return v at time zone 'America/Costa_Rica';
end;
$$;

create or replace function public.sum_config_obtener() returns jsonb
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_config; v_ant timestamptz;
begin
  if not public.sum_puede('ver') then return null; end if;
  v := public.sum__config(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id());
  v_ant := public.sum__corte_anterior(v);
  return to_jsonb(v) || jsonb_build_object(
    'proximo_corte', case when v.auto_consolidar then v_ant + interval '7 days' end,
    'corte_anterior', v_ant,
    'puede_editar', public.sum__full());
end;
$$;

create or replace function public.sum_config_guardar(p jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_config;
begin
  perform public.sum__exigir('ver');
  if not public.sum__full() then
    raise exception 'Solo el rol administrativo o dev cambia el corte automático.' using errcode = 'insufficient_privilege';
  end if;
  v := public.sum__config(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id());
  insert into public.sum_config (tenant_id, company, bodega_id, auto_consolidar, dia_corte, hora_corte, dias_gracia,
    contar_sabado, contar_domingo, ultimo_corte_at, updated_by, updated_at)
  values (v.tenant_id, v.company, v.bodega_id,
    coalesce((p ->> 'auto_consolidar')::boolean, v.auto_consolidar),
    coalesce((p ->> 'dia_corte')::int, v.dia_corte),
    coalesce((p ->> 'hora_corte')::time, v.hora_corte),
    coalesce((p ->> 'dias_gracia')::int, v.dias_gracia),
    coalesce((p ->> 'contar_sabado')::boolean, v.contar_sabado),
    coalesce((p ->> 'contar_domingo')::boolean, v.contar_domingo),
    -- Si el corte ya pasó esta semana, no consolidar de golpe al guardar.
    greatest(v.ultimo_corte_at, now()),
    auth.uid(), now())
  on conflict (tenant_id, company, bodega_id) do update set
    auto_consolidar = excluded.auto_consolidar, dia_corte = excluded.dia_corte, hora_corte = excluded.hora_corte,
    dias_gracia = excluded.dias_gracia, contar_sabado = excluded.contar_sabado, contar_domingo = excluded.contar_domingo,
    ultimo_corte_at = greatest(public.sum_config.ultimo_corte_at, now()),
    updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  perform public.sum__evento('inventario', null, 'config', 'Corte automático actualizado', p);
  return public.sum_config_obtener();
end;
$$;

-- ─── Órdenes: plazo y origen ─────────────────────────────────────────────────

alter table public.sum_ordenes add column if not exists plazo_entrega timestamptz;
alter table public.sum_ordenes add column if not exists origen text not null default 'manual';
alter table public.sum_ordenes drop constraint if exists sum_ordenes_origen_chk;
alter table public.sum_ordenes add constraint sum_ordenes_origen_chk check (origen in ('manual', 'automatico'));

-- Evento con alcance explícito (el cron no tiene JWT).
create or replace function public.sum__evento_en(p_t text, p_c text, p_b text, p_entidad text, p_id uuid, p_accion text,
  p_detalle text, p_datos jsonb default null)
returns void language sql security definer set search_path to 'public', 'pg_temp' as $$
  insert into public.sum_eventos (tenant_id, company, bodega_id, entidad, entidad_id, accion, detalle, datos, usuario_id)
  values (p_t, p_c, p_b, p_entidad, p_id, p_accion, p_detalle, p_datos, auth.uid());
$$;

-- Consolida solicitudes enviadas de un almacén (todas, o las indicadas) y manda
-- la OC a compras. La usan el corte automático y «Consolidar ahora».
create or replace function public.sum__consolidar(p_t text, p_c text, p_b text, p_ids uuid[], p_hasta timestamptz,
  p_actor uuid, p_origen text, p_nota text default null)
returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes; r record; v_n int := 0; v_disp numeric; v_stock numeric; v_ids uuid[];
        v_cfg public.sum_config := public.sum__config(p_t, p_c, p_b);
begin
  perform 1 from public.sum_solicitudes s
   where s.tenant_id = p_t and s.company = p_c and s.bodega_id = p_b and s.estado = 'enviada'
     and (p_ids is null or s.id = any(p_ids)) and (p_hasta is null or s.enviada_at <= p_hasta)
  for update;
  select array_agg(s.id order by s.enviada_at) into v_ids
    from public.sum_solicitudes s
   where s.tenant_id = p_t and s.company = p_c and s.bodega_id = p_b and s.estado = 'enviada'
     and (p_ids is null or s.id = any(p_ids)) and (p_hasta is null or s.enviada_at <= p_hasta);
  if v_ids is null then return null; end if;

  insert into public.sum_ordenes (tenant_id, company, bodega_id, creada_por, nota, origen, plazo_entrega)
  values (p_t, p_c, p_b, p_actor, nullif(btrim(p_nota), ''), p_origen,
          public.sum__sumar_habiles(now(), v_cfg.dias_gracia, v_cfg.contar_sabado, v_cfg.contar_domingo))
  returning * into v;

  for r in
    select l.articulo_id, sum(l.cantidad) as total
      from public.sum_solicitud_lineas l join public.sum_articulos a on a.id = l.articulo_id
     where l.solicitud_id = any(v_ids)
     group by l.articulo_id, a.categoria, a.nombre
     order by a.categoria, a.nombre
  loop
    v_n := v_n + 1;
    v_disp := public.sum__disponible(p_t, p_c, p_b, r.articulo_id);
    v_stock := least(r.total, v_disp);
    insert into public.sum_orden_lineas (orden_id, renglon, articulo_id, cantidad_solicitada, cantidad_stock, cantidad_comprar)
    values (v.id, v_n, r.articulo_id, r.total, v_stock, r.total - v_stock);
  end loop;

  update public.sum_solicitudes set estado = 'consolidada', orden_id = v.id, consolidada_at = now(), updated_at = now()
   where id = any(v_ids);

  -- Directo a compras (o a entrega si todo sale de inventario).
  if exists (select 1 from public.sum_orden_lineas where orden_id = v.id and cantidad_comprar > 0) then
    update public.sum_ordenes set estado = 'en_compra', enviada_compra_at = now(), updated_at = now()
     where id = v.id returning * into v;
  else
    update public.sum_ordenes set estado = 'recibida', recibida_at = now(), updated_at = now()
     where id = v.id returning * into v;
  end if;
  perform public.sum__evento_en(p_t, p_c, p_b, 'orden', v.id, 'consolidada',
    format('%s solicitudes (%s)', array_length(v_ids, 1), p_origen), jsonb_build_object('solicitudes', to_jsonb(v_ids)));
  return v;
end;
$$;

-- «Consolidar ahora» (solo administrativo / dev): adelanta el corte.
create or replace function public.sum_orden_crear(p_solicitudes uuid[] default null, p_nota text default null)
returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes;
begin
  perform public.sum__exigir('admin');
  if not public.sum__full() then
    raise exception 'Las solicitudes se consolidan solas en el corte automático.' using errcode = 'insufficient_privilege';
  end if;
  v := public.sum__consolidar(public.dd_tenant_id(), public.dd_company(), public.dd_bodega_id(),
         p_solicitudes, null, auth.uid(), 'manual', p_nota);
  if v.id is null then raise exception 'No hay solicitudes enviadas para consolidar.'; end if;
  return v;
end;
$$;

-- Cron: corre cada 10 minutos; consolida cada almacén cuyo corte ya pasó.
create or replace function public.sum__corte_automatico() returns int
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare b record; v_cfg public.sum_config; v_corte timestamptz; v_o public.sum_ordenes; v_n int := 0;
begin
  for b in
    select distinct tenant_id, company, bodega_id from public.sum_solicitudes where estado = 'enviada'
    union
    select tenant_id, company, bodega_id from public.sum_config where auto_consolidar
  loop
    v_cfg := public.sum__config(b.tenant_id, b.company, b.bodega_id);
    continue when not v_cfg.auto_consolidar;
    v_corte := public.sum__corte_anterior(v_cfg);
    continue when v_cfg.ultimo_corte_at is not null and v_cfg.ultimo_corte_at >= v_corte;
    v_o := public.sum__consolidar(b.tenant_id, b.company, b.bodega_id, null, v_corte, null, 'automatico',
             'Corte automático ' || to_char(v_corte at time zone 'America/Costa_Rica', 'DD/MM/YYYY HH24:MI'));
    insert into public.sum_config (tenant_id, company, bodega_id, ultimo_corte_at)
    values (b.tenant_id, b.company, b.bodega_id, now())
    on conflict (tenant_id, company, bodega_id) do update set ultimo_corte_at = now();
    if v_o.id is not null then v_n := v_n + 1; end if;
  end loop;
  return v_n;
end;
$$;

-- El primer corte después de instalar no barre lo enviado antes: marca los
-- almacenes que ya tienen solicitudes como cortados ahora.
insert into public.sum_config (tenant_id, company, bodega_id, ultimo_corte_at)
select distinct tenant_id, company, bodega_id, now() from public.sum_solicitudes
on conflict (tenant_id, company, bodega_id) do nothing;

select cron.unschedule(jobid) from cron.job where jobname = 'sum_corte_automatico';
select cron.schedule('sum_corte_automatico', '*/10 * * * *', $$select public.sum__corte_automatico()$$);

-- ─── Entregas con firma ──────────────────────────────────────────────────────

create sequence if not exists public.sum_requisicion_seq;

create table if not exists public.sum_requisiciones (
  id uuid primary key default gen_random_uuid(),
  numero bigint not null unique default nextval('public.sum_requisicion_seq'),
  tenant_id text not null,
  company text not null,
  bodega_id text not null,
  orden_id uuid not null references public.sum_ordenes(id),
  automatica boolean not null default false,
  softland_ref text,
  softland_at timestamptz,
  softland_por uuid,
  created_by uuid,
  created_at timestamptz not null default now()
);

create table if not exists public.sum_entregas (
  id uuid primary key default gen_random_uuid(),
  orden_id uuid not null references public.sum_ordenes(id),
  solicitud_id uuid not null references public.sum_solicitudes(id),
  estado text not null default 'por_firmar' check (estado in ('por_firmar', 'firmada', 'anulada')),
  nota text,
  recibe_nombre text,
  firma_path text,
  firmada_por uuid,
  firmada_at timestamptz,
  anulada_at timestamptz,
  anulada_motivo text,
  requisicion_id uuid references public.sum_requisiciones(id),
  created_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists sum_entregas_orden_idx on public.sum_entregas (orden_id, estado);
create index if not exists sum_entregas_solicitud_idx on public.sum_entregas (solicitud_id, estado);

create table if not exists public.sum_entrega_lineas (
  id uuid primary key default gen_random_uuid(),
  entrega_id uuid not null references public.sum_entregas(id) on delete cascade,
  solicitud_linea_id uuid not null references public.sum_solicitud_lineas(id),
  articulo_id uuid not null references public.sum_articulos(id),
  cantidad numeric not null check (cantidad > 0)
);
create index if not exists sum_entrega_lineas_ent_idx on public.sum_entrega_lineas (entrega_id);

alter table public.sum_requisiciones enable row level security;
alter table public.sum_entregas enable row level security;
alter table public.sum_entrega_lineas enable row level security;

drop policy if exists sum_requisiciones_select on public.sum_requisiciones;
create policy sum_requisiciones_select on public.sum_requisiciones for select to authenticated
  using (public.sum_en_scope(tenant_id, company, bodega_id) and public.sum_puede('compras'));
drop policy if exists sum_entregas_select on public.sum_entregas;
create policy sum_entregas_select on public.sum_entregas for select to authenticated
  using (exists (select 1 from public.sum_solicitudes s where s.id = solicitud_id
                 and public.sum_en_scope(s.tenant_id, s.company, s.bodega_id)
                 and (s.solicitante_id = auth.uid() or public.sum_puede('compras'))));
drop policy if exists sum_entrega_lineas_select on public.sum_entrega_lineas;
create policy sum_entrega_lineas_select on public.sum_entrega_lineas for select to authenticated
  using (exists (select 1 from public.sum_entregas e join public.sum_solicitudes s on s.id = e.solicitud_id
                 where e.id = entrega_id and public.sum_en_scope(s.tenant_id, s.company, s.bodega_id)
                   and (s.solicitante_id = auth.uid() or public.sum_puede('compras'))));
grant select on public.sum_requisiciones, public.sum_entregas, public.sum_entrega_lineas to authenticated;

-- Cantidad por firmar de una línea de solicitud / de un artículo en una orden.
create or replace function public.sum__por_firmar_linea(p_linea uuid) returns numeric
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(sum(el.cantidad), 0) from public.sum_entrega_lineas el
    join public.sum_entregas e on e.id = el.entrega_id
   where el.solicitud_linea_id = p_linea and e.estado = 'por_firmar';
$$;
create or replace function public.sum__por_firmar_articulo(p_orden uuid, p_articulo uuid) returns numeric
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(sum(el.cantidad), 0) from public.sum_entrega_lineas el
    join public.sum_entregas e on e.id = el.entrega_id
   where e.orden_id = p_orden and el.articulo_id = p_articulo and e.estado = 'por_firmar';
$$;

-- Reparto sugerido (descuenta lo que ya está preparado por firmar).
drop function if exists public.sum_orden_reparto(uuid);
create or replace function public.sum_orden_reparto(p_id uuid) returns table (
  solicitud_id uuid, solicitud_numero bigint, solicitante_id uuid, solicitante text, numero_ficha text, area text,
  linea_id uuid, articulo_id uuid, codigo text, nombre text, unidad text,
  cantidad numeric, entregada numeric, por_firmar numeric, pendiente numeric, sugerido numeric)
language plpgsql stable security definer set search_path to 'public', 'pg_temp' as $$
begin
  if not public.sum_puede('admin') then return; end if;
  if not exists (select 1 from public.sum_ordenes o where o.id = p_id and public.sum_en_scope(o.tenant_id, o.company, o.bodega_id)) then
    return;
  end if;
  return query
  with lin as (
    select s.id as sid, s.numero, s.solicitante_id, s.area, s.enviada_at, sl.id as lid, sl.articulo_id,
           sl.cantidad, sl.cantidad_entregada, public.sum__por_firmar_linea(sl.id) as pf,
           greatest(sl.cantidad - sl.cantidad_entregada - sl.cantidad_no_entregada - public.sum__por_firmar_linea(sl.id), 0) as pend
      from public.sum_solicitudes s join public.sum_solicitud_lineas sl on sl.solicitud_id = s.id
     where s.orden_id = p_id
  ), pool as (
    select ol.articulo_id,
           greatest(least(greatest(ol.cantidad_stock + ol.cantidad_recibida - ol.cantidad_entregada, 0), coalesce(e.cantidad, 0))
                    - public.sum__por_firmar_articulo(p_id, ol.articulo_id), 0) as pool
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
         a.cantidad, a.cantidad_entregada, a.pf, a.pend,
         greatest(least(a.pend, a.pool - a.antes), 0)
    from acum a
    join public.sum_articulos ar on ar.id = a.articulo_id
    left join public.app_perfiles p on p.id = a.solicitante_id
   order by a.numero, ar.categoria, ar.nombre;
end;
$$;
grant execute on function public.sum_orden_reparto(uuid) to authenticated;

-- Prepara entregas (una por solicitud) que quedan esperando la firma.
-- p = {lineas:[{linea_id, cantidad}], nota}. No rebaja hasta que se firma.
create or replace function public.sum_entregar(p_id uuid, p jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes; l jsonb; v_sl public.sum_solicitud_lineas; v_ol public.sum_orden_lineas;
        v_cant numeric; v_ent uuid; v_sol uuid; v_ids uuid[] := '{}';
begin
  perform public.sum__exigir('admin');
  v := public.sum__orden(p_id);
  if v.estado in ('cerrada', 'cancelada') then raise exception 'La orden ya está cerrada.'; end if;
  for l in select * from jsonb_array_elements(coalesce(p -> 'lineas', '[]'::jsonb))
           order by (select sl.solicitud_id from public.sum_solicitud_lineas sl where sl.id = (value ->> 'linea_id')::uuid) loop
    v_cant := coalesce((l ->> 'cantidad')::numeric, 0);
    continue when v_cant = 0;
    if v_cant < 0 then raise exception 'Cantidad inválida.'; end if;
    select sl.* into v_sl from public.sum_solicitud_lineas sl join public.sum_solicitudes s on s.id = sl.solicitud_id
     where sl.id = (l ->> 'linea_id')::uuid and s.orden_id = p_id for update of sl;
    if v_sl.id is null then raise exception 'Una línea no pertenece a esta orden.'; end if;
    if v_cant > v_sl.cantidad - v_sl.cantidad_entregada - v_sl.cantidad_no_entregada - public.sum__por_firmar_linea(v_sl.id) then
      raise exception 'Se intenta entregar más de lo pendiente.';
    end if;
    select * into v_ol from public.sum_orden_lineas where orden_id = p_id and articulo_id = v_sl.articulo_id for update;
    if v_cant > v_ol.cantidad_stock + v_ol.cantidad_recibida - v_ol.cantidad_entregada
                - public.sum__por_firmar_articulo(p_id, v_sl.articulo_id) then
      raise exception 'Renglón %: no hay suficiente en bodega para esa entrega.', v_ol.renglon;
    end if;
    if v_sol is distinct from v_sl.solicitud_id then
      v_sol := v_sl.solicitud_id;
      insert into public.sum_entregas (orden_id, solicitud_id, nota, created_by)
      values (p_id, v_sol, nullif(btrim(p ->> 'nota'), ''), auth.uid()) returning id into v_ent;
      v_ids := v_ids || v_ent;
    end if;
    insert into public.sum_entrega_lineas (entrega_id, solicitud_linea_id, articulo_id, cantidad)
    values (v_ent, v_sl.id, v_sl.articulo_id, v_cant);
  end loop;
  if array_length(v_ids, 1) is null then raise exception 'Indicá al menos una cantidad a entregar.'; end if;
  perform public.sum__evento('orden', p_id, 'entrega_preparada', format('%s entrega(s) por firmar', array_length(v_ids, 1)));
  return jsonb_build_object('ok', true, 'entregas', to_jsonb(v_ids));
end;
$$;

create or replace function public.sum_entrega_anular(p_id uuid, p_motivo text default null) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_e public.sum_entregas;
begin
  perform public.sum__exigir('admin');
  select * into v_e from public.sum_entregas where id = p_id for update;
  if v_e.id is null then raise exception 'La entrega no existe.'; end if;
  perform public.sum__orden(v_e.orden_id);
  if v_e.estado <> 'por_firmar' then raise exception 'Solo se anula una entrega que no se ha firmado.'; end if;
  update public.sum_entregas set estado = 'anulada', anulada_at = now(), anulada_motivo = nullif(btrim(p_motivo), '') where id = p_id;
  perform public.sum__evento('orden', v_e.orden_id, 'entrega_anulada', p_motivo);
  return jsonb_build_object('ok', true);
end;
$$;

-- ─── Reporte para requisición ────────────────────────────────────────────────

create or replace function public.sum__requisicion_generar(p_orden uuid, p_auto boolean) returns public.sum_requisiciones
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_o public.sum_ordenes; v_r public.sum_requisiciones;
begin
  select * into v_o from public.sum_ordenes where id = p_orden;
  if not exists (select 1 from public.sum_entregas where orden_id = p_orden and estado = 'firmada' and requisicion_id is null) then
    return null;
  end if;
  insert into public.sum_requisiciones (tenant_id, company, bodega_id, orden_id, automatica, created_by)
  values (v_o.tenant_id, v_o.company, v_o.bodega_id, p_orden, p_auto, auth.uid()) returning * into v_r;
  update public.sum_entregas set requisicion_id = v_r.id
   where orden_id = p_orden and estado = 'firmada' and requisicion_id is null;
  perform public.sum__evento_en(v_o.tenant_id, v_o.company, v_o.bodega_id, 'orden', p_orden, 'requisicion',
    'REQ-' || lpad(v_r.numero::text, 6, '0') || case when p_auto then ' (automática)' else '' end);
  return v_r;
end;
$$;

-- Cierre (interno): lo no entregado queda «no entregado» y se genera el
-- reporte para requisición de lo firmado que falte.
create or replace function public.sum__cerrar(p_id uuid, p_nota text) returns public.sum_ordenes
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v public.sum_ordenes;
begin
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
  perform public.sum__evento_en(v.tenant_id, v.company, v.bodega_id, 'orden', p_id, 'cerrada', nullif(btrim(p_nota), ''));
  perform public.sum__requisicion_generar(p_id, true);
  return v;
end;
$$;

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
  if exists (select 1 from public.sum_entregas where orden_id = p_id and estado = 'por_firmar') then
    raise exception 'Hay entregas esperando firma: firmalas o anulalas antes de cerrar.';
  end if;
  return public.sum__cerrar(p_id, p_nota);
end;
$$;

-- Firma de quien recibe: la puede hacer inventario (en su dispositivo) o el
-- solicitante desde su sesión. Recién acá se rebaja y cuenta como entregado.
-- Si con esto la orden queda completa, se cierra y genera la requisición.
create or replace function public.sum_entrega_firmar(p_id uuid, p_firma_path text, p_recibe_nombre text default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_e public.sum_entregas; v_s public.sum_solicitudes; v_o public.sum_ordenes; r record; v_ol public.sum_orden_lineas;
        v_prefijo text; v_cerrada boolean := false;
begin
  perform public.sum__exigir('ver');
  select * into v_e from public.sum_entregas where id = p_id for update;
  if v_e.id is null then raise exception 'La entrega no existe.' using errcode = 'no_data_found'; end if;
  select * into v_s from public.sum_solicitudes where id = v_e.solicitud_id;
  select * into v_o from public.sum_ordenes where id = v_e.orden_id for update;
  if not public.sum_en_scope(v_o.tenant_id, v_o.company, v_o.bodega_id)
     or (v_s.solicitante_id <> auth.uid() and not public.sum_puede('admin')) then
    raise exception 'Esta entrega no es tuya.' using errcode = 'insufficient_privilege';
  end if;
  if v_e.estado <> 'por_firmar' then raise exception 'La entrega ya fue firmada o anulada.'; end if;
  v_prefijo := format('%s/%s/%s/entregas/%s/', v_o.tenant_id, v_o.company, v_o.bodega_id, p_id);
  if p_firma_path is null or left(p_firma_path, length(v_prefijo)) <> v_prefijo then
    raise exception 'Falta la firma.';
  end if;
  if v_s.solicitante_id <> auth.uid() and char_length(btrim(coalesce(p_recibe_nombre, ''))) < 3 then
    raise exception 'Escribí el nombre de quien recibe.';
  end if;

  for r in select * from public.sum_entrega_lineas where entrega_id = p_id loop
    select * into v_ol from public.sum_orden_lineas where orden_id = v_o.id and articulo_id = r.articulo_id for update;
    update public.sum_orden_lineas set cantidad_entregada = cantidad_entregada + r.cantidad where id = v_ol.id;
    update public.sum_solicitud_lineas set cantidad_entregada = cantidad_entregada + r.cantidad where id = r.solicitud_linea_id;
    perform public.sum__mover(r.articulo_id, 'salida', -r.cantidad, 'solicitud', v_s.id,
      format('Entrega SOL-%s firmada', lpad(v_s.numero::text, 6, '0')));
  end loop;

  update public.sum_entregas set estado = 'firmada', firma_path = p_firma_path, firmada_por = auth.uid(), firmada_at = now(),
         recibe_nombre = coalesce(nullif(btrim(p_recibe_nombre), ''),
                                  (select coalesce(nullif(display_name, ''), username) from public.app_perfiles where id = v_s.solicitante_id))
   where id = p_id;

  update public.sum_solicitudes s set
    estado = case when not exists (select 1 from public.sum_solicitud_lineas x where x.solicitud_id = s.id
                                     and x.cantidad_entregada + x.cantidad_no_entregada < x.cantidad)
                  then 'entregada' else 'parcial' end,
    entregada_at = case when not exists (select 1 from public.sum_solicitud_lineas x where x.solicitud_id = s.id
                                           and x.cantidad_entregada + x.cantidad_no_entregada < x.cantidad)
                        then now() else s.entregada_at end,
    updated_at = now()
   where s.id = v_s.id;
  perform public.sum__evento('orden', v_o.id, 'entrega_firmada', format('SOL-%s', lpad(v_s.numero::text, 6, '0')));

  -- ¿Orden completa? (nada por comprar/recibir, nada por firmar, todo entregado)
  if not exists (select 1 from public.sum_orden_lineas where orden_id = v_o.id
                  and cantidad_comprar - cantidad_recibida - cantidad_cancelada > 0)
     and not exists (select 1 from public.sum_entregas where orden_id = v_o.id and estado = 'por_firmar')
     and not exists (select 1 from public.sum_solicitud_lineas sl join public.sum_solicitudes s on s.id = sl.solicitud_id
                      where s.orden_id = v_o.id and sl.cantidad_entregada + sl.cantidad_no_entregada < sl.cantidad) then
    perform public.sum__cerrar(v_o.id, 'Cerrada sola: todo entregado y firmado');
    v_cerrada := true;
  end if;
  return jsonb_build_object('ok', true, 'orden_cerrada', v_cerrada);
end;
$$;

-- Reporte para requisición manual (entregas parciales ya firmadas).
create or replace function public.sum_requisicion_generar(p_orden uuid) returns public.sum_requisiciones
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_r public.sum_requisiciones;
begin
  perform public.sum__exigir('admin');
  perform public.sum__orden(p_orden);
  v_r := public.sum__requisicion_generar(p_orden, false);
  if v_r.id is null then raise exception 'No hay entregas firmadas pendientes de reportar.'; end if;
  return v_r;
end;
$$;

create or replace function public.sum_requisicion_softland(p_id uuid, p_ref text) returns public.sum_requisiciones
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare v_r public.sum_requisiciones;
begin
  perform public.sum__exigir('admin');
  update public.sum_requisiciones set softland_ref = nullif(btrim(p_ref), ''), softland_at = now(), softland_por = auth.uid()
   where id = p_id and public.sum_en_scope(tenant_id, company, bodega_id)
  returning * into v_r;
  if v_r.id is null then raise exception 'El reporte no existe.'; end if;
  perform public.sum__evento('orden', v_r.orden_id, 'requisicion_softland',
    format('REQ-%s → Softland %s', lpad(v_r.numero::text, 6, '0'), coalesce(p_ref, '—')));
  return v_r;
end;
$$;

-- Detalle imprimible: consolidado por artículo + detalle por solicitud con firma.
create or replace function public.sum_requisicion_detalle(p_id uuid) returns jsonb
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case when public.sum_puede('compras') then (
    select to_jsonb(r) || jsonb_build_object(
      'numero_formateado', 'REQ-' || lpad(r.numero::text, 6, '0'),
      'orden_numero', 'OC-' || lpad(o.numero::text, 6, '0'),
      'orden_created_at', o.created_at,
      'softland_por_nombre', (select coalesce(nullif(display_name, ''), username) from public.app_perfiles where id = r.softland_por),
      'consolidado', (
        select coalesce(jsonb_agg(x order by x.categoria, x.nombre), '[]'::jsonb) from (
          select a.codigo, a.nombre, a.categoria, a.unidad, sum(el.cantidad) as cantidad, count(distinct e.solicitud_id) as solicitudes
            from public.sum_entregas e join public.sum_entrega_lineas el on el.entrega_id = e.id
            join public.sum_articulos a on a.id = el.articulo_id
           where e.requisicion_id = r.id
           group by a.codigo, a.nombre, a.categoria, a.unidad) x),
      'entregas', (
        select coalesce(jsonb_agg(x order by x.firmada_at), '[]'::jsonb) from (
          select e.id, e.firmada_at, e.recibe_nombre, e.firma_path, s.area,
                 'SOL-' || lpad(s.numero::text, 6, '0') as solicitud,
                 coalesce(nullif(p.display_name, ''), p.username) as solicitante, p.numero_ficha,
                 (select jsonb_agg(jsonb_build_object('codigo', a.codigo, 'nombre', a.nombre, 'unidad', a.unidad, 'cantidad', el.cantidad)
                                   order by a.nombre)
                    from public.sum_entrega_lineas el join public.sum_articulos a on a.id = el.articulo_id
                   where el.entrega_id = e.id) as lineas
            from public.sum_entregas e join public.sum_solicitudes s on s.id = e.solicitud_id
            left join public.app_perfiles p on p.id = s.solicitante_id
           where e.requisicion_id = r.id) x))
      from public.sum_requisiciones r join public.sum_ordenes o on o.id = r.orden_id
     where r.id = p_id and public.sum_en_scope(r.tenant_id, r.company, r.bodega_id))
  end;
$$;

-- ─── Lecturas: órdenes y solicitudes con entregas / requisiciones ────────────

create or replace function public.sum_ordenes_listar(p_abiertas boolean default true, p_limit int default 100,
  p_numero bigint default null)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
    select o.*, 'OC-' || lpad(o.numero::text, 6, '0') as numero_formateado,
           coalesce(nullif(pc.display_name, ''), pc.username, case when o.origen = 'automatico' then 'Corte automático' end) as creada_por_nombre,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', l.id, 'renglon', l.renglon, 'articulo_id', l.articulo_id, 'codigo', a.codigo,
                     'nombre', a.nombre, 'categoria', a.categoria, 'unidad', a.unidad, 'aprobado', a.aprobado,
                     'cantidad_solicitada', l.cantidad_solicitada, 'cantidad_stock', l.cantidad_stock,
                     'cantidad_comprar', l.cantidad_comprar, 'compra_estado', l.compra_estado,
                     'cantidad_comprada', l.cantidad_comprada, 'cantidad_recibida', l.cantidad_recibida,
                     'cantidad_cancelada', l.cantidad_cancelada, 'cantidad_entregada', l.cantidad_entregada,
                     'por_firmar', public.sum__por_firmar_articulo(o.id, l.articulo_id))
                     order by l.renglon), '[]'::jsonb)
              from public.sum_orden_lineas l join public.sum_articulos a on a.id = l.articulo_id
             where l.orden_id = o.id) as lineas,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', s.id, 'numero', s.numero, 'numero_formateado', 'SOL-' || lpad(s.numero::text, 6, '0'),
                     'estado', s.estado, 'area', s.area, 'enviada_at', s.enviada_at,
                     'solicitante', coalesce(nullif(p.display_name, ''), p.username), 'numero_ficha', p.numero_ficha)
                     order by s.enviada_at), '[]'::jsonb)
              from public.sum_solicitudes s left join public.app_perfiles p on p.id = s.solicitante_id
             where s.orden_id = o.id) as solicitudes,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', e.id, 'estado', e.estado, 'created_at', e.created_at, 'firmada_at', e.firmada_at,
                     'recibe_nombre', e.recibe_nombre, 'requisicion_id', e.requisicion_id,
                     'solicitud_id', s.id, 'solicitud', 'SOL-' || lpad(s.numero::text, 6, '0'),
                     'solicitante', coalesce(nullif(p.display_name, ''), p.username), 'numero_ficha', p.numero_ficha,
                     'lineas', (select jsonb_agg(jsonb_build_object('nombre', a.nombre, 'unidad', a.unidad, 'cantidad', el.cantidad))
                                  from public.sum_entrega_lineas el join public.sum_articulos a on a.id = el.articulo_id
                                 where el.entrega_id = e.id))
                     order by e.created_at), '[]'::jsonb)
              from public.sum_entregas e join public.sum_solicitudes s on s.id = e.solicitud_id
              left join public.app_perfiles p on p.id = s.solicitante_id
             where e.orden_id = o.id and e.estado <> 'anulada') as entregas,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', r.id, 'numero', r.numero, 'numero_formateado', 'REQ-' || lpad(r.numero::text, 6, '0'),
                     'automatica', r.automatica, 'created_at', r.created_at, 'softland_ref', r.softland_ref)
                     order by r.created_at), '[]'::jsonb)
              from public.sum_requisiciones r where r.orden_id = o.id) as requisiciones
      from public.sum_ordenes o
      left join public.app_perfiles pc on pc.id = o.creada_por
     where public.sum_en_scope(o.tenant_id, o.company, o.bodega_id) and public.sum_puede('compras')
       and (p_numero is not null or not p_abiertas or o.estado not in ('cerrada', 'cancelada'))
       and (p_numero is null or o.numero = p_numero)
     order by o.created_at desc
     limit greatest(least(coalesce(p_limit, 100), 300), 1)
  ) x;
$$;

create or replace function public.sum_solicitudes_listar(p_estados text[] default null, p_limit int default 200,
  p_numero bigint default null)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce(jsonb_agg(x order by x.created_at desc), '[]'::jsonb) from (
    select s.*, 'SOL-' || lpad(s.numero::text, 6, '0') as numero_formateado,
           coalesce(nullif(p.display_name, ''), p.username, p.email) as solicitante, p.numero_ficha,
           'OC-' || lpad(o.numero::text, 6, '0') as orden_numero, o.plazo_entrega,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', l.id, 'articulo_id', l.articulo_id, 'codigo', a.codigo, 'nombre', a.nombre,
                     'categoria', a.categoria, 'unidad', a.unidad, 'aprobado', a.aprobado,
                     'cantidad', l.cantidad, 'nota', l.nota, 'cantidad_entregada', l.cantidad_entregada,
                     'cantidad_no_entregada', l.cantidad_no_entregada) order by a.categoria, a.nombre), '[]'::jsonb)
              from public.sum_solicitud_lineas l join public.sum_articulos a on a.id = l.articulo_id
             where l.solicitud_id = s.id) as lineas,
           (select coalesce(jsonb_agg(jsonb_build_object(
                     'id', e.id, 'estado', e.estado, 'created_at', e.created_at, 'firmada_at', e.firmada_at,
                     'recibe_nombre', e.recibe_nombre,
                     'lineas', (select jsonb_agg(jsonb_build_object('nombre', a.nombre, 'unidad', a.unidad, 'cantidad', el.cantidad))
                                  from public.sum_entrega_lineas el join public.sum_articulos a on a.id = el.articulo_id
                                 where el.entrega_id = e.id)) order by e.created_at), '[]'::jsonb)
              from public.sum_entregas e where e.solicitud_id = s.id and e.estado <> 'anulada') as entregas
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

-- ─── Reporte: plazo cumplido ─────────────────────────────────────────────────

create or replace function public.sum_reporte_plazos(p_desde date default (current_date - 90), p_hasta date default current_date)
returns jsonb language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case when public.sum_puede('compras') then jsonb_build_object(
    'ordenes', count(*),
    'a_tiempo', count(*) filter (where o.cerrada_at <= o.plazo_entrega),
    'tarde', count(*) filter (where o.cerrada_at > o.plazo_entrega),
    'abiertas_vencidas', (select count(*) from public.sum_ordenes x
                           where public.sum_en_scope(x.tenant_id, x.company, x.bodega_id)
                             and x.estado not in ('cerrada', 'cancelada') and x.plazo_entrega < now()),
    'horas_promedio_atraso', round(avg(extract(epoch from o.cerrada_at - o.plazo_entrega) / 3600)
                                   filter (where o.cerrada_at > o.plazo_entrega)::numeric, 1))
  end
    from public.sum_ordenes o
   where public.sum_en_scope(o.tenant_id, o.company, o.bodega_id) and o.estado = 'cerrada' and o.plazo_entrega is not null
     and o.created_at >= p_desde::timestamptz and o.created_at < (p_hasta + 1)::timestamptz;
$$;

-- ─── Firmas en storage ───────────────────────────────────────────────────────
-- Ruta: {tenant}/{company}/{bodega}/{ordenes|entregas}/{id}/{archivo}

create or replace function public.sum_foto_en_scope(p_name text)
returns boolean language sql stable set search_path to 'public', 'pg_temp' as $$
  select public.dd_bodega_id() <> ''
     and split_part(p_name, '/', 1) = public.dd_tenant_id()
     and split_part(p_name, '/', 2) = public.dd_company()
     and split_part(p_name, '/', 3) = public.dd_bodega_id()
     and split_part(p_name, '/', 4) in ('ordenes', 'entregas');
$$;

update storage.buckets set allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'] where id = 'suministros';

drop policy if exists sum_fotos_insert on storage.objects;
create policy sum_fotos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'suministros' and public.sum_foto_en_scope(name)
              and ((split_part(name, '/', 4) = 'ordenes' and public.sum_puede('compras'))
                or (split_part(name, '/', 4) = 'entregas' and public.sum_puede('ver'))));
drop policy if exists sum_fotos_select on storage.objects;
create policy sum_fotos_select on storage.objects for select to authenticated
  using (bucket_id = 'suministros' and public.sum_foto_en_scope(name)
         and (public.sum_puede('compras') or owner_id = auth.uid()::text));

-- ─── Grants ──────────────────────────────────────────────────────────────────

revoke all on function public.sum__full() from public, anon, authenticated;
revoke all on function public.sum__config(text, text, text) from public, anon, authenticated;
revoke all on function public.sum__evento_en(text, text, text, text, uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.sum__consolidar(text, text, text, uuid[], timestamptz, uuid, text, text) from public, anon, authenticated;
revoke all on function public.sum__corte_automatico() from public, anon, authenticated;
revoke all on function public.sum__por_firmar_linea(uuid) from public, anon, authenticated;
revoke all on function public.sum__por_firmar_articulo(uuid, uuid) from public, anon, authenticated;
revoke all on function public.sum__requisicion_generar(uuid, boolean) from public, anon, authenticated;
revoke all on function public.sum__cerrar(uuid, text) from public, anon, authenticated;

grant execute on function public.sum_config_obtener() to authenticated;
grant execute on function public.sum_config_guardar(jsonb) to authenticated;
grant execute on function public.sum_entrega_anular(uuid, text) to authenticated;
grant execute on function public.sum_entrega_firmar(uuid, text, text) to authenticated;
grant execute on function public.sum_requisicion_generar(uuid) to authenticated;
grant execute on function public.sum_requisicion_softland(uuid, text) to authenticated;
grant execute on function public.sum_requisicion_detalle(uuid) to authenticated;
grant execute on function public.sum_reporte_plazos(date, date) to authenticated;

do $$
declare t text;
begin
  foreach t in array array['sum_entregas'] loop
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

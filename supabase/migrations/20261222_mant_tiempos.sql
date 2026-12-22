-- Mantenimiento preventivo: tiempos reales.
--
-- 1. Hora real de lo hecho sin internet. La cola offline de Desk
--    (src/services/mantenimiento/colaOffline.js) envía la hora en que se
--    respondió la línea o se cambió la OT (p_at). La base la usa en vez de
--    now(), acotada: nunca en el futuro, ni más de 3 días atrás, ni antes de que
--    existiera el registro. Para que la usen también las funciones internas
--    (mant__recalcular, mant__registrar, mant_ots_cerrar_item) sin cambiarles la
--    firma, la hora viaja en la variable de transacción `mant.at`
--    (mant__ahora()).
-- 2. Cronómetro de trabajo de la OT con pausas: trabajo_seg_acum (segundos ya
--    trabajados) + trabajo_desde (corriendo desde; null = detenido). Corre
--    mientras la OT está «En proceso» y no está en pausa. mant_ot_cronometro
--    pausa / reanuda. El análisis usa el tiempo trabajado cuando existe.
-- 3. El tiempo por estado se calcula en Desk desde mant_historial (cada cambio
--    queda con su hora, ahora la real).

-- ─── Hora efectiva ──────────────────────────────────────────────────────────

create or replace function public.mant__ahora()
returns timestamptz
language sql
stable
set search_path to 'public', 'pg_temp'
as $$
  select coalesce(nullif(current_setting('mant.at', true), '')::timestamptz, now());
$$;

-- Fija la hora efectiva de esta transacción a partir de la del cliente.
create or replace function public.mant__fijar_hora(p_at timestamptz, p_minimo timestamptz default null)
returns timestamptz
language plpgsql
set search_path to 'public', 'pg_temp'
as $$
declare
  v_at timestamptz := now();
begin
  if p_at is not null then
    v_at := least(now(), greatest(p_at, now() - interval '3 days', coalesce(p_minimo, '-infinity'::timestamptz)));
  end if;
  perform set_config('mant.at', v_at::text, true);
  return v_at;
end;
$$;

revoke all on function public.mant__ahora() from public, anon;
revoke all on function public.mant__fijar_hora(timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.mant__ahora() to authenticated, service_role;
grant execute on function public.mant__fijar_hora(timestamptz, timestamptz) to service_role;

-- ─── Historial con la hora efectiva ────────────────────────────────────────

create or replace function public.mant__registrar(p_t text, p_c text, p_b text, p_entidad text, p_id uuid, p_tipo text, p_desc text, p_detalle jsonb default '{}'::jsonb)
returns void
language sql
security definer
set search_path to 'public', 'pg_temp'
as $function$
  insert into public.mant_historial (tenant_id, company, bodega_id, entidad, entidad_id, tipo, descripcion, detalle, created_at)
  values (p_t, p_c, p_b, p_entidad, p_id, p_tipo, p_desc, coalesce(p_detalle, '{}'), public.mant__ahora());
$function$;

-- ─── Checklist: inicio / cierre con la hora efectiva ──────────────────────

create or replace function public.mant__recalcular(p_ejecucion_id uuid)
returns text
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_e public.mant_ejecuciones%rowtype;
  v_pend int; v_abiertas int; v_resp int;
  v_estado text;
  v_plan public.mant_planes%rowtype;
  v_next date;
  v_hoy date := (now() at time zone 'America/Costa_Rica')::date;
  v_at timestamptz := public.mant__ahora();
  v_inicio timestamptz;
begin
  select * into v_e from public.mant_ejecuciones where id = p_ejecucion_id for update;
  if not found or v_e.estado in ('completada', 'omitida') then return v_e.estado; end if;

  select count(*) filter (where resultado = 'pendiente'),
         count(*) filter (where resultado = 'requiere_trabajo'),
         count(*) filter (where resultado <> 'pendiente'),
         min(respondido_at)
    into v_pend, v_abiertas, v_resp, v_inicio
    from public.mant_ejecucion_items where ejecucion_id = p_ejecucion_id;

  v_estado := case
    when v_pend = 0 and v_abiertas = 0 then 'completada'
    when v_pend = 0 then 'con_ots'
    when v_resp > 0 then 'en_curso'
    else 'pendiente' end;

  -- Inicio = la primera línea respondida (las respuestas offline llegan con su
  -- hora real y pueden ser anteriores a la que se envió primero).
  update public.mant_ejecuciones
     set estado = v_estado,
         iniciada_at = case when v_resp > 0
                            then least(coalesce(iniciada_at, v_inicio, v_at), coalesce(v_inicio, v_at))
                            else iniciada_at end,
         completada_at = case when v_estado = 'completada' then v_at end,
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
$function$;

-- ─── Responder línea: + p_at ───────────────────────────────────────────────

drop function if exists public.mant_responder_item(uuid, text, text, text, text);

create or replace function public.mant_responder_item(
  p_item_id uuid,
  p_resultado text,
  p_nota text default null,
  p_foto_path text default null,
  p_prioridad text default 'media',
  p_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_i public.mant_ejecucion_items%rowtype;
  v_e public.mant_ejecuciones%rowtype;
  v_exige boolean;
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_foto text := nullif(btrim(coalesce(p_foto_path, '')), '');
  v_ot uuid;
  v_ot_num text;
  v_estado text;
  v_nombre text;
  v_at timestamptz;
begin
  select * into v_i from public.mant_ejecucion_items where id = p_item_id for update;
  if not found then raise exception 'La línea no existe.' using errcode = 'no_data_found'; end if;
  select * into v_e from public.mant_ejecuciones where id = v_i.ejecucion_id for update;
  select exige_foto into v_exige from public.mant_planes where id = v_e.plan_id;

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
  if v_foto is not null and split_part(v_foto, '/', 5) <> v_e.id::text then
    raise exception 'La foto no corresponde a este checklist.' using errcode = 'check_violation';
  end if;
  if coalesce(v_exige, true) and p_resultado in ('ok', 'requiere_trabajo')
     and coalesce(v_foto, v_i.foto_path) is null then
    raise exception 'Este plan exige una foto de la revisión en cada línea.' using errcode = 'check_violation';
  end if;

  v_at := public.mant__fijar_hora(p_at, v_e.created_at);

  if p_resultado = 'requiere_trabajo' then
    if char_length(coalesce(v_nota, '')) < 5 then
      raise exception 'Describí qué hay que trabajar (mínimo 5 caracteres).' using errcode = 'check_violation';
    end if;
    select coalesce(display_name, email) into v_nombre from public.app_perfiles where id = auth.uid();

    insert into public.mant_ots (tenant_id, company, bodega_id, origen, ambito, titulo, descripcion,
                                 zona_id, equipo_id, ejecucion_item_id, prioridad,
                                 solicitante_id, solicitante_nombre, responsables, created_at)
    values (v_e.tenant_id, v_e.company, v_e.bodega_id, 'preventivo', v_e.tipo,
            v_i.descripcion || ' — ' || v_e.titulo, v_nota,
            v_e.zona_id, v_e.equipo_id, v_i.id, p_prioridad,
            auth.uid(), v_nombre, array_remove(array[v_e.asignado_id], null), v_at)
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
         foto_path = coalesce(v_foto, foto_path),
         foto_at = case when v_foto is not null then v_at else foto_at end,
         foto_expirada = case when v_foto is not null then false else foto_expirada end,
         ot_id = coalesce(v_ot, ot_id),
         respondido_por = case when p_resultado = 'pendiente' then null else auth.uid() end,
         respondido_at = case when p_resultado = 'pendiente' then null else v_at end
   where id = p_item_id;

  v_estado := public.mant__recalcular(v_e.id);
  return jsonb_build_object('estado', v_estado, 'otId', v_ot, 'ot', v_ot_num);
end;
$function$;

revoke all on function public.mant_responder_item(uuid, text, text, text, text, timestamptz) from public, anon;
grant execute on function public.mant_responder_item(uuid, text, text, text, text, timestamptz) to authenticated, service_role;

-- ─── Cronómetro de la OT ───────────────────────────────────────────────────

alter table public.mant_ots
  add column if not exists trabajo_seg_acum integer not null default 0,
  add column if not exists trabajo_desde timestamptz;

comment on column public.mant_ots.trabajo_seg_acum is 'Segundos trabajados ya cerrados (sin contar el tramo que corre desde trabajo_desde).';
comment on column public.mant_ots.trabajo_desde is 'El cronómetro corre desde esta hora; null = detenido (pausa o fuera de En proceso).';

-- OTs existentes: las que están en proceso arrancan a contar desde su inicio;
-- las finalizadas toman su tiempo de calendario (no había pausas).
update public.mant_ots
   set trabajo_desde = coalesce(iniciada_at, created_at)
 where estado = 'en_proceso' and trabajo_desde is null;
update public.mant_ots
   set trabajo_seg_acum = greatest(0, extract(epoch from finalizada_at - coalesce(iniciada_at, created_at)))::int
 where estado = 'finalizada' and trabajo_seg_acum = 0 and finalizada_at is not null;

-- ─── Cambiar estado de OT: + p_at y cronómetro ─────────────────────────────

drop function if exists public.mant_ot_estado(uuid, text, text, text);

create or replace function public.mant_ot_estado(
  p_ot_id uuid,
  p_estado text,
  p_nota text default null,
  p_foto_path text default null,
  p_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_o public.mant_ots%rowtype;
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_foto text := nullif(btrim(coalesce(p_foto_path, '')), '');
  v_resp boolean;
  v_at timestamptz;
  v_tramo int := 0;
begin
  select * into v_o from public.mant_ots where id = p_ot_id for update;
  if not found then raise exception 'La OT no existe.' using errcode = 'no_data_found'; end if;
  if not public.mant_en_scope(v_o.tenant_id, v_o.company, v_o.bodega_id) then
    raise exception 'No tienes acceso a esta OT.' using errcode = 'insufficient_privilege';
  end if;
  if v_o.estado in ('finalizada', 'anulada') then
    raise exception 'La OT ya está cerrada.' using errcode = 'check_violation';
  end if;
  if v_o.estado = p_estado then
    return jsonb_build_object('estado', p_estado);
  end if;
  if v_foto is not null and split_part(v_foto, '/', 5) <> v_o.id::text then
    raise exception 'La foto no corresponde a esta OT.' using errcode = 'check_violation';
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

  -- No antes del último movimiento conocido (la cola envía en orden).
  v_at := public.mant__fijar_hora(p_at, greatest(v_o.created_at, coalesce(v_o.trabajo_desde, v_o.created_at)));
  if v_o.trabajo_desde is not null then
    v_tramo := greatest(0, extract(epoch from v_at - v_o.trabajo_desde))::int;
  end if;

  update public.mant_ots
     set estado = p_estado,
         iniciada_at = case when p_estado in ('en_proceso', 'en_revision', 'finalizada')
                            then coalesce(iniciada_at, v_at) else iniciada_at end,
         finalizada_at = case when p_estado = 'finalizada' then v_at end,
         finalizada_por = case when p_estado = 'finalizada' then auth.uid() end,
         anulada_motivo = case when p_estado = 'anulada' then v_nota end,
         foto_cierre_path = case when p_estado = 'finalizada' and v_foto is not null then v_foto else foto_cierre_path end,
         foto_cierre_at = case when p_estado = 'finalizada' and v_foto is not null then v_at else foto_cierre_at end,
         notas = case when v_nota is not null and p_estado <> 'anulada'
                      then concat_ws(E'\n', notas, v_nota) else notas end,
         -- Cronómetro: corre solo en «En proceso».
         trabajo_seg_acum = trabajo_seg_acum + v_tramo,
         trabajo_desde = case when p_estado = 'en_proceso' then v_at else null end
   where id = p_ot_id;

  perform public.mant__registrar(v_o.tenant_id, v_o.company, v_o.bodega_id, 'ot', v_o.id, 'ot_' || p_estado,
    format('%s: %s → %s', v_o.numero_formateado, v_o.estado, p_estado),
    jsonb_build_object('nota', v_nota, 'desde', v_o.estado));
  return jsonb_build_object('estado', p_estado);
end;
$function$;

revoke all on function public.mant_ot_estado(uuid, text, text, text, timestamptz) from public, anon;
grant execute on function public.mant_ot_estado(uuid, text, text, text, timestamptz) to authenticated, service_role;

-- Pausar / reanudar el cronómetro (quien puede mover la OT).
create or replace function public.mant_ot_cronometro(
  p_ot_id uuid,
  p_accion text,
  p_motivo text default null,
  p_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_o public.mant_ots%rowtype;
  v_motivo text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_at timestamptz;
begin
  select * into v_o from public.mant_ots where id = p_ot_id for update;
  if not found then raise exception 'La OT no existe.' using errcode = 'no_data_found'; end if;
  if not public.mant_en_scope(v_o.tenant_id, v_o.company, v_o.bodega_id) then
    raise exception 'No tienes acceso a esta OT.' using errcode = 'insufficient_privilege';
  end if;
  if not (public.ot_puede('gestionar') or auth.uid() = any(v_o.responsables)) then
    raise exception 'Solo los responsables o quien gestiona OTs pueden pausar o reanudar.' using errcode = 'insufficient_privilege';
  end if;
  if v_o.estado <> 'en_proceso' then
    raise exception 'El cronómetro solo corre con la OT «En proceso».' using errcode = 'check_violation';
  end if;
  if p_accion not in ('pausar', 'reanudar') then
    raise exception 'Acción no válida: %.', p_accion using errcode = 'check_violation';
  end if;
  -- Repetido (ej. reintento de la cola offline): no cambia nada.
  if (p_accion = 'pausar' and v_o.trabajo_desde is null)
     or (p_accion = 'reanudar' and v_o.trabajo_desde is not null) then
    return jsonb_build_object('enPausa', v_o.trabajo_desde is null, 'segundos', v_o.trabajo_seg_acum);
  end if;

  v_at := public.mant__fijar_hora(p_at, coalesce(v_o.trabajo_desde, v_o.iniciada_at, v_o.created_at));

  if p_accion = 'pausar' then
    update public.mant_ots
       set trabajo_seg_acum = trabajo_seg_acum + greatest(0, extract(epoch from v_at - trabajo_desde))::int,
           trabajo_desde = null,
           notas = case when v_motivo is not null then concat_ws(E'\n', notas, 'Pausa: ' || v_motivo) else notas end
     where id = p_ot_id
     returning * into v_o;
  else
    update public.mant_ots set trabajo_desde = v_at where id = p_ot_id returning * into v_o;
  end if;

  perform public.mant__registrar(v_o.tenant_id, v_o.company, v_o.bodega_id, 'ot', v_o.id,
    case when p_accion = 'pausar' then 'ot_pausada' else 'ot_reanudada' end,
    format('%s: %s', v_o.numero_formateado, case when p_accion = 'pausar' then 'trabajo en pausa' else 'trabajo reanudado' end),
    jsonb_build_object('motivo', v_motivo));
  return jsonb_build_object('enPausa', v_o.trabajo_desde is null, 'segundos', v_o.trabajo_seg_acum);
end;
$function$;

revoke all on function public.mant_ot_cronometro(uuid, text, text, timestamptz) from public, anon;
grant execute on function public.mant_ot_cronometro(uuid, text, text, timestamptz) to authenticated, service_role;

-- ─── Análisis: OT por tiempo trabajado ─────────────────────────────────────

create or replace function public.mant_analisis(p_desde date default ((now() - '6 mons'::interval))::date)
returns table(tipo text, tarea text, ambito text, donde text, fecha timestamp with time zone, minutos numeric, referencia text)
language sql
stable security definer
set search_path to 'public', 'pg_temp'
as $function$
  select 'ot', coalesce(i.descripcion, o.titulo), o.ambito,
         coalesce(z.nombre, nullif(concat_ws(' ', eq.codigo, eq.nombre), ''), o.lugar),
         o.finalizada_at,
         -- Tiempo trabajado (sin pausas ni revisión); si no hay, el de calendario.
         round(case when o.trabajo_seg_acum > 0 then o.trabajo_seg_acum / 60.0
                    else extract(epoch from (o.finalizada_at - coalesce(o.iniciada_at, o.created_at))) / 60.0 end, 1),
         o.numero_formateado
    from public.mant_ots o
    left join public.mant_ejecucion_items i on i.id = o.ejecucion_item_id
    left join public.mant_zonas z on z.id = o.zona_id
    left join public.mant_equipos eq on eq.id = o.equipo_id
   where o.estado = 'finalizada' and o.finalizada_at >= p_desde
     and public.mant_en_scope(o.tenant_id, o.company, o.bodega_id)
     and (public.mant_puede_ver() or public.ot_puede('ver'))
  union all
  select 'checklist', p.nombre, e.tipo,
         coalesce(z.nombre, nullif(concat_ws(' ', eq.codigo, eq.nombre), '')),
         e.completada_at,
         round(extract(epoch from (e.completada_at - coalesce(e.iniciada_at, e.created_at))) / 60.0, 1),
         to_char(e.fecha_programada, 'DD/MM/YYYY')
    from public.mant_ejecuciones e
    join public.mant_planes p on p.id = e.plan_id
    left join public.mant_zonas z on z.id = e.zona_id
    left join public.mant_equipos eq on eq.id = e.equipo_id
   where e.estado = 'completada' and e.completada_at >= p_desde
     and public.mant_en_scope(e.tenant_id, e.company, e.bodega_id)
     and public.mant_puede_ver();
$function$;

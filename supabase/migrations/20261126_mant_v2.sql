-- =============================================================================
-- Mantenimiento preventivo v2
--   * Foto de evidencia por línea del checklist (obligatoria si el plan lo
--     exige) y foto de cierre de la OT. Bucket privado `mant-evidencias`;
--     las fotos se borran a los 30 días (Cloud Function mantFotosLimpieza).
--   * "Rol" Mantenimiento: solo el personal de mantenimiento aparece para
--     asignar (permisos mantenimiento / mantChecklistEjecutar /
--     mantPlanesGestionar / otsGestionar / otsFinalizar).
--   * Puente de alertas: notificada_at (Cloud Function mantAlertasNotificar
--     las pasa a la campana de Desk y a push de la app).
--   * Análisis: mant_analisis() — duración por tarea para la dispersión.
-- =============================================================================

alter table public.mant_planes add column if not exists exige_foto boolean not null default true;
alter table public.mant_ejecucion_items add column if not exists foto_at timestamptz;
alter table public.mant_ejecucion_items add column if not exists foto_expirada boolean not null default false;
alter table public.mant_ots add column if not exists foto_cierre_path text;
alter table public.mant_ots add column if not exists foto_cierre_at timestamptz;
alter table public.mant_ots add column if not exists foto_expirada boolean not null default false;
alter table public.mant_alertas add column if not exists notificada_at timestamptz;
create index if not exists mant_alertas_pendientes_idx on public.mant_alertas (created_at) where notificada_at is null;

-- ─── Storage: bucket privado de evidencias ───────────────────────────────────
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('mant-evidencias', 'mant-evidencias', false, 6291456, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Ruta: {tenant}/{company}/{bodega}/{ejecuciones|ots}/{id}/{archivo}
create or replace function public.mant_foto_en_scope(p_name text)
returns boolean language sql stable set search_path to 'public', 'pg_temp' as $$
  select public.dd_bodega_id() <> ''
     and split_part(p_name, '/', 1) = public.dd_tenant_id()
     and split_part(p_name, '/', 2) = public.dd_company()
     and split_part(p_name, '/', 3) = public.dd_bodega_id()
     and split_part(p_name, '/', 4) in ('ejecuciones', 'ots');
$$;

drop policy if exists mant_evid_insert on storage.objects;
create policy mant_evid_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'mant-evidencias' and public.mant_foto_en_scope(name)
              and exists (select 1 from public.app_perfiles p where p.id = auth.uid() and p.active));
drop policy if exists mant_evid_select on storage.objects;
create policy mant_evid_select on storage.objects for select to authenticated
  using (bucket_id = 'mant-evidencias' and public.mant_foto_en_scope(name)
         and (public.mant_puede_ver() or public.ot_puede('ver') or owner_id = auth.uid()::text
              or exists (select 1 from public.mant_ejecuciones e
                          where e.id::text = split_part(name, '/', 5)
                            and auth.uid() in (e.asignado_id, e.encargado_id))));

-- ─── Plan: guardar con exige_foto ────────────────────────────────────────────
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
                                    proxima_fecha, asignado_id, encargado_id, activo, exige_foto)
    values (p ->> 'tipo', nullif(p ->> 'zonaId', '')::uuid, nullif(p ->> 'equipoId', ''),
            btrim(p ->> 'nombre'), nullif(btrim(coalesce(p ->> 'descripcion', '')), ''),
            (p ->> 'frecuenciaDias')::int, coalesce((p ->> 'diasAviso')::int, 3),
            (p ->> 'proximaFecha')::date, nullif(p ->> 'asignadoId', '')::uuid,
            nullif(p ->> 'encargadoId', '')::uuid, coalesce((p ->> 'activo')::boolean, true),
            coalesce((p ->> 'exigeFoto')::boolean, true))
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
           activo = coalesce((p ->> 'activo')::boolean, true),
           exige_foto = coalesce((p ->> 'exigeFoto')::boolean, true)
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


-- ─── Responder línea: foto obligatoria si el plan la exige ───────────────────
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
  v_exige boolean;
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_foto text := nullif(btrim(coalesce(p_foto_path, '')), '');
  v_ot uuid;
  v_ot_num text;
  v_estado text;
  v_nombre text;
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
         foto_path = coalesce(v_foto, foto_path),
         foto_at = case when v_foto is not null then now() else foto_at end,
         foto_expirada = case when v_foto is not null then false else foto_expirada end,
         ot_id = coalesce(v_ot, ot_id),
         respondido_por = case when p_resultado = 'pendiente' then null else auth.uid() end,
         respondido_at = case when p_resultado = 'pendiente' then null else now() end
   where id = p_item_id;

  v_estado := public.mant__recalcular(v_e.id);
  return jsonb_build_object('estado', v_estado, 'otId', v_ot, 'ot', v_ot_num);
end;
$$;

-- ─── Estado de OT: foto de cierre opcional ───────────────────────────────────
drop function if exists public.mant_ot_estado(uuid, text, text);
create or replace function public.mant_ot_estado(p_ot_id uuid, p_estado text, p_nota text default null,
                                                 p_foto_path text default null)
returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_o public.mant_ots%rowtype;
  v_nota text := nullif(btrim(coalesce(p_nota, '')), '');
  v_foto text := nullif(btrim(coalesce(p_foto_path, '')), '');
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

  update public.mant_ots
     set estado = p_estado,
         iniciada_at = case when p_estado in ('en_proceso', 'en_revision', 'finalizada')
                            then coalesce(iniciada_at, now()) else iniciada_at end,
         finalizada_at = case when p_estado = 'finalizada' then now() end,
         finalizada_por = case when p_estado = 'finalizada' then auth.uid() end,
         anulada_motivo = case when p_estado = 'anulada' then v_nota end,
         foto_cierre_path = case when p_estado = 'finalizada' and v_foto is not null then v_foto else foto_cierre_path end,
         foto_cierre_at = case when p_estado = 'finalizada' and v_foto is not null then now() else foto_cierre_at end,
         notas = case when v_nota is not null and p_estado <> 'anulada'
                      then concat_ws(E'\n', notas, v_nota) else notas end
   where id = p_ot_id;

  perform public.mant__registrar(v_o.tenant_id, v_o.company, v_o.bodega_id, 'ot', v_o.id, 'ot_' || p_estado,
    format('%s: %s → %s', v_o.numero_formateado, v_o.estado, p_estado), jsonb_build_object('nota', v_nota));
  return jsonb_build_object('estado', p_estado);
end;
$$;
revoke all on function public.mant_ot_estado(uuid, text, text, text) from public, anon;
grant execute on function public.mant_ot_estado(uuid, text, text, text) to authenticated;

-- ─── Solo personal de mantenimiento para asignar ─────────────────────────────
drop function if exists public.mant_usuarios_bodega();
create or replace function public.mant_usuarios_bodega(p_todos boolean default false)
returns table (id uuid, nombre text, username text, mantenimiento boolean)
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select p.id, coalesce(nullif(p.display_name, ''), p.username, p.email) as nombre, p.username,
         (p.permisos ?| array['mantenimiento', 'mantChecklistEjecutar', 'mantPlanesGestionar', 'otsGestionar', 'otsFinalizar']
          and exists (select 1 from jsonb_each(p.permisos) j
                       where j.key in ('mantenimiento', 'mantChecklistEjecutar', 'mantPlanesGestionar', 'otsGestionar', 'otsFinalizar')
                         and j.value = 'true'::jsonb)) as mantenimiento
    from public.app_perfiles p
   where p.active
     and p.tenant_id = public.dd_tenant_id()
     and p.company = public.dd_company()
     and (p.bodega_id = public.dd_bodega_id() or public.dd_bodega_id() = any(p.bodega_ids))
     and public.dd_bodega_id() <> ''
     and (public.mant_puede_ver() or public.ot_puede('ver'))
     and (p_todos or exists (select 1 from jsonb_each(p.permisos) j
                              where j.key in ('mantenimiento', 'mantChecklistEjecutar', 'mantPlanesGestionar', 'otsGestionar', 'otsFinalizar')
                                and j.value = 'true'::jsonb))
   order by 2;
$$;
revoke all on function public.mant_usuarios_bodega(boolean) from public, anon;
grant execute on function public.mant_usuarios_bodega(boolean) to authenticated;

-- ─── Análisis: duración por tarea ────────────────────────────────────────────
-- Una fila por OT finalizada (minutos de inicio a fin) y por checklist cerrado
-- (minutos desde la primera respuesta hasta el cierre). `tarea` agrupa: línea
-- del plan para OTs del preventivo, título para OTs manuales, plan para checklists.
create or replace function public.mant_analisis(p_desde date default (now() - interval '6 months')::date)
returns table (tipo text, tarea text, ambito text, donde text, fecha timestamptz, minutos numeric, referencia text)
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select 'ot', coalesce(i.descripcion, o.titulo), o.ambito,
         coalesce(z.nombre, nullif(concat_ws(' ', eq.codigo, eq.nombre), ''), o.lugar),
         o.finalizada_at,
         round(extract(epoch from (o.finalizada_at - coalesce(o.iniciada_at, o.created_at))) / 60.0, 1),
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
$$;
revoke all on function public.mant_analisis(date) from public, anon;
grant execute on function public.mant_analisis(date) to authenticated;

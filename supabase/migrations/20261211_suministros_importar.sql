-- Suministros: carga del maestro de artículos desde Excel.
--
-- - El código manda (código Softland): se crea o se actualiza por código.
-- - Se permiten nombres repetidos con distinto código (p. ej. AN… y ZF… del
--   mismo artículo); el índice por nombre queda solo para búsquedas.
-- - Si la fila trae existencia, se ajusta el almacén de la sesión a ese valor
--   con un movimiento «ajuste» (motivo: carga desde Excel).

-- Las descripciones de Softland pueden pasar de 120 caracteres.
alter table public.sum_articulos drop constraint if exists sum_articulos_nombre_check;
alter table public.sum_articulos add constraint sum_articulos_nombre_check
  check (char_length(btrim(nombre)) between 2 and 250);

drop index if exists public.sum_articulos_nombre_uk;
create index if not exists sum_articulos_nombre_idx
  on public.sum_articulos (tenant_id, company, lower(btrim(nombre)));

-- Proponer: con nombres repetidos, reutiliza primero el del maestro aprobado.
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
     and lower(btrim(nombre)) = lower(btrim(p_nombre))
   order by aprobado desc, activo desc, created_at
   limit 1;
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

-- p = { filas: [{fila, codigo, nombre, categoria?, unidad?, stock_minimo?, existencia?, activo?}], motivo? }
-- Devuelve { creados, actualizados, sin_cambio, ajustes, errores: [{fila, codigo, error}] }.
create or replace function public.sum_articulos_importar(p jsonb) returns jsonb
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
declare
  v_t text := public.dd_tenant_id(); v_c text := public.dd_company(); v_b text := public.dd_bodega_id();
  v_motivo text := coalesce(nullif(btrim(p ->> 'motivo'), ''), 'Carga de inventario desde Excel');
  f jsonb; v_cod text; v_nom text; v_cat text; v_uni text; v_min numeric; v_ex numeric; v_act boolean;
  v_art public.sum_articulos; v_actual numeric; v_nuevo boolean;
  n_cre int := 0; n_act int := 0; n_igual int := 0; n_aj int := 0; v_err jsonb := '[]'::jsonb;
begin
  perform public.sum__exigir('admin');
  if jsonb_typeof(p -> 'filas') <> 'array' then raise exception 'No vienen filas para importar.'; end if;
  if jsonb_array_length(p -> 'filas') > 2000 then raise exception 'Máximo 2000 filas por carga.'; end if;

  for f in select * from jsonb_array_elements(p -> 'filas') loop
    begin
      v_cod := nullif(btrim(f ->> 'codigo'), '');
      v_nom := nullif(regexp_replace(btrim(coalesce(f ->> 'nombre', '')), '\s+', ' ', 'g'), '');
      v_cat := nullif(btrim(f ->> 'categoria'), '');
      v_uni := nullif(btrim(f ->> 'unidad'), '');
      v_min := nullif(f ->> 'stock_minimo', '')::numeric;
      v_ex := nullif(f ->> 'existencia', '')::numeric;
      v_act := nullif(f ->> 'activo', '')::boolean;
      if v_cod is null then raise exception 'Falta el código.'; end if;
      if v_nom is null then raise exception 'Falta la descripción.'; end if;
      if v_min is not null and v_min < 0 then raise exception 'El stock mínimo no puede ser negativo.'; end if;
      if v_ex is not null and v_ex < 0 then raise exception 'La existencia no puede ser negativa.'; end if;

      select * into v_art from public.sum_articulos
       where tenant_id = v_t and company = v_c and lower(codigo) = lower(v_cod) for update;
      v_nuevo := v_art.id is null;
      if v_nuevo then
        insert into public.sum_articulos (tenant_id, company, codigo, nombre, categoria, unidad, stock_minimo, aprobado, activo, created_by)
        values (v_t, v_c, v_cod, v_nom, coalesce(v_cat, 'General'), coalesce(v_uni, 'Unidad'), coalesce(v_min, 0),
                true, coalesce(v_act, true), auth.uid())
        returning * into v_art;
        n_cre := n_cre + 1;
      elsif v_art.nombre is distinct from v_nom or (v_cat is not null and v_art.categoria is distinct from v_cat)
         or (v_uni is not null and v_art.unidad is distinct from v_uni) or (v_min is not null and v_art.stock_minimo <> v_min)
         or (v_act is not null and v_art.activo <> v_act) or not v_art.aprobado then
        update public.sum_articulos set nombre = v_nom, categoria = coalesce(v_cat, categoria), unidad = coalesce(v_uni, unidad),
               stock_minimo = coalesce(v_min, stock_minimo), activo = coalesce(v_act, activo), aprobado = true, updated_at = now()
         where id = v_art.id returning * into v_art;
        n_act := n_act + 1;
      else
        n_igual := n_igual + 1;
      end if;

      if v_ex is not null then
        v_actual := coalesce((select cantidad from public.sum_existencias
                               where tenant_id = v_t and company = v_c and bodega_id = v_b and articulo_id = v_art.id), 0);
        if v_ex <> v_actual then
          perform public.sum__mover(v_art.id, 'ajuste', v_ex - v_actual, 'manual', null, v_motivo);
          n_aj := n_aj + 1;
        end if;
      end if;
    exception when others then
      v_err := v_err || jsonb_build_object('fila', f -> 'fila', 'codigo', f ->> 'codigo', 'error', sqlerrm);
    end;
  end loop;

  perform public.sum__evento('articulo', null, 'importado', v_motivo,
    jsonb_build_object('creados', n_cre, 'actualizados', n_act, 'ajustes', n_aj, 'errores', jsonb_array_length(v_err)));
  return jsonb_build_object('creados', n_cre, 'actualizados', n_act, 'sin_cambio', n_igual, 'ajustes', n_aj, 'errores', v_err);
end;
$$;

revoke all on function public.sum_articulos_importar(jsonb) from public, anon;
grant execute on function public.sum_articulos_importar(jsonb) to authenticated;

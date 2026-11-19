-- Boletas de salida: mientras están "pendiente_validacion" toman los datos del
-- chofer de su maestro (despacho_dev_choferes). Al pasar a despachado o
-- rechazado quedan congeladas (no se tocan).
--
-- Campos sincronizados:
--   chofer_nombre, chofer_cedula, snapshot.chofer.{nombre, cedula, placaCamion,
--   compania, cedulaFotoPath}.
--   placa_camion (columna) y snapshot.despacho.transportista solo si venían del
--   maestro (igual a su valor anterior); si el despacho tenía placa propia o la
--   boleta manual otra, se respetan.

create or replace function public.dd_choferes_sync_boletas_pendientes()
returns trigger
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_b record;
begin
  if (new.nombre, new.cedula, new.placa_camion, new.compania, new.cedula_foto_path)
     is not distinct from
     (old.nombre, old.cedula, old.placa_camion, old.compania, old.cedula_foto_path) then
    return new;
  end if;

  for v_b in
    update public.despacho_dev_boletas b
       set chofer_nombre = coalesce(new.nombre, ''),
           chofer_cedula = coalesce(new.cedula, ''),
           placa_camion = case
             when b.placa_camion is not distinct from old.placa_camion
               then coalesce(new.placa_camion, '')
             else b.placa_camion end,
           snapshot = jsonb_set(
             case
               when b.snapshot ? 'despacho'
                and b.snapshot->'despacho'->>'transportista' is not distinct from old.compania
                and coalesce(btrim(new.compania), '') <> ''
               then jsonb_set(b.snapshot, '{despacho,transportista}', to_jsonb(new.compania))
               else b.snapshot end,
             '{chofer}',
             coalesce(b.snapshot->'chofer', '{}'::jsonb) || jsonb_build_object(
               'nombre', new.nombre,
               'cedula', new.cedula,
               'placaCamion', case
                 when b.snapshot->'chofer'->>'placaCamion' is not distinct from old.placa_camion
                   then new.placa_camion
                 else b.snapshot->'chofer'->>'placaCamion' end,
               'compania', new.compania,
               'cedulaFotoPath', new.cedula_foto_path
             )
           )
     where b.estado = 'pendiente_validacion'
       and b.deleted_at is null
       and b.snapshot->'chofer'->>'id' = new.id::text
    returning b.id, b.tenant_id, b.company, b.bodega_id, b.numero_formateado
  loop
    perform public.dd_registrar_actividad(
      v_b.tenant_id, v_b.company, v_b.bodega_id,
      'boleta', v_b.id, 'boleta_chofer_actualizado',
      format('Boleta %s actualizada con el maestro del chofer', v_b.numero_formateado),
      jsonb_build_object('choferId', new.id)
    );
  end loop;

  return new;
end;
$function$;

drop trigger if exists dd_choferes_sync_boletas on public.despacho_dev_choferes;
create trigger dd_choferes_sync_boletas
  after update of nombre, cedula, placa_camion, compania, cedula_foto_path
  on public.despacho_dev_choferes
  for each row execute function public.dd_choferes_sync_boletas_pendientes();

-- Puesta al día de las boletas pendientes ya desfasadas (solo las de despacho,
-- con la misma regla de dd_generar_boleta para la placa del camión).
with fuente as (
  select b.id, c.nombre, c.cedula, c.placa_camion, c.compania, c.cedula_foto_path,
         coalesce(nullif(btrim(d.placa), ''), c.placa_camion) as placa_boleta,
         coalesce(nullif(btrim(c.compania), ''), d.transportista) as transportista
    from public.despacho_dev_boletas b
    join public.despacho_dev_despachos d on d.id = b.despacho_id
    join public.despacho_dev_choferes c on c.id::text = b.snapshot->'chofer'->>'id'
   where b.estado = 'pendiente_validacion'
     and b.deleted_at is null
     and (b.chofer_nombre is distinct from c.nombre
       or b.chofer_cedula is distinct from c.cedula
       or b.snapshot->'chofer'->>'nombre' is distinct from c.nombre
       or b.snapshot->'chofer'->>'cedula' is distinct from c.cedula
       or b.snapshot->'chofer'->>'placaCamion' is distinct from c.placa_camion
       or coalesce(b.snapshot->'chofer'->>'compania', '') is distinct from coalesce(c.compania, '')
       or b.snapshot->'chofer'->>'cedulaFotoPath' is distinct from c.cedula_foto_path)
)
update public.despacho_dev_boletas b
   set chofer_nombre = coalesce(f.nombre, ''),
       chofer_cedula = coalesce(f.cedula, ''),
       placa_camion = coalesce(f.placa_boleta, ''),
       snapshot = jsonb_set(
         jsonb_set(b.snapshot, '{despacho,transportista}', coalesce(to_jsonb(f.transportista), 'null'::jsonb)),
         '{chofer}',
         coalesce(b.snapshot->'chofer', '{}'::jsonb) || jsonb_build_object(
           'nombre', f.nombre, 'cedula', f.cedula, 'placaCamion', f.placa_camion,
           'compania', f.compania, 'cedulaFotoPath', f.cedula_foto_path
         )
       )
  from fuente f
 where b.id = f.id;

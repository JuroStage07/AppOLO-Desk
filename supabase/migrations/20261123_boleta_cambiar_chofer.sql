-- Boletas de salida: "Cambiar chofer".
--
-- Anula una boleta PENDIENTE de un despacho (estado 'anulada' + deleted_at) y
-- devuelve el despacho a 'chofer_pendiente' sin chofer, para que se le asigne
-- el chofer correcto y se genere una boleta nueva (con otro número y los datos
-- del maestro del chofer).
--
-- La boleta se DESPRENDE del despacho (despacho_id = null): hay un índice
-- único por despacho_id y dd_generar_boleta devuelve la existente si la hay.
-- Queda guardada (snapshot.eliminada) para auditoría.
--
-- Permiso: el botón en Desk exige `boletasCambiarChofer` (matriz de permisos).
-- Aquí se exige el scope del JWT, igual que validar/rechazar. El actor
-- (nombre/email del perfil de Firebase) llega del cliente y solo se guarda
-- como referencia en la actividad.

create or replace function public.dd_boleta_cambiar_chofer(
  p_boleta_id uuid,
  p_motivo text,
  p_actor jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_b public.despacho_dev_boletas%rowtype;
  v_d public.despacho_dev_despachos%rowtype;
  v_motivo text := btrim(coalesce(p_motivo, ''));
  v_actor jsonb := coalesce(p_actor, '{}'::jsonb);
begin
  select * into v_b from public.despacho_dev_boletas where id = p_boleta_id for update;
  if not found or v_b.deleted_at is not null then
    raise exception 'La boleta no existe.' using errcode = 'no_data_found';
  end if;

  perform public.dd_exigir_scope(v_b.tenant_id, v_b.company, v_b.bodega_id);

  if v_b.estado <> 'pendiente_validacion' then
    raise exception 'Solo se puede cambiar el chofer de una boleta pendiente de validación (estado actual: %).', v_b.estado
      using errcode = 'check_violation';
  end if;

  if v_b.despacho_id is null then
    raise exception 'La boleta es manual (sin despacho): anulala y generá una nueva.'
      using errcode = 'check_violation';
  end if;

  if char_length(v_motivo) < 10 then
    raise exception 'El motivo es obligatorio (mínimo 10 caracteres).'
      using errcode = 'check_violation';
  end if;

  select * into v_d from public.despacho_dev_despachos where id = v_b.despacho_id for update;

  update public.despacho_dev_boletas
     set estado = 'anulada',
         deleted_at = now(),
         despacho_id = null,
         snapshot = snapshot || jsonb_build_object('eliminada', jsonb_build_object(
           'motivo', v_motivo,
           'tipo', 'cambio_chofer',
           'despachoId', v_b.despacho_id,
           'por', auth.uid(),
           'actor', v_actor,
           'en', now()))
   where id = p_boleta_id;

  update public.despacho_dev_despachos
     set estado = 'chofer_pendiente',
         chofer_id = null,
         estado_motivo = null,
         updated_by = auth.uid()
   where id = v_b.despacho_id;

  perform public.dd_registrar_actividad(
    v_b.tenant_id, v_b.company, v_b.bodega_id,
    'boleta', p_boleta_id, 'boleta_eliminada',
    format('Boleta %s anulada por cambio de chofer', v_b.numero_formateado),
    jsonb_build_object('despachoId', v_b.despacho_id, 'motivo', v_motivo,
                       'choferAnterior', v_b.chofer_nombre, 'actor', v_actor)
  );

  perform public.dd_registrar_actividad(
    v_b.tenant_id, v_b.company, v_b.bodega_id,
    'despacho', v_b.despacho_id, 'despacho_chofer_pendiente',
    format('Despacho %s vuelve a chofer pendiente (boleta %s anulada, cambio de chofer)',
           coalesce(v_d.referencia, ''), v_b.numero_formateado),
    jsonb_build_object('estadoAnterior', v_d.estado, 'estadoNuevo', 'chofer_pendiente',
                       'motivo', v_motivo, 'actor', v_actor)
  );

  return jsonb_build_object(
    'boleta', v_b.numero_formateado,
    'despachoId', v_b.despacho_id,
    'referencia', v_d.referencia,
    'estado', 'chofer_pendiente'
  );
end;
$function$;

revoke all on function public.dd_boleta_cambiar_chofer(uuid, text, jsonb) from public, anon;
grant execute on function public.dd_boleta_cambiar_chofer(uuid, text, jsonb) to authenticated;

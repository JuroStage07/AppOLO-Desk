-- Despacho: «Corregir chofer y placa» antes de caseta.
--
-- Caso real: el despacho se finaliza (boleta pendiente de validación) pero el
-- camión no sale todavía; llega otro chofer u otro camión. Los encargados
-- corrigen chofer, placa del camión y placa del contenedor en un solo paso:
--   1. Si hay boleta pendiente, se anula (estado 'anulada', se desprende del
--      despacho y queda en snapshot.eliminada con tipo 'correccion_transporte').
--   2. Se actualizan chofer_id / placa / placa_contenedor del despacho.
--   3. Se genera la boleta nueva (otro número) con dd_generar_boleta.
-- La cédula viene del chofer elegido (catálogo despacho_dev_choferes).
--
-- NO toca finalized_at, tarimas, DUA ni el consumo MRP: la carga es la misma.
--
-- Estados permitidos: chofer_pendiente, completo, pendiente_validacion.
-- Con la boleta ya validada en caseta (despachado) o rechazada, no se corrige.
--
-- Permiso (se exige AQUÍ, no solo en el botón): `despachoCorregirTransporte`
-- en app_perfiles.permisos, o rol 'dev'. El rol 'administrativo' NO lo trae
-- implícito (igual que el catálogo de permisos de Desk/OLOso).

create or replace function public.dd_puede_corregir_transporte()
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce((
    select p.active and (
         p.role = 'dev'
      or p.permisos -> 'despachoCorregirTransporte' = 'true'::jsonb
    )
    from public.app_perfiles p
    where p.id = auth.uid()
  ), false);
$$;

create or replace function public.dd_despacho_corregir_transporte(
  p_despacho_id uuid,
  p_chofer_id uuid,
  p_placa text,
  p_placa_contenedor text,
  p_motivo text,
  p_actor jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_d        public.despacho_dev_despachos%rowtype;
  v_b        public.despacho_dev_boletas%rowtype;
  v_c_old    public.despacho_dev_choferes%rowtype;
  v_c_new    public.despacho_dev_choferes%rowtype;
  v_motivo   text := btrim(coalesce(p_motivo, ''));
  v_actor    jsonb := coalesce(p_actor, '{}'::jsonb);
  v_placa    text := upper(btrim(coalesce(p_placa, '')));
  v_placa_c  text;
  v_tiene_b  boolean := false;
  v_boleta   uuid;
  v_numero   text;
  v_antes    jsonb;
  v_despues  jsonb;
begin
  if not public.dd_puede_corregir_transporte() then
    raise exception 'No tenés permiso para corregir chofer y placa de despachos.'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_d from public.despacho_dev_despachos where id = p_despacho_id for update;
  if not found or v_d.deleted_at is not null then
    raise exception 'El despacho no existe.' using errcode = 'no_data_found';
  end if;

  perform public.dd_exigir_scope(v_d.tenant_id, v_d.company, v_d.bodega_id);

  if v_d.estado not in ('chofer_pendiente', 'completo', 'pendiente_validacion') then
    raise exception 'Solo se corrige chofer y placa antes de que caseta valide la boleta (estado actual: %).', v_d.estado
      using errcode = 'check_violation';
  end if;

  if char_length(v_motivo) < 10 then
    raise exception 'El motivo es obligatorio (mínimo 10 caracteres).'
      using errcode = 'check_violation';
  end if;

  if p_chofer_id is null then
    raise exception 'Elegí el chofer que se lleva el despacho.' using errcode = 'check_violation';
  end if;

  select * into v_c_new from public.despacho_dev_choferes where id = p_chofer_id;
  if not found
     or v_c_new.tenant_id <> v_d.tenant_id
     or v_c_new.company <> v_d.company
     or v_c_new.bodega_id <> v_d.bodega_id then
    raise exception 'El chofer elegido no existe en esta bodega.' using errcode = 'no_data_found';
  end if;

  if v_placa = '' then
    v_placa := upper(btrim(coalesce(v_c_new.placa_camion, '')));
  end if;
  if v_placa = '' then
    raise exception 'La placa del camión es obligatoria.' using errcode = 'check_violation';
  end if;

  -- null = dejar la del despacho; '' = sin contenedor (la columna es NOT NULL
  -- con default '').
  v_placa_c := case
    when p_placa_contenedor is null then coalesce(v_d.placa_contenedor, '')
    else upper(btrim(p_placa_contenedor))
  end;

  if v_d.chofer_id is not distinct from p_chofer_id
     and coalesce(upper(btrim(v_d.placa)), '') = v_placa
     and coalesce(upper(btrim(v_d.placa_contenedor)), '') = coalesce(v_placa_c, '') then
    raise exception 'No hay cambios: el chofer y las placas son los mismos.' using errcode = 'check_violation';
  end if;

  -- Boleta activa del despacho (si la hay) debe seguir pendiente.
  select * into v_b from public.despacho_dev_boletas
   where despacho_id = p_despacho_id and deleted_at is null
   for update;
  v_tiene_b := found;
  if v_tiene_b and v_b.estado <> 'pendiente_validacion' then
    raise exception 'La boleta % ya fue % en caseta: no se puede corregir.', v_b.numero_formateado,
      case v_b.estado when 'despachado' then 'validada' when 'rechazado' then 'rechazada' else v_b.estado end
      using errcode = 'check_violation';
  end if;

  if v_d.chofer_id is not null then
    select * into v_c_old from public.despacho_dev_choferes where id = v_d.chofer_id;
  end if;

  v_antes := jsonb_build_object(
    'choferId', v_d.chofer_id,
    'choferNombre', coalesce(v_b.chofer_nombre, v_c_old.nombre),
    'choferCedula', coalesce(v_b.chofer_cedula, v_c_old.cedula),
    'placa', v_d.placa,
    'placaContenedor', v_d.placa_contenedor,
    'boleta', v_b.numero_formateado
  );

  if v_tiene_b then
    update public.despacho_dev_boletas
       set estado = 'anulada',
           deleted_at = now(),
           despacho_id = null,
           snapshot = snapshot || jsonb_build_object('eliminada', jsonb_build_object(
             'motivo', v_motivo,
             'tipo', 'correccion_transporte',
             'despachoId', p_despacho_id,
             'por', auth.uid(),
             'actor', v_actor,
             'en', now()))
     where id = v_b.id;

    perform public.dd_registrar_actividad(
      v_b.tenant_id, v_b.company, v_b.bodega_id,
      'boleta', v_b.id, 'boleta_eliminada',
      format('Boleta %s anulada por corrección de chofer/placa', v_b.numero_formateado),
      jsonb_build_object('despachoId', p_despacho_id, 'motivo', v_motivo,
                         'choferAnterior', v_b.chofer_nombre, 'actor', v_actor)
    );
  end if;

  -- 'completo' es el paso previo a la boleta; dd_generar_boleta lo deja en
  -- pendiente_validacion.
  update public.despacho_dev_despachos
     set chofer_id = p_chofer_id,
         placa = v_placa,
         placa_contenedor = v_placa_c,
         estado = 'completo',
         estado_motivo = null,
         updated_by = auth.uid()
   where id = p_despacho_id;

  v_boleta := public.dd_generar_boleta(p_despacho_id);
  select numero_formateado into v_numero from public.despacho_dev_boletas where id = v_boleta;

  v_despues := jsonb_build_object(
    'choferId', p_chofer_id,
    'choferNombre', v_c_new.nombre,
    'choferCedula', v_c_new.cedula,
    'placa', v_placa,
    'placaContenedor', v_placa_c,
    'boleta', v_numero
  );

  perform public.dd_registrar_actividad(
    v_d.tenant_id, v_d.company, v_d.bodega_id,
    'despacho', p_despacho_id, 'despacho_transporte_corregido',
    format('Despacho %s: chofer/placa corregidos (boleta %s → %s)',
           coalesce(v_d.referencia, ''), coalesce(v_b.numero_formateado, 'sin boleta'), v_numero),
    jsonb_build_object('motivo', v_motivo, 'antes', v_antes, 'despues', v_despues, 'actor', v_actor)
  );

  return jsonb_build_object(
    'boletaId', v_boleta,
    'boleta', v_numero,
    'boletaAnulada', v_b.numero_formateado,
    'despachoId', p_despacho_id,
    'referencia', v_d.referencia,
    'estado', 'pendiente_validacion'
  );
end;
$$;

revoke all on function public.dd_puede_corregir_transporte() from public, anon;
revoke all on function public.dd_despacho_corregir_transporte(uuid, uuid, text, text, text, jsonb) from public, anon;
grant execute on function public.dd_puede_corregir_transporte() to authenticated;
grant execute on function public.dd_despacho_corregir_transporte(uuid, uuid, text, text, text, jsonb) to authenticated;

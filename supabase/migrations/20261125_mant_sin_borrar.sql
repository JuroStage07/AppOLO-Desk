-- Mantenimiento preventivo: "borrar" (anular OTs, desactivar zonas o planes)
-- queda solo para rol dev o el permiso explícito otsEliminar. Los roles
-- administrativo y el permiso `mantenimiento` ya no lo implican: crean, leen
-- y editan, pero no borran (pedido 25/11/2026: rcubero CRU sin delete).

create or replace function public.mant_puede_borrar() returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select coalesce((
    select p.active and (p.role = 'dev' or p.permisos -> 'otsEliminar' = 'true'::jsonb)
      from public.app_perfiles p where p.id = auth.uid()
  ), false);
$$;
revoke all on function public.mant_puede_borrar() from public, anon;
grant execute on function public.mant_puede_borrar() to authenticated;

create or replace function public.ot_puede(p_accion text) returns boolean
language sql stable security definer set search_path to 'public', 'pg_temp' as $$
  select case p_accion
    when 'ver' then public.app_puede('otsVer',
      array['mantenimiento', 'otsCrear', 'otsGestionar', 'otsFinalizar', 'otsEliminar', 'otsProgramado'])
    when 'crear' then public.app_puede('otsCrear', array['mantenimiento'])
    when 'gestionar' then public.app_puede('otsGestionar', array['mantenimiento'])
    when 'finalizar' then public.app_puede('otsFinalizar', array['mantenimiento'])
    when 'eliminar' then public.mant_puede_borrar()
    else false
  end;
$$;

-- Desactivar una zona (activo true -> false) también es "borrar".
create or replace function public.mant_zonas_no_borrar() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if old.activo and not new.activo and not public.mant_puede_borrar() then
    raise exception 'Desactivar una zona es como borrarla: solo rol dev o quien tenga «Eliminar OT».'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
drop trigger if exists mant_zonas_no_borrar on public.mant_zonas;
create trigger mant_zonas_no_borrar before update of activo on public.mant_zonas
  for each row execute function public.mant_zonas_no_borrar();

-- Desactivar un plan o quitarle líneas también es "borrar".
create or replace function public.mant_planes_no_borrar() returns trigger
language plpgsql security definer set search_path to 'public', 'pg_temp' as $$
begin
  if old.activo and not new.activo and not public.mant_puede_borrar() then
    raise exception 'Desactivar un plan es como borrarlo: solo rol dev o quien tenga «Eliminar OT».'
      using errcode = 'insufficient_privilege';
  end if;
  return new;
end;
$$;
drop trigger if exists mant_planes_no_borrar on public.mant_planes;
create trigger mant_planes_no_borrar before update of activo on public.mant_planes
  for each row execute function public.mant_planes_no_borrar();

drop trigger if exists mant_plan_items_no_borrar on public.mant_plan_items;
create trigger mant_plan_items_no_borrar before update of activo on public.mant_plan_items
  for each row execute function public.mant_planes_no_borrar();

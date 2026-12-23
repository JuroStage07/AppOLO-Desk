-- Cuando se corrige el DUA de un despacho, la boleta pendiente de validación
-- (que guarda una copia en snapshot.despacho) se actualiza sola. Las boletas
-- validadas, rechazadas o anuladas no se tocan.

create or replace function public.dd_boleta_sync_dua()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.despacho_dev_boletas b
     set snapshot = jsonb_set(
                      jsonb_set(coalesce(b.snapshot, '{}'::jsonb), '{despacho,numeroDua}',
                                to_jsonb(coalesce(new.numero_dua, '')), true),
                      '{despacho,conDua}', to_jsonb(coalesce(new.con_dua, 'No')), true),
         updated_at = now()
   where b.despacho_id = new.id
     and b.estado = 'pendiente_validacion'
     and b.deleted_at is null
     and b.snapshot ? 'despacho';
  return new;
end;
$$;

revoke all on function public.dd_boleta_sync_dua() from public, anon, authenticated;

drop trigger if exists dd_despachos_sync_dua_boleta on public.despacho_dev_despachos;
create trigger dd_despachos_sync_dua_boleta
after update of numero_dua, con_dua on public.despacho_dev_despachos
for each row
when (old.numero_dua is distinct from new.numero_dua or old.con_dua is distinct from new.con_dua)
execute function public.dd_boleta_sync_dua();

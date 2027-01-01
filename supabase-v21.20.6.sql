-- Radar V21.20.6 — Backup v2 com agenda relacional (snapshots + restauração transacional)
-- Execute no SQL Editor do projeto Supabase do Radar SOMENTE após aprovação
-- do Senhor Nike. Este arquivo NÃO apaga dados: adiciona uma coluna, amplia
-- um check e cria/substitui uma função. Idempotente: pode rodar de novo.
--
-- Sem este SQL, a V21.20.6 já funciona:
-- - o backup baixado (v2) inclui reservas/horários/mesas/movimentações;
-- - a restauração relacional usa sequência REST com rollback compensatório;
-- - os snapshots guardam só o estado (a Central/health marcam a agenda do
--   snapshot como indisponível, nunca como completa).
-- Com este SQL:
-- - snapshots passam a guardar o pacote relacional junto (coluna relational);
-- - a restauração relacional vira UMA transação (tudo ou nada) via RPC;
-- - snapshot "catch-up" (V21.20.4) entra no check de kind.

-- 1) Pacote relacional no snapshot ------------------------------------------
alter table public.radar_state_backups
  add column if not exists relational jsonb;

-- 2) kind catch-up (snapshot de recuperação ao acordar) ---------------------
alter table public.radar_state_backups
  drop constraint if exists radar_state_backups_kind_check;
alter table public.radar_state_backups
  add constraint radar_state_backups_kind_check
  check (kind in ('manual', 'daily', 'catch-up', 'pre-restore', 'pre-import'));

-- 3) Restauração relacional transacional ------------------------------------
-- p_payload: {"radar_booking_tables":[...], "radar_booking_slots":[...],
--             "radar_reservations":[...], "radar_inventory_movements":[...]}
-- Substitui as 4 tabelas dentro da transação da função: qualquer erro
-- desfaz tudo (a agenda anterior continua valendo). Só service_role executa.
create or replace function public.radar_restore_relational_backup(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  v_tables integer := 0; v_slots integer := 0;
  v_reservations integer := 0; v_movements integer := 0;
begin
  if p_payload is null or jsonb_typeof(p_payload) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'pacote relacional inválido');
  end if;
  -- Filhos antes dos pais (FK reservas -> mesas).
  delete from public.radar_reservations;
  delete from public.radar_booking_slots;
  delete from public.radar_booking_tables;
  delete from public.radar_inventory_movements;

  insert into public.radar_booking_tables (id, site_id, label, seats, active, created_at)
  select x.id, x.site_id, x.label, x.seats, coalesce(x.active, true),
         coalesce(x.created_at, now())
  from jsonb_to_recordset(coalesce(p_payload->'radar_booking_tables', '[]'::jsonb))
    as x(id text, site_id text, label text, seats integer, active boolean, created_at timestamptz);
  get diagnostics v_tables = row_count;

  -- id do slot é bigserial: não preservar (chave natural site+data+hora).
  insert into public.radar_booking_slots (site_id, slot_date, slot_time, mode, capacity, active)
  select x.site_id, x.slot_date, x.slot_time, x.mode, coalesce(x.capacity, 0),
         coalesce(x.active, true)
  from jsonb_to_recordset(coalesce(p_payload->'radar_booking_slots', '[]'::jsonb))
    as x(site_id text, slot_date date, slot_time time, mode text, capacity integer, active boolean);
  get diagnostics v_slots = row_count;

  insert into public.radar_reservations
    (id, site_id, customer_name, contact, email, slot_date, slot_time, people,
     mode, table_id, notes, dietary_restrictions, status, cancellation_token, created_at)
  select x.id, x.site_id, x.customer_name, x.contact, x.email, x.slot_date,
         x.slot_time, x.people, x.mode, x.table_id, x.notes,
         x.dietary_restrictions, coalesce(x.status, 'confirmed'),
         coalesce(x.cancellation_token, gen_random_uuid()),
         coalesce(x.created_at, now())
  from jsonb_to_recordset(coalesce(p_payload->'radar_reservations', '[]'::jsonb))
    as x(id uuid, site_id text, customer_name text, contact text, email text,
         slot_date date, slot_time time, people integer, mode text, table_id text,
         notes text, dietary_restrictions text, status text,
         cancellation_token uuid, created_at timestamptz);
  get diagnostics v_reservations = row_count;

  insert into public.radar_inventory_movements
    (id, site_id, item_name, cat, movement_type, delta, stock_before,
     stock_after, order_id, reason, created_at)
  select x.id, x.site_id, coalesce(x.item_name, ''), coalesce(x.cat, ''),
         x.movement_type, coalesce(x.delta, 0), x.stock_before, x.stock_after,
         x.order_id, coalesce(x.reason, ''), coalesce(x.created_at, now())
  from jsonb_to_recordset(coalesce(p_payload->'radar_inventory_movements', '[]'::jsonb))
    as x(id uuid, site_id text, item_name text, cat text, movement_type text,
         delta integer, stock_before integer, stock_after integer,
         order_id text, reason text, created_at timestamptz);
  get diagnostics v_movements = row_count;

  return jsonb_build_object('ok', true, 'counts', jsonb_build_object(
    'radar_booking_tables', v_tables,
    'radar_booking_slots', v_slots,
    'radar_reservations', v_reservations,
    'radar_inventory_movements', v_movements));
end; $$;
revoke all on function public.radar_restore_relational_backup(jsonb) from public, anon, authenticated;
grant execute on function public.radar_restore_relational_backup(jsonb) to service_role;

-- Conferência (somente leitura) depois de rodar:
-- select column_name from information_schema.columns
--  where table_schema='public' and table_name='radar_state_backups' and column_name='relational';
-- select proname from pg_proc where proname='radar_restore_relational_backup';

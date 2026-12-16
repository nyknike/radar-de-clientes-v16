-- Radar V21.16.0 — Sistema de reservas (Fase 3)
-- Execute no SQL Editor do projeto Supabase do Radar SOMENTE após aprovação.
-- Pré-requisito: supabase-setup.sql já aplicado (tabelas radar_booking_slots,
-- radar_booking_tables, radar_reservations e função radar_create_reservation).
-- Este arquivo NÃO apaga dados: só substitui/cria funções.
--
-- O que muda:
-- 1) radar_create_reservation ganha parâmetros OPCIONAIS de limite
--    (p_max_reservations_per_slot, p_max_people_per_reservation). Chamadas
--    antigas, sem esses parâmetros, continuam funcionando.
-- 2) Nova radar_reschedule_reservation: remarcação transacional pelo
--    cliente (com token) ou pelo painel (sem token, só service_role).
--    O horário antigo só é liberado quando o novo já está garantido:
--    em conflito, nada muda e a reserva original continua valendo.

-- 1) Criação com limites opcionais -------------------------------------------
create or replace function public.radar_create_reservation(
  p_site_id text, p_customer_name text, p_contact text, p_email text,
  p_slot_date date, p_slot_time time, p_people integer, p_mode text,
  p_table_id text default null, p_notes text default null, p_dietary_restrictions text default null,
  p_max_reservations_per_slot integer default null,
  p_max_people_per_reservation integer default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_slot public.radar_booking_slots%rowtype; v_used integer; v_count integer; v_table public.radar_booking_tables%rowtype; v_res public.radar_reservations%rowtype;
begin
  if p_people is null or p_people < 1 or p_people > 30 then return jsonb_build_object('ok',false,'error','Quantidade de pessoas inválida.'); end if;
  if p_max_people_per_reservation is not null and p_people > p_max_people_per_reservation then
    return jsonb_build_object('ok',false,'error','Este estabelecimento aceita no máximo '||p_max_people_per_reservation||' pessoa(s) por reserva.');
  end if;
  if p_mode not in ('capacity','tables') then return jsonb_build_object('ok',false,'error','Modo de reserva inválido.'); end if;
  perform pg_advisory_xact_lock(hashtext(p_site_id), hashtext(p_slot_date::text||' '||p_slot_time::text));
  select * into v_slot from public.radar_booking_slots where site_id=p_site_id and slot_date=p_slot_date and slot_time=p_slot_time and active=true for update;
  if not found then return jsonb_build_object('ok',false,'error','Este horário não está disponível. Escolha outro horário.'); end if;
  if v_slot.mode <> p_mode then return jsonb_build_object('ok',false,'error','O modo de reserva não corresponde à configuração do estabelecimento.'); end if;
  if p_max_reservations_per_slot is not null and p_max_reservations_per_slot > 0 then
    select count(*) into v_count from public.radar_reservations
      where site_id=p_site_id and slot_date=p_slot_date and slot_time=p_slot_time and status='confirmed';
    if v_count >= p_max_reservations_per_slot then
      return jsonb_build_object('ok',false,'error','Este horário atingiu o limite de reservas. Escolha outro horário.');
    end if;
  end if;
  if p_mode='capacity' then
    select coalesce(sum(people),0) into v_used from public.radar_reservations where site_id=p_site_id and slot_date=p_slot_date and slot_time=p_slot_time and status='confirmed';
    if v_used + p_people > v_slot.capacity then return jsonb_build_object('ok',false,'error','Não há capacidade suficiente neste horário.'); end if;
  else
    if p_table_id is null then return jsonb_build_object('ok',false,'error','Escolha uma mesa.'); end if;
    select * into v_table from public.radar_booking_tables where id=p_table_id and site_id=p_site_id and active=true for update;
    if not found or v_table.seats < p_people then return jsonb_build_object('ok',false,'error','A mesa selecionada não está disponível para essa quantidade de pessoas.'); end if;
    if exists(select 1 from public.radar_reservations where site_id=p_site_id and slot_date=p_slot_date and slot_time=p_slot_time and table_id=p_table_id and status='confirmed') then return jsonb_build_object('ok',false,'error','Essa mesa acabou de ser reservada. Escolha outra.'); end if;
  end if;
  insert into public.radar_reservations(site_id,customer_name,contact,email,slot_date,slot_time,people,mode,table_id,notes,dietary_restrictions)
  values(p_site_id,p_customer_name,p_contact,nullif(p_email,''),p_slot_date,p_slot_time,p_people,p_mode,p_table_id,nullif(p_notes,''),nullif(p_dietary_restrictions,'')) returning * into v_res;
  return jsonb_build_object('ok',true,'reservation',jsonb_build_object('id',v_res.id,'siteId',v_res.site_id,'name',v_res.customer_name,'contact',v_res.contact,'email',v_res.email,'date',v_res.slot_date,'time',v_res.slot_time,'people',v_res.people,'mode',v_res.mode,'tableId',v_res.table_id,'notes',v_res.notes,'dietaryRestrictions',v_res.dietary_restrictions,'status',v_res.status,'cancellationToken',v_res.cancellation_token,'createdAt',v_res.created_at));
end; $$;
revoke all on function public.radar_create_reservation(text,text,text,text,date,time,integer,text,text,text,text,integer,integer) from public, anon, authenticated;
grant execute on function public.radar_create_reservation(text,text,text,text,date,time,integer,text,text,text,text,integer,integer) to service_role;

-- 2) Remarcação transacional --------------------------------------------------
-- p_cancellation_token: obrigatório na remarcação do cliente; o painel chama
-- com null (a função só é executável pelo service_role do backend).
-- Campos de texto null = manter o valor atual.
create or replace function public.radar_reschedule_reservation(
  p_reservation_id uuid, p_site_id text, p_cancellation_token uuid,
  p_slot_date date, p_slot_time time, p_people integer,
  p_table_id text default null,
  p_customer_name text default null, p_contact text default null,
  p_email text default null, p_notes text default null,
  p_dietary_restrictions text default null,
  p_max_reservations_per_slot integer default null,
  p_max_people_per_reservation integer default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare v_res public.radar_reservations%rowtype; v_slot public.radar_booking_slots%rowtype;
        v_used integer; v_count integer; v_table public.radar_booking_tables%rowtype;
        v_same_slot boolean;
begin
  if p_people is null or p_people < 1 or p_people > 30 then return jsonb_build_object('ok',false,'error','Quantidade de pessoas inválida.'); end if;
  if p_max_people_per_reservation is not null and p_people > p_max_people_per_reservation then
    return jsonb_build_object('ok',false,'error','Este estabelecimento aceita no máximo '||p_max_people_per_reservation||' pessoa(s) por reserva.');
  end if;
  select * into v_res from public.radar_reservations where id=p_reservation_id for update;
  if not found or v_res.status <> 'confirmed'
     or (p_site_id is not null and v_res.site_id <> p_site_id)
     or (p_cancellation_token is not null and v_res.cancellation_token <> p_cancellation_token) then
    return jsonb_build_object('ok',false,'error','Reserva não encontrada, já cancelada ou código inválido.');
  end if;
  -- Serializa o horário de destino (e o de origem, em ordem estável).
  perform pg_advisory_xact_lock(hashtext(v_res.site_id), hashtext(p_slot_date::text||' '||p_slot_time::text));
  if v_res.slot_date <> p_slot_date or v_res.slot_time <> p_slot_time then
    perform pg_advisory_xact_lock(hashtext(v_res.site_id), hashtext(v_res.slot_date::text||' '||v_res.slot_time::text));
  end if;
  v_same_slot := (v_res.slot_date = p_slot_date and v_res.slot_time = p_slot_time);
  select * into v_slot from public.radar_booking_slots
    where site_id=v_res.site_id and slot_date=p_slot_date and slot_time=p_slot_time and active=true for update;
  if not found then return jsonb_build_object('ok',false,'error','Este horário não está disponível. Sua reserva original continua valendo.'); end if;
  if v_slot.mode <> v_res.mode then return jsonb_build_object('ok',false,'error','O modo de reserva deste horário é diferente. Sua reserva original continua valendo.'); end if;
  if p_max_reservations_per_slot is not null and p_max_reservations_per_slot > 0 and not v_same_slot then
    select count(*) into v_count from public.radar_reservations
      where site_id=v_res.site_id and slot_date=p_slot_date and slot_time=p_slot_time and status='confirmed' and id <> p_reservation_id;
    if v_count >= p_max_reservations_per_slot then
      return jsonb_build_object('ok',false,'error','Este horário atingiu o limite de reservas. Sua reserva original continua valendo.');
    end if;
  end if;
  if v_res.mode='capacity' then
    select coalesce(sum(people),0) into v_used from public.radar_reservations
      where site_id=v_res.site_id and slot_date=p_slot_date and slot_time=p_slot_time and status='confirmed' and id <> p_reservation_id;
    if v_used + p_people > v_slot.capacity then
      return jsonb_build_object('ok',false,'error','Não há capacidade suficiente neste horário. Sua reserva original continua valendo.');
    end if;
  else
    if p_table_id is null then return jsonb_build_object('ok',false,'error','Escolha uma mesa.'); end if;
    select * into v_table from public.radar_booking_tables where id=p_table_id and site_id=v_res.site_id and active=true for update;
    if not found or v_table.seats < p_people then
      return jsonb_build_object('ok',false,'error','A mesa selecionada não está disponível para essa quantidade de pessoas. Sua reserva original continua valendo.');
    end if;
    if exists(select 1 from public.radar_reservations
              where site_id=v_res.site_id and slot_date=p_slot_date and slot_time=p_slot_time
                and table_id=p_table_id and status='confirmed' and id <> p_reservation_id) then
      return jsonb_build_object('ok',false,'error','Essa mesa já está reservada neste horário. Sua reserva original continua valendo.');
    end if;
  end if;
  -- Só agora, com o destino garantido, a reserva é movida (mesma linha,
  -- mesmo código e mesmo token): o horário antigo é liberado uma única vez.
  update public.radar_reservations set
    slot_date=p_slot_date, slot_time=p_slot_time, people=p_people,
    table_id=case when v_res.mode='tables' then p_table_id else null end,
    customer_name=coalesce(nullif(p_customer_name,''), customer_name),
    contact=coalesce(nullif(p_contact,''), contact),
    email=coalesce(nullif(p_email,''), email),
    notes=coalesce(p_notes, notes),
    dietary_restrictions=coalesce(p_dietary_restrictions, dietary_restrictions)
  where id=p_reservation_id returning * into v_res;
  return jsonb_build_object('ok',true,'reservation',jsonb_build_object('id',v_res.id,'siteId',v_res.site_id,'name',v_res.customer_name,'contact',v_res.contact,'email',v_res.email,'date',v_res.slot_date,'time',v_res.slot_time,'people',v_res.people,'mode',v_res.mode,'tableId',v_res.table_id,'notes',v_res.notes,'dietaryRestrictions',v_res.dietary_restrictions,'status',v_res.status,'cancellationToken',v_res.cancellation_token,'createdAt',v_res.created_at));
end; $$;
revoke all on function public.radar_reschedule_reservation(uuid,text,uuid,date,time,integer,text,text,text,text,text,text,integer,integer) from public, anon, authenticated;
grant execute on function public.radar_reschedule_reservation(uuid,text,uuid,date,time,integer,text,text,text,text,text,text,integer,integer) to service_role;

-- Conferência rápida (somente leitura) depois de rodar:
-- select proname from pg_proc where proname in ('radar_create_reservation','radar_reschedule_reservation');
-- select table_name from information_schema.tables
--  where table_schema='public' and table_name in ('radar_booking_slots','radar_booking_tables','radar_reservations');

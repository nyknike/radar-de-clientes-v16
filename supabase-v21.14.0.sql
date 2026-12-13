-- Radar de Clientes V21.14.0 — Estoque e pedidos avançados (OPCIONAL)
-- Execute no SQL Editor do Supabase apenas se quiser a tabela-espelho de
-- auditoria das movimentações de estoque. O Radar funciona sem esta migração:
-- a fonte oficial do histórico é o estado persistido em public.radar_state.
-- Script idempotente: pode rodar mais de uma vez sem recriar nem apagar dados.

create table if not exists public.radar_inventory_movements (
  id uuid primary key,
  site_id text not null,
  item_name text not null default '',
  cat text not null default '',
  movement_type text not null check (movement_type in ('reserve','confirm','return','adjustment')),
  delta integer not null default 0,
  stock_before integer,
  stock_after integer,
  order_id text,
  reason text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists radar_inventory_movements_site_created_idx
  on public.radar_inventory_movements(site_id, created_at desc);

-- O navegador não acessa esta tabela. Apenas o backend, com a chave secreta
-- SUPABASE_SERVICE_ROLE_KEY guardada nas variáveis do Render.
alter table public.radar_inventory_movements enable row level security;
revoke all on table public.radar_inventory_movements from anon, authenticated;
grant all on table public.radar_inventory_movements to service_role;

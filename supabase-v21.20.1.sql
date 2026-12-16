-- Radar V21.20.1 — Backup e segurança: snapshots do estado
-- Execute no SQL Editor do projeto Supabase do Radar SOMENTE após aprovação
-- do Senhor Nike. Este arquivo NÃO apaga nem altera dados existentes: só
-- cria a tabela de snapshots. Sem ele, o Radar V21.20.1 funciona igual,
-- mas os snapshots automáticos/manais ficam indisponíveis (a Central
-- mostra o aviso) — o backup manual para baixar já funciona sem SQL.
--
-- O que é: cada snapshot é uma cópia completa do estado (o mesmo JSON da
-- linha radar_state) guardada FORA do estado principal, para não inflar a
-- linha que é regravada a cada pedido/reserva. O servidor cria snapshot
-- diário, antes de restaurar, antes de importação em lote de leads e quando
-- o dono pede na Central, mantendo só os 14 mais recentes (retenção
-- aplicada pelo servidor após cada criação).
--
-- Segurança: igual à radar_state — RLS ligado, sem acesso para anon/
-- authenticated; só o backend, com a chave service_role do Render, lê e
-- grava. Snapshot contém os mesmos dados sensíveis do estado (hashes de
-- senha, credenciais Mercado Pago criptografadas, leads): nunca exponha
-- esta tabela nem compartilhe a chave service_role.
--
-- IMPORTANTE: snapshot dentro do Supabase protege contra erro humano e
-- restauração errada, mas NÃO protege se o projeto Supabase for apagado.
-- A cópia de desastre é o backup criptografado baixado na Central e
-- guardado fora do Supabase (ver README-V21.20.1.txt).

create table if not exists public.radar_state_backups (
  id uuid primary key,
  kind text not null check (kind in ('manual', 'daily', 'pre-restore', 'pre-import')),
  created_at timestamptz not null default now(),
  radar_version text not null,
  counts jsonb not null default '{}'::jsonb,
  checksum text not null,
  state_bytes integer not null default 0 check (state_bytes >= 0),
  created_by text,
  state jsonb not null
);

create index if not exists radar_state_backups_created_at_idx
  on public.radar_state_backups (created_at desc);

alter table public.radar_state_backups enable row level security;
revoke all on table public.radar_state_backups from anon, authenticated;
grant all on table public.radar_state_backups to service_role;

-- Conferência (opcional, só leitura): deve listar a tabela criada.
-- select table_name from information_schema.tables
--  where table_schema = 'public' and table_name = 'radar_state_backups';

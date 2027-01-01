RADAR DE CLIENTES — V21.20.6 (local, aguardando o "sobe")
Backup v2 com agenda relacional

O QUE MUDA
- O backup baixado na Central agora é formato v2: além do estado completo
  (sites, pedidos, leads, usuários, credenciais Mercado Pago criptografadas),
  inclui as tabelas relacionais do Supabase: radar_reservations (reservas,
  com código de cancelamento), radar_booking_slots (horários),
  radar_booking_tables (mesas) e radar_inventory_movements (movimentações
  de estoque). Antes, num desastre, a agenda não voltava pelo backup.
- Cobertura honesta: se alguma tabela não puder ser lida, o arquivo sai
  marcado partial/unavailable com o motivo por tabela, a tela avisa na hora
  do download e a Central/health mostram o status do último backup/snapshot.
  Nunca sai marcado como completo sem estar completo.
- Prévia de restauração mostra contagens por tabela e avisos conforme o
  arquivo: v2 completo (agenda será substituída), parcial/indisponível
  (agenda atual preservada, nada é apagado) ou v1 antigo (sem agenda).
- Restauração: só pacote completo substitui as tabelas. Com o SQL novo
  rodado, é uma transação só (RPC radar_restore_relational_backup); sem ele,
  sequência REST com rollback compensatório (reaplica a agenda anterior em
  falha). Snapshot pré-restauração continua sendo criado antes, e a recusa
  anti-lockout do dono (V21.20.5) continua valendo.
- Snapshots automáticos/manuais levam o pacote relacional junto quando a
  coluna existe; sem a coluna, gravam só o estado e marcam a agenda do
  snapshot como indisponível (visível na Central).
- Backup antigo v1 continua restaurável (estado; agenda preservada).
- Design (style.css idêntico) e preços aprovados intocados.

SQL OPCIONAL (supabase-v21.20.6.sql) — NÃO executado, aguarda aprovação
Adiciona a coluna relational nos snapshots, inclui o kind catch-up no check
e cria a RPC transacional de restauração relacional. Sem ele tudo acima já
funciona, exceto snapshot com agenda e transação única na restauração.

LIMITES HONESTOS
- Provado em ambiente isolado com mock do Supabase; banco real não foi
  tocado. A primeira exportação/restauração real deve ser conferida pelo
  dono (prévia + contagens) antes de confiar num desastre.
- Estado e agenda não são uma transação única entre si: a agenda aplica
  primeiro (com rollback próprio) e o estado depois (com rollback da
  agenda se persistir falhar).
- Arquivo continua sensível (hashes, credenciais cifradas, reservas com
  código de cancelamento): padrão criptografado com senha do dono, guardada
  separada do arquivo.

SEGURANÇA INTEGRADA (auditoria cruzada V21.20.5)
Esta versão também carrega as correções da auditoria de segurança
cruzada feita após o deploy da V21.20.5 (que está no ar SEM elas):
id exato na demonstração, sem sequestro de venda de outro site,
rascunho não público e sem pedido, pipeline só com leads.manage,
logout revogando o cookie do segredo, throttle na troca de senha e
Origin estrangeira recusada em mutação por cookie. Limites por
desenho/decisão que continuam: usuário sem lista de sites enxerga
todos conforme o papel; quem tem o link público da demonstração pode
registrar aprovação com o id completo; health expõe contagens sem
segredo/host. Detalhe no relatório de segurança da V21.20.5.

RADAR DE CLIENTES — V21.20.7 (local, aguardando o "sobe")
Decisões finais de segurança da V21.20.6

O QUE MUDA
1) Acesso por site negado por padrão
- Dono continua com todos os sites (papel explícito).
- Gerente/atendente/visualizador só acessa sites com associação explícita:
  siteAccess "all" (todos, escolhido pelo dono), "selected" + siteIds
  (só os marcados) ou "none" (nenhum).
- siteIds null/omitido/vazio NÃO significa mais "todos os sites". Usuário
  antigo sem associação explícita perde o acesso amplo até o dono associar
  os sites na Central (Usuários e permissões). Criar usuário sem marcar
  sites nasce sem acesso a nenhum restaurante/pedido/reserva/lead/transação.
- Validação no servidor em todas as rotas administrativas (state, Central,
  relatórios/CSV, leads, pedidos, reservas, transações, sites, demonstração).

2) Aprovação de demonstração com token separado
- Antes: quem tinha o link público (ID completo da venda) aprovava sem
  login. Agora o ID sozinho não aprova nada.
- Ao enviar a demonstração, o servidor gera um token de aprovação de uso
  único, válido por 14 dias, guardado só como hash SHA-256. O link enviado
  ao cliente leva ?aprovacao=<token>; reenviar gera token novo e invalida
  o anterior. Token errado/expirado/reutilizado = 403 genérico, sem vazar
  dado. Registrar visualização continua público.
- Links antigos sem token continuam abrindo a demonstração, mas o botão
  de aprovar só funciona com link novo (reenviar a demonstração).

PRESERVADO
- Backup v2 com agenda relacional e compatibilidade com backup v1.
- Design (style.css idêntico), preços e funcionalidades comerciais.
- SQL supabase-v21.20.6.sql continua opcional e NÃO executado: sem ele o
  snapshot automático não guarda a agenda (marcado visível) e a restauração
  relacional usa REST + rollback. Com aprovação separada, ele adiciona a
  coluna relational aos snapshots, o kind catch-up e a RPC transacional
  radar_restore_relational_backup (só service_role).

TESTES
- Novo test/seguranca-v21207.test.js (unidade + HTTP): papéis sem
  associação negados em todas as rotas de dados, associados preservados,
  criação sem associação nasce sem acesso, token válido/inválido/expirado/
  reutilizado/invalidado por reenvio.
- Suíte completa e smoke: ver relatório da entrega.

RADAR DE CLIENTES — V21.14.0
Estoque e pedidos avançados (Fase 1 do roadmap)

O QUE MUDOU (sem mudar o design original)
1. Sincronização de estoque com Supabase: estoque, pedidos, histórico de
   movimentações e chaves anti-duplicado persistem junto do estado
   (radar_state). SQL opcional em supabase-v21.14.0.sql cria uma tabela-espelho
   de auditoria; o sistema funciona sem rodar esse SQL.
2. Baixa após confirmação: ao receber o pedido, o estoque é reservado (sai do
   disponível na hora, para não vender além do estoque); ao aceitar/preparar/
   concluir no painel, a baixa é consolidada no histórico.
3. Proteção contra pedidos duplicados: o carrinho novo envia um
   clientRequestId estável por tentativa; clique duplo/retry não cria outro
   pedido nem baixa o estoque de novo. Sites antigos sem o campo continuam
   funcionando normalmente.
4. Compras simultâneas: todas as mutações de pedido/estoque passam pela mesma
   fila serializada no servidor (validar -> baixar/devolver -> persistir).
   Limite conhecido: 1 instância do servidor.
5. Histórico de movimentações: reserva, baixa confirmada, devolução e ajuste
   manual registrados com item, variação, antes/depois, pedido, motivo e hora.
   Visível na aba "Estoque" do painel do estabelecimento.
6. Cancelamento e devolução: cancelar um pedido devolve o estoque uma única
   vez (cancelar de novo não devolve de novo). Pedido concluído cancelado no
   painel também devolve (devolução). Pedido cancelado não pode ser reaberto.
7. Painel auto-atualizado: pedidos/estoque/histórico atualizam sozinhos a cada
   15 segundos, pausando com a aba oculta ou durante uma edição.

COMO ATUALIZAR
- Substitua os arquivos do repositório pelo conteúdo desta pasta (raiz do repo,
  mantendo lib/, config/, docs/, test/). Preserve todas as variáveis de
  ambiente do Render. Build: npm install. Start: npm start.
- Opcional: rode supabase-v21.14.0.sql no SQL Editor do Supabase para ativar a
  tabela-espelho de movimentações. Não é obrigatório e não recria tabelas.
- Republicar os sites já publicados para o carrinho ganhar a proteção
  anti-duplicado (clientRequestId). Sites antigos continuam aceitos.
- Depois do deploy, confira GET /api/health com versão V21.14.0 e
  persistentStorage=true, e faça um pedido de teste com estoque controlado.

LIMITES CONHECIDOS
- A fila de pedidos é de 1 instância; várias instâncias exigiriam transação no
  banco. Pagamentos completos (Mercado Pago) são a Fase 2 (V21.15.0), fora
  desta versão.

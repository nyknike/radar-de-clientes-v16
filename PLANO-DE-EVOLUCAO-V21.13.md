# Plano de evolução — linha V21.13

## Estado inicial
V21.13.0 é uma preparação baseada na V21.12.0. Não inclui ainda as funcionalidades de pedidos adicionadas nas versões posteriores.

## Ordem sugerida de implementação
1. Diagnóstico e testes de regressão da base V21.12.0.
2. Preservação de preços explícitos no gerador/editor, com testes unitários e de integração.
3. Carrinho e validação de pedido no servidor.
4. Persistência de pedidos e proteção contra pedidos duplicados.
5. Gestão de estados de pedido no painel administrativo.
6. Reserva/baixa de estoque com operação atômica no banco.
7. Entrega e retirada, com validação dos dados necessários.
8. Pagamentos: checkout, confirmação assinada por webhook e idempotência.
9. Publicação/domínios: fluxo real, validação e diagnóstico.
10. Testes ponta a ponta e regressão de todos os recursos antigos.

## Critérios mínimos para cada etapa
- Não quebrar funcionalidades anteriores.
- Não confiar em preços, estoque ou totais enviados pelo navegador.
- Persistir alterações críticas no banco remoto.
- Lidar com concorrência e repetição de requisições.
- Cobrir sucesso, falha e estados intermediários com testes.
- Documentar limitações que ainda existirem.

## Não fazer nesta preparação
- Não ativar rotas ou interfaces incompletas.
- Não alterar esquema do Supabase.
- Não alterar credenciais ou variáveis de ambiente.
- Não migrar serviços ou trocar provedores.
- Não publicar automaticamente no Render.

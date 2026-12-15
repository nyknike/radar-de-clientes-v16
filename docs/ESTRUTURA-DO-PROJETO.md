# Estrutura do Radar de Clientes V21.15.0

## Aplicação
- `lib/payments.js` (+ cópia `payments.js` na raiz): Mercado Pago por restaurante — criptografia de credenciais, Pix/Checkout Pro, assinatura de webhook.
- `server.js`: servidor HTTP, endpoints, persistência e chamadas aos provedores.
- `index.html`, `app.js`, `style.css`: painel principal, pesquisa, pipeline, criador e editor.
- `admin.html`, `admin.js`: interface administrativa dos estabelecimentos.
- `logo.png`: identidade visual.

## Módulos
- `config/integrations.js`: estado e testes de conectividade dos provedores.
- `lib/site-builder.js`: normalização de conteúdo gerado por IA.
- `lib/order-utils.js`: normalização de nomes, parsing monetário e validação de pedidos.
- `integrations.js`, `site-builder.js`, `order-utils.js`: cópias de compatibilidade preservadas.

Os caminhos canônicos importados pelo `server.js` são `config/integrations.js`,
`lib/site-builder.js` e `lib/order-utils.js`.

## Persistência e infraestrutura
- `supabase-setup.sql`: estrutura `radar_state` e objetos de reservas/RPC.
- `supabase-v21.14.0.sql`: migração opcional da tabela-espelho de movimentações de estoque.
- `render.yaml`: configuração de referência do serviço Render.
- `package.json`: dependências e comandos.
- `test/`: testes automatizados Node.js.
- `docs/history/`: changelogs, READMEs e notas de versões anteriores.

## Regra de manutenção
Não mover arquivos de runtime sem atualizar imports, caminhos estáticos, configuração
do Render e testes estruturais na mesma alteração.

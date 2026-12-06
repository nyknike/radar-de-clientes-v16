# Estrutura do Radar de Clientes — V21.13.0

## Princípio
A aplicação funcional da V21.12.0 é a base. Novos recursos devem ser adicionados sem reescrever ou remover funcionalidades existentes.

## Mapa atual
- `server.js`: servidor Express, API, autenticação/validação de requisições e integração com serviços.
- `app.js`: interface principal do Radar, criação e edição de projetos.
- `admin.js` / `admin.html`: painel administrativo.
- `index.html` / `style.css`: estrutura e estilos da interface.
- `lib/site-builder.js`: normalização e validação dos dados estruturados gerados por IA.
- `config/integrations.js`: diagnóstico e teste das integrações.
- `integrations.js`: cópia de compatibilidade mantida pela versão estável.
- `supabase-setup.sql`: estrutura SQL existente.
- `test/`: testes automatizados existentes.
- `render.yaml`: configuração de serviço Render existente.

## Organização proposta para evoluções
Os módulos abaixo são destinos planejados. Não foram criados como código funcional nesta versão:
- `lib/orders/`: regras de pedidos, carrinho e validação de itens.
- `lib/inventory/`: regras de estoque e disponibilidade.
- `lib/payments/`: fluxo de pagamentos e confirmação por webhook.
- `lib/publishing/`: publicação e gestão de sites/domínios.
- `lib/reservations/`: regras de reservas.
- `routes/`: rotas Express separadas por domínio, somente quando a extração puder ser feita com segurança.
- `services/`: integrações externas e serviços de aplicação.
- `docs/`: arquitetura, decisões, plano e histórico.

## Regras de dependência
1. Interface não calcula saldo, preço final, estoque ou estado definitivo de pedidos.
2. Regras comerciais e validações críticas ficam no servidor.
3. Segredos permanecem nas variáveis de ambiente do Render; nunca no frontend ou no repositório.
4. A IA fornece dados estruturados; não executar HTML, CSS ou JavaScript arbitrário gerado pelo modelo.
5. Operações que alteram dados persistentes precisam de validação no servidor e proteção contra duplicidade/concorrência.
6. Mudanças no SQL exigem migração documentada e compatível com dados existentes.
7. Não duplicar a mesma regra em `server.js`, frontend e módulos auxiliares.

## Processo de mudança
- Uma funcionalidade por etapa.
- Registrar arquivos alterados e comportamento esperado.
- Criar/atualizar testes junto com a implementação.
- Executar `npm run check` e `npm test`.
- Testar integração real em ambiente controlado antes de produção.
- Não declarar concluído o que não foi testado.

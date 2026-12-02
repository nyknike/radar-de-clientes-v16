RADAR DE CLIENTES — V21.13.2
ORGANIZAÇÃO, ESTABILIDADE E VALIDAÇÃO

BASE
Esta versão parte do pacote V21.13.1-REPARADO-RENDER enviado pelo usuário.
O objetivo é manter as funções existentes, padronizar a organização e reforçar
as verificações locais sem apagar integrações, dados ou configurações.

ESTRUTURA
- server.js: API Express e integração com serviços externos.
- app.js / index.html / style.css: aplicação principal e editor.
- admin.js / admin.html: painel administrativo.
- config/integrations.js: diagnóstico das integrações.
- lib/site-builder.js: normalização segura de dados de sites gerados por IA.
- lib/order-utils.js: validação de itens, preços e estoque dos pedidos.
- integrations.js, site-builder.js e order-utils.js na raiz: cópias de compatibilidade
  preservadas; os módulos canônicos usados pelo servidor ficam em config/ e lib/.
- docs/history/: documentação histórica de versões anteriores.
- test/: testes automatizados locais.

ATUALIZAÇÃO SEGURA
1. Faça backup do repositório e do banco Supabase.
2. Preserve todas as variáveis existentes no Render. Não copie segredos para arquivos.
3. Confira o comando de build e start configurado no serviço Render.
4. Instale dependências com npm install (ou o gerenciador já configurado no serviço).
5. Execute npm run check e npm test.
6. Só então autorize o deploy. Após o deploy, confira /api/health e os fluxos descritos
   em docs/VALIDACAO-E-PENDENCIAS.md.

IMPORTANTE
Os testes locais não comprovam acesso real ao Supabase, OpenRouter, Cloudflare Pages,
Cloudflare Workers AI ou Mercado Pago. O pacote não foi implantado no Render.
Não execute SQL nem recrie a tabela radar_state como parte desta atualização.

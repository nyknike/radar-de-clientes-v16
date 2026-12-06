RADAR DE CLIENTES — V21.13.0
BASE ORGANIZADA PARA EVOLUÇÕES FUTURAS

OBJETIVO
Esta versão estabelece uma base organizada para receber as próximas melhorias do Radar de Clientes.
Ela parte diretamente do código da V21.12.0, versão que o usuário confirmou estar funcionando.

O QUE FOI FEITO NESTA PREPARAÇÃO
- Mantida a aplicação da V21.12.0 como base funcional.
- Atualizados apenas os metadados de versão para V21.13.0.
- Criada documentação de arquitetura, mapa de módulos, plano de evolução e regras de integração.
- Nenhum recurso novo de pedidos/carrinho foi ativado nesta preparação.
- Nenhuma variável de ambiente, chave, integração ou estrutura de banco foi alterada.

IMPORTANTE
Esta é uma versão de preparação, não a entrega final de todos os recursos planejados.
Os recursos futuros serão implementados em etapas pequenas, com testes antes de integrar à aplicação.

TESTES
Execute:
  npm run check
  npm test

DEPLOY
Não publicar automaticamente. Antes de substituir qualquer código no GitHub/Render:
1. revisar o diff;
2. confirmar que os testes passaram;
3. fazer backup da versão estável;
4. obter autorização explícita para deploy.

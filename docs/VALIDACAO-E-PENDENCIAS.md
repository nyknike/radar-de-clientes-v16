# Validação e pendências — V21.14.0

## Executado nesta sessão
- Integridade estrutural do ZIP original: aprovada.
- Verificação de sintaxe JavaScript: aprovada com Node.js 22.
- `npm run check`: aprovado.
- `npm test`: 21/21 aprovados.

## Não executado
- `npm install` excedeu o limite de tempo do ambiente. Assim, não foi possível iniciar
o Express nem executar testes HTTP locais nesta sessão.
- Não foram fornecidas credenciais para testar Supabase, OpenRouter, Cloudflare ou Mercado Pago.
- Não houve deploy no Render nem validação no domínio público.

## Pendências técnicas identificadas no código-base
1. **Pedidos e concorrência:** `orderMutationQueue` serializa alterações apenas dentro de
um processo Node. Com mais de uma instância, a fila não coordena os processos. A
persistência do documento `radar_state` também não equivale a uma transação de estoque
por pedido. Evolução recomendada: RPC transacional no Supabase com chave de idempotência.
2. **Mercado Pago:** `/api/payment/webhook` apenas registra o recebimento e responde 200;
não valida assinatura nem consulta/atualiza o pagamento. Não tratar o retorno do checkout
como confirmação financeira.
3. **Domínios:** (atualizado na V21.18.0) cadastro validado/único, instruções DNS,
verificação DNS/HTTPS e roteamento por Host implementados; comprar o domínio, criar
o DNS no provedor do cliente e emitir o certificado na hospedagem continuam externos.
4. **Reservas:** confirmação depende da função SQL `radar_create_reservation` e das tabelas
configuradas em `supabase-setup.sql`.
5. **Publicação Cloudflare:** depende de `wrangler`, token, Account ID e Pages Project reais.
6. **IA:** geração e edição dependem da chave, cota e disponibilidade do modelo OpenRouter.
Geração de imagens depende do token e permissões Workers AI.

## Checklist pós-deploy
- `GET /api/health`: `ok=true`, versão `V21.14.0`, `persistentStorage=true`.
- `GET /api/integrations/status`: conferir somente os indicadores de configuração.
- Entrar no painel e validar leitura/gravação sem perder dados existentes.
- Criar, salvar, editar e abrir prévia de um site.
- Publicar uma página de teste na Cloudflare Pages.
- Fazer pedido de teste com estoque controlado e verificar registro/baixa no painel.
- Testar recusa de produto inativo e estoque insuficiente.
- Testar reserva apenas depois de confirmar as tabelas e RPC no Supabase.
- Testar Mercado Pago em sandbox; não marcar pagamento como aprovado sem confirmação
consultada e validada pelo servidor.

**Nenhum dos itens pós-deploy foi executado nesta sessão.**

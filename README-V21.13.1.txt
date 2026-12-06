RADAR DE CLIENTES — V21.13.1
CARDÁPIO AVANÇADO E PEDIDOS

BASE
Evolução da V21.12.0, preservando o gerador/editor, projetos, prévia, publicação, reservas, imagens, módulos e integrações existentes.

RECURSOS INCORPORADOS
- Geração contextual de sites e preservação somente dos preços explicitamente informados no briefing.
- Carrinho em sites com envio do pedido ao servidor Radar antes de continuar pelo WhatsApp.
- Validação no servidor do estabelecimento, produtos, preços cadastrados, disponibilidade e estoque.
- Recusa de produtos inativos, sem preço confirmado ou com estoque insuficiente.
- Registro do pedido e baixa do estoque controlado no estado persistente.
- Painel administrativo com consulta e atualização do estado dos pedidos.
- Proteção administrativa no teste de conexão da IA.
- Verificações estruturais e testes automatizados ampliados.

LIMITAÇÕES QUE NÃO DEVEM SER CONFUNDIDAS COM RECURSOS PRONTOS
- A fila de pedidos coordena apenas uma instância Node; ainda precisa de transação atômica e idempotência no Supabase para escala/múltiplas instâncias.
- O registro de pedido não confirma pagamento nem aceitação pelo estabelecimento.
- Webhook Mercado Pago ainda precisa validar assinatura e consultar/atualizar o pagamento.
- Conexão automática de domínio retorna 501 e não está implementada.
- Reservas dependem da RPC e tabelas Supabase existentes.
- Publicação Cloudflare e IA dependem de credenciais e permissões reais.

VALIDAÇÃO
Execute `npm run check` e `npm test`. Testes locais não substituem teste com credenciais reais nem deploy no Render.

SEGURANÇA
Não substitua variáveis de ambiente, chaves, dados ou tabelas existentes. Não inclua .env. Não publique no Render sem autorização explícita.

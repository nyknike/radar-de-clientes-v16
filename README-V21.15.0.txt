RADAR DE CLIENTES — V21.15.0
Fase 2: Pagamentos completos (Mercado Pago por restaurante)

O QUE MUDA
- Cada restaurante conecta a PRÓPRIA conta Mercado Pago no painel do
  estabelecimento. O dinheiro dos pedidos cai DIRETO na conta dele.
  A plataforma (Radar/Senhor Nike) nunca recebe nem repassa dinheiro.
- No carrinho do site gerado, quando a conta está conectada, o cliente
  escolhe: Pix (QR Code + Copia e Cola na hora), Cartão (Checkout Pro do
  Mercado Pago) ou combinar pelo WhatsApp (fluxo manual de sempre).
- O total é sempre calculado no servidor a partir do cardápio. Preço
  vindo do navegador é ignorado.
- A confirmação vem do webhook do Mercado Pago (assinatura validada com o
  segredo daquele restaurante + consulta à API). Pagamento aprovado aceita
  o pedido e consolida a baixa de estoque uma única vez. Webhook repetido
  não baixa de novo.
- Pix expirado (30 minutos), pagamento rejeitado/cancelado ou estornado:
  o pedido é cancelado e a reserva de estoque é devolvida uma única vez.
  O cliente faz um novo pedido se quiser tentar de novo.
- Painel do estabelecimento ganha a aba "Pagamentos" (histórico de
  transações) e a seção de conexão da conta. Credenciais ficam
  criptografadas no servidor e nunca são exibidas de volta.
- Site sem conta conectada: nada muda, pedido manual/WhatsApp como antes.
- A cobrança antiga na conta da plataforma foi desativada.

PASSO A PASSO — SENHOR NIKE (Render, uma vez)
1. Gere uma chave de 32 bytes, por exemplo no terminal:
     openssl rand -hex 32
   Guarde essa chave em local seguro. Se ela for perdida/trocada, as
   contas conectadas precisam ser reconectadas (os tokens guardados não
   poderão ser lidos).
2. No Render, nas variáveis de ambiente do serviço, configure:
     PAYMENT_CREDENTIALS_KEY = <a chave gerada>
     PUBLIC_BASE_URL = https://radar-de-clientes-v16.onrender.com
   (MP_ACCESS_TOKEN não é mais usado; pode remover.)
3. Suba esta versão (GitHub) e confira /api/health = V21.15.0 com
   payments.enabled = true.
4. Republique os sites já publicados para o carrinho ganhar as opções
   Pix/cartão. Sites antigos continuam no fluxo manual.

PASSO A PASSO — RESTAURANTE (cada cliente, na conta dele)
1. Tenha uma conta Mercado Pago de vendedor com chave Pix cadastrada
   (sem chave Pix, a opção Pix não funciona).
2. Em Mercado Pago Developers > Suas integrações, crie uma aplicação
   (Pagamentos online / Checkout Pro).
3. Comece pelas credenciais de TESTE: copie o access token de teste.
4. Na aplicação, em Webhooks > Configurar notificações, cadastre a URL
   mostrada no painel do estabelecimento (evento "Pagamentos"), salve e
   copie a assinatura secreta gerada.
5. No painel do estabelecimento do Radar (aba/seção Pagamentos), cole o
   access token e o segredo de webhook e clique em "Conectar minha conta
   Mercado Pago". O painel mostra se a conta é de teste ou produção.
6. Faça um pedido de teste no site, pague o Pix de teste e confira no
   painel: transação aprovada, pedido aceito e estoque baixado.
7. Só depois repita com as credenciais de PRODUÇÃO (token APP_USR-...)
   e o webhook em modo produção.

OBSERVAÇÕES
- Taxas do Mercado Pago são da conta do restaurante; confira a tabela
  atual no painel dele antes de precificar implantação/mensalidade.
- Nunca envie access token ou segredo de webhook por chat/WhatsApp.
  Eles só são colados no painel do estabelecimento.
- OAuth de marketplace (conectar sem colar token) fica para uma evolução
  futura: exige aplicação da plataforma com client_id/secret e redirect
  URI cadastrados. A estrutura já guarda a origem da conexão para migrar.

DETALHES TÉCNICOS: consulte CHANGELOG-V21.15.0.txt.

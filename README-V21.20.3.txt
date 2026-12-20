RADAR V21.20.3 — DOMÍNIO AUTOMÁTICO
===================================

O que é: assim que o cliente pagar, o domínio dele é registrado, apontado
e conectado ao site automaticamente, sem trabalho manual do dono.

Decisão registrada: a parte de pagamento/recebimento fica por ÚLTIMO.
Esta versão não inventa checkout novo: ela cria o caminho completo
(provisionDomain) que o evento "pagamento confirmado" vai chamar.
Enquanto o pagamento não existe, só o dono dispara o mesmo caminho pelo
painel (aba final do editor → "Domínio automático"), com confirmação
explícita porque registrar gasta dinheiro de verdade.

COMO FUNCIONA
-------------
1. Busca: nome → disponibilidade e preço reais do registrador (sem cobrar).
2. Travas antes de gastar: domínio ocupado aborta; preço acima do teto
   (RADAR_DOMAIN_MAX_PRICE, padrão US$ 25) aborta; domínio premium fora
   por padrão; só extensões permitidas (RADAR_DOMAIN_ALLOWED_TLDS).
3. Registro: uma única vez, idempotente por site+domínio. Disparo duplo
   (clique repetido, webhook repetido) nunca registra/cobra duas vezes.
   Registro de domínio é irreversível e sem reembolso no provedor.
4. DNS: raiz e www apontam para o Radar automaticamente; o roteamento
   por Host (V21.18.0) entrega o site certo.
5. Status honesto: registrando → propagando → ativo (só depois da
   verificação de DNS/HTTPS) ou erro com motivo. Falha depois do
   registro nunca tenta registrar de novo: "Retomar" só refaz as etapas
   seguras (DNS/verificação).
6. Expiração: data guardada, alerta na Central 30/7 dias antes e no
   vencimento. Renovação automática DESLIGADA por padrão; só o dono
   liga, sabendo que o registrador cobrará sozinho.

Sem credencial do registrador: recurso desligado com erro claro em
português e o resto do Radar intacto (pedido, reserva, painel). O
caminho manual (cadastrar domínio + DNS guiado) continua existindo.

PROVEDORES (interface única, plugável por variável de ambiente)
----------------------------------------------------------------
Principal — Cloudflare Registrar (API beta):
  - RADAR_REGISTRAR_PROVIDER=cloudflare
  - CLOUDFLARE_ACCOUNT_ID=<id da conta>
  - CLOUDFLARE_REGISTRAR_API_TOKEN=<token com permissão Registrar>
    (se vazio, reaproveita CLOUDFLARE_API_TOKEN)
  - Na conta Cloudflare: método de pagamento padrão válido (é dele que
    sai a cobrança), contato registrante padrão configurado e aceite do
    acordo de registro de domínios.
  - Token: dash.cloudflare.com → perfil → API Tokens → criar token com
    permissão de Registrar (e Zone/DNS para o apontamento automático).

Alternativa — Porkbun (saldo pré-pago):
  - RADAR_REGISTRAR_PROVIDER=porkbun
  - PORKBUN_API_KEY= / PORKBUN_SECRET_API_KEY= (porkbun.com/account/api)
  - Saldo pré-pago na conta; o registro desconta do saldo.
  - Renovação automática no Porkbun é ligada no painel da conta deles;
    o Radar continua alertando 30/7 dias.

Travas configuráveis:
  - RADAR_DOMAIN_MAX_PRICE=25        (teto por domínio, em USD)
  - RADAR_DOMAIN_ALLOWED_TLDS=com,net,org,store,site,online
  - RADAR_DOMAIN_ALLOW_PREMIUM=      (1 libera premium; padrão desligado)

Segredo nunca vai no código, no zip, em log ou em resposta da API: só
nas variáveis de ambiente do servidor (Render → Environment).

LIMITES HONESTOS
----------------
- .com.br NÃO entra nesta automação: é pelo Registro.br, com regras e
  titular próprios. Para .com.br continua o caminho manual guiado.
- Extensões suportadas dependem do provedor (a Cloudflare vende um
  conjunto curado pela API beta; o Porkbun tem o catálogo dele).
- A conta do registrador e o cartão/saldo dela precisam de TITULAR
  ADULTO. O sistema automatiza o trabalho inteiro, mas não contorna a
  regra de quem guarda o dinheiro — mesma situação do recebimento.
- O certificado HTTPS continua dependendo da hospedagem (adicionar o
  domínio no Render) e da propagação; o Radar nunca marca "ativo" antes
  da verificação real de DNS + HTTPS.
- Nada foi testado com registrador real/conta real nesta versão: tudo
  com mock local. A primeira ativação real deve ser um domínio barato,
  conferindo registro, DNS, HTTPS e a cobrança na conta.

PERMISSÃO
---------
Registrar domínio é só do dono (permissão domains.provision no
servidor). Gerente/atendente/visualizador recebem 403 na busca, no
registro e na renovação automática.

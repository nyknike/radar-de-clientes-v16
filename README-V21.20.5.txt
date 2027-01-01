RADAR V21.20.5 — CORREÇÕES DE VALIDAÇÃO
========================================

O que é: correções seguras dos problemas encontrados na Operação de
Validação da V21.20.4 (backup/segurança, pedidos/reservas,
pagamentos/domínios, mobile/comercial). Design preservado:
style.css idêntico ao da V21.20.4. Sem SQL novo. Preços intocados.
Versão preparada LOCALMENTE: nada foi subido, publicado ou rodado em
conta externa. Só vale depois do "sobe" do dono + republicação em
lote dos sites (o carrinho novo só chega aos sites republicados).

O que mudou:
1. Arquivos internos fora do alcance público: só index.html,
   admin.html, app.js, admin.js, style.css e logo.png são servidos.
   /server.js, /lib/*, /test/*, *.sql, docs e package.json dão 404
   sem login. Painel e site gerado continuam iguais.
2. Reservas cross-origin: disponibilidade (GET), criar, cancelar e
   remarcar liberados no CORS como os pedidos já eram — site em
   domínio próprio volta a reservar.
3. Fuso das reservas: o horário do slot é interpretado em
   America/Sao_Paulo (variável RADAR_TIMEZONE troca), inclusive o
   "hoje" da disponibilidade. Servidor em UTC não corta mais a
   reserva do mesmo dia. Data inexistente (31/02) é recusada.
4. Proxy/rate-limit: trust proxy de 1 hop atrás do proxy confiável
   (Render); RADAR_TRUST_PROXY=0 desliga — use desligado se o
   servidor ficar exposto direto, sem proxy, porque aí o
   X-Forwarded-For seria forjável. Intake limita por site+IP e o
   throttle de login passa a enxergar o IP real (atacante não tranca
   o dono de outro IP).
5. Mercado Pago (só mock testado): Pix/checkout pendente vencido não
   é reaproveitado; X-Idempotency-Key determinística por
   site+pedido+método (retry não cria segundo Pix pagável); conta de
   teste usa sandbox_init_point. Dinheiro continua caindo direto na
   conta de cada restaurante.
6. Domínio automático (só mock testado, nenhum registro real):
   "registrado" (preço, vencimento, registeredAt) é persistido
   imediatamente após registrar e antes do DNS; retomada com
   registro prévio pula a disponibilidade e vai direto ao DNS (nunca
   "ocupado" para domínio já pago). Teto rígido de US$ 25:
   RADAR_DOMAIN_MAX_PRICE só pode baixar; cotação em moeda diferente
   de USD aborta antes de registrar.
7. Backup/restauração: restauração sem usuário dono ativo e sem
   segredo administrativo ligado é recusada com mensagem clara (não
   tranca o dono para fora). A prévia avisa que reservas
   relacionais/agenda NÃO voltam pelo backup, que credenciais voltam
   no tempo (senha/códigos/legado) e que estado × tabela podem
   divergir. lastExportAt só é marcado após o envio concluir e a
   persistência conferir. Parâmetros scrypt forjados são recusados
   no login e na importação. Data futura além da tolerância conta
   como atrasada/inválida (não suprime catch-up nem alerta).
8. Pedido: mesmo clientRequestId com conteúdo diferente = 409 claro;
   duplicado de pedido cancelado = erro orientando novo pedido (o
   carrinho gera novo id). Preço "1.200" vale 1200 no carrinho e no
   servidor.
9. Painel/leads: autosave só exibe "salvo" após confirmação do
   servidor (erro visível se falhar). CSV com cabeçalho de 1 coluna
   (nome/empresa) não vira lead; dedupe funciona quando um lado não
   tem contato, sem fundir homônimos com contatos distintos.
10. GET /api/state recortado por permissão: sem leads.manage não
    recebe pipeline (sales), clientData, eventos nem transações/
    configs de pagamento de todos; siteIds continuam respeitados.
    Health público enxuto: leads só com total (sem byStatus/
    byPriority); ok, versão, storage, sites publicados e backup
    (snapshot/export) continuam para a vigilância.

Limites honestos: Mercado Pago e registrador continuam validados só
com mock — nenhum pagamento/registro real foi feito. Reservas
relacionais continuam fora do backup (aviso na prévia; formato v2
fica para depois). Código sozinho não impede pausa do Supabase nem
sono do Render no plano grátis.

Variáveis novas/opcionais: RADAR_TIMEZONE (padrão
America/Sao_Paulo), RADAR_TRUST_PROXY (padrão 1 hop; 0 desliga).
Nenhuma obrigatória nova.

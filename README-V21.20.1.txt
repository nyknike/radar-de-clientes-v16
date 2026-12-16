RADAR DE CLIENTES — V21.20.1
Backup e segurança (exportação/restauração, snapshots, headers, recuperação do dono)

Por que esta versão existe
--------------------------
Até a V21.20.0, tudo vivia numa única linha radar_state no Supabase, sem
exportação nem restauração pelo Radar: se o projeto fosse apagado ou o
estado corrompido, não havia cópia recuperável pelo painel. Esta versão
fecha esse buraco (apontado no check-up de venda da V21.20.0) e endurece a
segurança com headers e recuperação do dono sem e-mail. Nada do visual ou
das funções anteriores muda: carrinho/pedidos/estoque, Mercado Pago,
reservas/remarcação, editor, publicação/domínios, leads, Central/usuários
e o site gerado continuam como estavam (style.css idêntico).

1. Backup completo para baixar (só o dono)
-----------------------------------------
Na Central de gerenciamento, área "💾 Backup e segurança" (só aparece para
o dono; o servidor nega gerente/atendente/visualizador e quem não entrou):

- "Baixar backup criptografado": você define uma senha (mín. 10 caracteres)
  só para aquele arquivo. O backup é criptografado com AES-256-GCM e chave
  derivada da senha via scrypt, com salt e IV únicos por arquivo. A senha
  NÃO é guardada em lugar nenhum: sem ela, o backup não abre — nem pelo
  Radar, nem por suporte. Guarde a senha separada do arquivo (papel ou
  gerenciador de senhas), nunca junto dele.
- "Baixar sem senha (risco)": existe para emergência e exige digitar
  SEM SENHA confirmando o risco. O arquivo leva o estado em texto puro:
  qualquer pessoa com o arquivo lê sites, pedidos, leads, dados de
  clientes e os hashes de senha dos usuários (as credenciais do Mercado
  Pago continuam criptografadas com a PAYMENT_CREDENTIALS_KEY). Evite.
- O arquivo leva metadados (versão do Radar, data/hora, contagens de
  sites/pedidos/reservas/leads/usuários) e checksum SHA-256 do estado.
  No arquivo criptografado os metadados ficam legíveis para a prévia, mas
  são autenticados pelo GCM: adulterar qualquer um faz o arquivo recusar.
- O backup contém dados sensíveis. Guarde em local seguro (nuvem pessoal
  com senha, HD/pendrive guardado), nunca compartilhe e nunca envie por
  WhatsApp/e-mail sem criptografia.

Decisão registrada: criptografado é o padrão e o caminho da UI; sem senha
só com confirmação digitada, porque um backup ilegível por esquecimento
da senha também é um risco real — mas o risco de vazar dados de clientes
é maior, por isso o aviso é explícito nos dois caminhos.

2. Restaurar backup (só o dono)
-------------------------------
Na mesma área: selecione o arquivo, informe a senha (se tiver) e clique
em "Ver prévia do backup". A prévia mostra data, versão e contagens do
arquivo versus o estado atual, sem alterar nada. Para aplicar, clique em
"Restaurar este backup" e digite RESTAURAR.

Proteções da restauração:
- Validação forte antes de tocar no estado: formato, versão compatível
  (backup de versão mais nova que a instalada é recusado), checksum,
  autenticação GCM/senha, tipos e limites de cada seção, tamanho máximo
  e chaves perigosas recusadas. Nada do arquivo é executado (só JSON
  validado; a prévia mostra tudo como texto escapado).
- Antes de restaurar, o Radar cria um snapshot automático do estado atual
  ("pre-restore") para desfazer: se a restauração foi errada, restaure
  esse snapshot na lista. Se o snapshot não puder ser criado (tabela ainda
  não existe, por exemplo), a restauração para e pede confirmação
  explícita para seguir sem rede de segurança.
- Restauração atômica: ou aplica tudo e salva, ou volta ao estado
  anterior (rollback) se salvar falhar.
- Todas as sessões são encerradas após restaurar — inclusive o cookie do
  segredo administrativo. Você entra de novo com usuário/senha restaurados
  (ou o segredo, se ele estiver ativado no backup).
- A restauração fica na auditoria (data do backup, contagens, snapshot
  criado), sem senhas nem segredos.

3. Snapshots automáticos e manuais
----------------------------------
Snapshot é uma cópia completa do estado guardada fora da linha principal:
- No Supabase: tabela radar_state_backups (arquivo supabase-v21.20.1.sql,
  para rodar com aprovação; retenção dos 14 mais recentes). Sem a tabela,
  o sistema funciona igual e a Central avisa que os snapshots estão
  indisponíveis e qual SQL rodar — o backup manual já funciona sem SQL.
- Em desenvolvimento local (sem Supabase): arquivos em DATA_DIR/backups.
- Quando são criados: automaticamente 1x por dia (no primeiro ciclo após
  o servidor acordar/subir e em checagens de hora em hora), antes de cada
  restauração e antes de importação em lote de leads; e manualmente pelo
  botão "Criar snapshot agora". Falha de snapshot nunca derruba pedido,
  reserva ou importação; o erro fica visível na Central.
- Na lista da Central (só dono): data, tipo, contagens e tamanho, com
  Restaurar (mesmas proteções do item 2), Baixar (gera arquivo de backup,
  criptografado com senha que você define) e Apagar.
- Limite honesto: snapshot dentro do Supabase protege contra erro humano
  e restauração errada, mas NÃO se o projeto Supabase for apagado/pausado
  de vez. A cópia de desastre é o backup baixado e guardado fora. Como o
  Render gratuito dorme, o snapshot "diário" acontece quando o serviço
  acorda — em dia sem nenhum acesso, pode não haver snapshot daquele dia.

4. Headers de segurança
-----------------------
Todas as respostas do Radar (painel, API e site gerado servido pelo Radar)
levam: Content-Security-Policy, X-Content-Type-Options: nosniff,
Referrer-Policy, Permissions-Policy (câmera/microfone/USB desligados),
X-Frame-Options: SAMEORIGIN + frame-ancestors 'self' (a prévia do editor
em iframe da mesma origem continua funcionando; embutir o painel em site
de terceiro é bloqueado) e HSTS somente quando a requisição chega por
HTTPS de verdade ou pelo proxy confiável (Render em produção, ou
RADAR_TRUST_PROXY=1) — em HTTP local ele não é enviado.

A CSP foi desenhada para não quebrar o que já funciona: scripts/estilos do
painel e do site gerado, imagens de bancos externos e URLs coladas pelo
dono, busca de empresas nas APIs públicas, chamada à API do Radar,
redirecionamento para WhatsApp e Checkout Pro do Mercado Pago. A mesma
política vai embutida como <meta> no HTML do site gerado novo, para valer
também hospedado fora do Radar (sites já publicados só ganham ao
republicar). Exceções conscientes: script-src/style-src com
'unsafe-inline' (o site gerado é um arquivo só com script/estilo inline e
a prévia do editor herda a política — sem isso carrinho/reservas/prévia
quebram; não há 'unsafe-eval'), img-src/media-src com http:/https: (foto
de produto pode ser URL colada, inclusive http antigo; imagem não executa
código) e connect-src https: (as APIs públicas de busca são várias e a
API do Radar pode estar em outro domínio quando o site é hospedado fora).

5. Recuperação do dono sem e-mail
---------------------------------
Na Central (área Backup e segurança, entrando com seu usuário dono):
"Gerar novos códigos de recuperação" cria 10 códigos de uso único,
mostrados uma única vez. Guarde fora do Radar (papel/gerenciador de
senhas), separados do arquivo de backup. No servidor fica só o hash de
cada código. Se esquecer a senha: na tela de login, informe o usuário e
clique em "Esqueci minha senha — usar código de recuperação do dono",
informe um código e a nova senha. O código é consumido, as sessões são
encerradas e fica registro na auditoria. Gerar novos códigos invalida os
anteriores. Tentativas são limitadas com bloqueio (5 falhas = 15 min,
como o login). Código do dono não redefine senha de outro usuário, e
gerente/atendente/visualizador não geram códigos. Quem entra só pelo
segredo administrativo precisa criar o usuário dono primeiro (o segredo
em si continua se trocando no Render).

6. Outras proteções desta versão
--------------------------------
- Permissão nova backup.manage, só do dono, conferida no servidor em
  todas as rotas de backup/snapshot (a UI só esconde o que o servidor já
  nega). Rate limit nas rotas de backup e na recuperação.
- Nenhum segredo em log/auditoria: senha de backup, códigos de
  recuperação e conteúdo do estado nunca são registrados.
- Importação de backup sem execução de código/HTML (item 2).
- /api/health mostra o modo de snapshots e o último snapshot/exportação
  (sem dados sensíveis), para diagnóstico rápido.

Procedimento de desastre (guarde este roteiro)
----------------------------------------------
Rotina recomendada: baixar o backup criptografado pelo menos 1x por
semana (e antes de mudanças grandes), guardar fora do Supabase (nuvem
pessoal/HD), senha do backup e códigos de recuperação em outro lugar
separado do arquivo. Testar de vez em quando abrir a prévia do arquivo.

- Supabase pausado: o Radar responde 503 nas gravações e não confirma
  pedido/reserva (não vende sem salvar). Retome o projeto no painel do
  Supabase e confira /api/health (persistentStorage=true). Nada se perde.
- Supabase apagado/corrompido: crie um projeto novo, rode
  supabase-setup.sql + supabase-v21.16.0.sql + supabase-v21.20.1.sql,
  atualize SUPABASE_URL/SUPABASE_SERVICE_ROLE_KEY no Render, suba o Radar
  e restaure o último backup baixado na Central. Pedidos/reservas feitos
  depois daquele backup não voltam — por isso a rotina semanal importa.
  Reservas futuras que estavam só nas tabelas relacionais do Supabase
  antigo também não voltam pelo backup do estado; confira a agenda com os
  estabelecimentos.
- Render fora do ar: os dados estão no Supabase; redeploy do mesmo código
  com as mesmas variáveis volta ao normal. Sites publicados fora (HTML
  estático) continuam no ar, mas pedidos/reservas dependem da API.
- Perda/troca da PAYMENT_CREDENTIALS_KEY: as credenciais Mercado Pago
  guardadas (inclusive dentro do backup) ficam ilegíveis mesmo restaurando
  o backup. Não troque a chave; se perder, cada restaurante precisa
  reconectar a conta Mercado Pago dele no painel. Guarde a chave no
  gerenciador de senhas, separada do backup.
- Esqueceu a senha do dono: use um código de recuperação (item 5). Sem
  código e sem segredo administrativo, a saída é restaurar um backup de
  quando você sabia a senha (com o segredo administrativo para entrar).

SQL desta versão
----------------
supabase-v21.20.1.sql cria só a tabela radar_state_backups (snapshots).
Nenhum dado é apagado/alterado. Sem rodar, backup manual, restauração,
headers e recuperação funcionam; só os snapshots ficam indisponíveis,
com aviso na Central. Rodar somente com aprovação.

Variáveis novas (opcionais, com padrão seguro)
----------------------------------------------
RADAR_TRUST_PROXY=1 (só atrás de proxy HTTPS confiável, para o HSTS),
RADAR_BACKUP_RATE_MAX, RADAR_RECOVERY_MAX_ATTEMPTS, RADAR_RECOVERY_LOCK_MS.
Nenhuma é obrigatória no Render.

RADAR DE CLIENTES — V21.20.7 (local, aguardando o "sobe")

Decisões finais de segurança: acesso por site negado por padrão (sem
associação explícita, usuário não-dono não vê nenhum restaurante) e
aprovação de demonstração só com token separado de uso único (14 dias).
Consulte README-V21.20.7.txt. Backup v2, design e preços preservados;
SQL supabase-v21.20.6.sql continua pendente de aprovação separada.

Correções seguras da Operação de Validação da V21.20.4, sem mudar o
design (style.css idêntico): arquivos internos fora do alcance público,
reservas cross-origin e no fuso America/Sao_Paulo, rate-limit por
site+IP atrás do proxy, Mercado Pago sem reaproveitar Pix vencido e com
idempotência determinística (sandbox em conta de teste), domínio
registrado persistido antes do DNS com teto rígido de US$ 25,
restauração que não tranca o dono, autosave honesto e health enxuto.
Consulte README-V21.20.5.txt e OPERACAO-E-VENDA.txt. Sem SQL novo;
republicar sites em lote para o carrinho novo valer nos sites já
publicados. Nada foi subido/publicado nesta versão local.

Base V21.20.4 — confiabilidade do backup; V21.20.3 — domínio
automático; V21.20.2 — acabamento profissional; V21.20.1 — backup e
segurança.

Base V21.20.1 — backup e segurança sobre a Central de gerenciamento (V21.20.0): backup
completo criptografado para baixar e guardar fora do Supabase, restauração
com prévia/confirmação/snapshot para desfazer, snapshots automáticos
(diário, pré-restauração, pré-importação) com retenção limitada, headers
de segurança (CSP etc.) no painel e no site gerado, e códigos de
recuperação do dono sem e-mail. Inclui leads (V21.19.0), publicação/
domínios (V21.18.0), editor avançado (V21.17.0), reservas (V21.16.0) e
pagamentos Mercado Pago por restaurante (V21.15.0).

Consulte README-V21.20.1.txt (inclui o procedimento de desastre) e
CHANGELOG-V21.20.1.txt. SQL opcional desta versão:
supabase-v21.20.1.sql cria só a tabela de snapshots
(radar_state_backups); sem ele, backup manual/restauração/headers/
recuperação funcionam e a Central avisa que os snapshots estão
indisponíveis. Rodar somente com aprovação. O segredo administrativo
continua valendo como dono até ser desativado na Central, depois de criar
um usuário dono e gerar os códigos de recuperação dele.

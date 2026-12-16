RADAR DE CLIENTES — V21.20.1

Backup e segurança sobre a Central de gerenciamento (V21.20.0): backup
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

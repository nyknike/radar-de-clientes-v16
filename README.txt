RADAR DE CLIENTES — V21.20.0

Fase 7 do roadmap: Central de gerenciamento — painel geral de todos os
sites por período (vendas, pedidos, reservas, pagamentos, visitas e
estoque crítico), relatórios de vendas com exportação CSV, indicadores
de pedidos, desempenho dos sites, ações em lote com confirmação e
controle de usuários e permissões (dono, gerente, atendente e
visualizador, com limite por site). Inclui o CRM de leads da V21.19.0,
a publicação/domínios da V21.18.0, o editor avançado da V21.17.0, as
reservas da V21.16.0 e os pagamentos da V21.15.0.

Consulte README-V21.20.0.txt e CHANGELOG-V21.20.0.txt.
Nenhum SQL novo é necessário nesta versão: usuários, sessões,
auditoria e visitas agregadas ficam no estado persistido já existente
(radar_state). O segredo administrativo atual continua valendo como
dono até ser desativado na Central, depois de criar um usuário dono.

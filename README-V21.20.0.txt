RADAR DE CLIENTES — V21.20.0
Central de gerenciamento (Fase 7 do roadmap)

O que esta versão adiciona
--------------------------
Um painel "🧭 Central de gerenciamento" com todos os sites num lugar só,
relatórios de vendas, indicadores de pedidos, desempenho dos sites,
ações em lote e controle de usuários e permissões.

1. Central única por período (hoje, 7/30/90 dias, último ano ou datas
   De/Até). Período inclusivo nas duas pontas, fuso America/Sao_Paulo:
   pedido entra pelo dia local em que foi criado; transação de pagamento
   pelo dia local da última atualização; reserva pela data da reserva;
   visita pelo dia local contado. Por site e no total: receita de
   pedidos (pedidos não cancelados), quantidade de pedidos, ticket
   médio, cancelamentos (quantidade e taxa), horários de pico,
   reservas, pagamentos aprovados/pendentes, visitas, última
   publicação, domínio e itens em estoque crítico (estoque controlado
   até o limite do item, padrão 5). Tudo calculado dos dados reais
   guardados pelo Radar; nada é estimado.
2. Relatórios de vendas por período e por site, com exportação CSV
   (vendas por pedido e resumo por site). CSV no formato brasileiro
   (";" e decimal com vírgula), com escape de aspas/separadores e
   proteção contra fórmula em célula. Os totais conferem com os
   pedidos de origem; pedido cancelado aparece marcado e fora da
   receita.
3. Desempenho dos sites a partir do que o Radar mede: publicações,
   pedidos, reservas, receita e visitas agregadas. O site gerado novo
   conta visita por site/dia, sem cookie de rastreamento, sem
   identificar a pessoa e sem guardar IP. Proteção contra inflação
   óbvia: no máximo 1 contagem por origem+site a cada 30 segundos
   (a origem só existe, com hash, na memória do processo) e teto
   diário por site. Sites já publicados só passam a contar visita
   depois de republicados com o gerador novo.
4. Gerenciamento centralizado em lote: selecionar sites e republicar,
   verificar domínios ou exportar CSV, sempre com confirmação
   explícita e resultado por item (sucesso ou motivo da falha).
   Não há ação destrutiva em lote.
5. Usuários e permissões. Papéis: dono, gerente, atendente e
   visualizador. Cada usuário pode ser limitado a sites específicos.
   Matriz resumida (o servidor aplica em todas as rotas administrativas;
   o frontend só esconde o que o servidor já nega):
   - Dono: tudo, inclusive usuários e credenciais de pagamento.
   - Gerente: central, relatórios e CSV, sites (editar/publicar),
     domínios, pedidos, reservas, estoque, ver pagamentos, lote,
     leads, auditoria e IA. Não gerencia usuários nem credenciais
     Mercado Pago.
   - Atendente: central e relatórios (sem exportar), ver sites,
     atender pedidos e reservas, ver estoque e pagamentos.
   - Visualizador: somente leitura (central, relatórios, sites,
     pedidos, reservas, estoque, pagamentos e leads).
   Usuário limitado a sites não acessa leads/auditoria (dados sem
   recorte por site) nem dados de outros sites: listas e o estado do
   painel já vêm filtrados pelo servidor, e tentar agir em outro site
   recebe 403.
6. Login próprio por usuário (usuário/e-mail + senha) no painel
   principal e no painel do estabelecimento. Senha guardada só como
   hash scrypt com salt por usuário (N=16384, r=8, p=1), comparação em
   tempo constante, política mínima de 10 caracteres com letras e
   números, bloqueio após 5 tentativas erradas (15 minutos), sessão
   com token aleatório guardado só como hash no servidor, expiração
   de 12 horas, logout e cookie HttpOnly/SameSite=Lax (Secure em
   HTTPS/produção). Trocar ou redefinir a senha e desativar o usuário
   encerram as sessões dele. Usuário desativado não entra.
7. Migração sem quebrar o dono: o segredo administrativo atual
   (ADMIN_PANEL_SECRET) continua valendo como acesso de dono até você
   criar os usuários e desativar o segredo na Central. Nada é
   desativado automaticamente. Passo a passo para o primeiro usuário:
   a) entre como sempre (segredo administrativo);
   b) na Central, em "Usuários e permissões", crie um usuário com
      papel Dono e uma senha forte que só você sabe;
   c) saia e entre com esse usuário para testar;
   d) só então use "Desativar segredo administrativo" (pede
      confirmação e exige um dono ativo). Depois disso, só usuários
      cadastrados entram; um dono pode reativar o segredo na Central
      se precisar. Guarde a senha do dono: sem ela e sem o segredo,
      ninguém entra no painel.
8. Auditoria mínima: login (sucesso/falha), logout, troca/redefinição
   de senha, criar/editar/desativar/apagar usuário, ativar/desativar
   o segredo, conectar/desconectar Mercado Pago, salvar/remover
   domínio, publicar site, lotes, exportações CSV, mudança de status
   de pedido/reserva e apagar lead — com usuário, ação, site e
   quando. Nunca registra senhas nem tokens. Ficam as últimas 1000
   ações no estado persistido.

Persistência e SQL
------------------
Nenhum SQL novo é necessário: usuários (só hash de senha), sessões (só
hash do token), auditoria e visitas agregadas ficam no estado
persistido já existente (radar_state), mesmo padrão das fases
anteriores. Nenhuma variável nova é obrigatória. Opcionais de ajuste:
RADAR_SESSION_TTL_MS (duração da sessão), RADAR_LOGIN_MAX_ATTEMPTS,
RADAR_LOGIN_LOCK_MS e RADAR_VISIT_MIN_INTERVAL_MS.

Sem mudanças
------------
- style.css idêntico ao da V21.19.0; design original preservado
  (a Central reutiliza as classes existentes).
- Carrinho, pedidos, estoque, pagamentos Mercado Pago, reservas,
  editor, publicação/domínios e leads sem alteração de comportamento,
  além da permissão por papel/site nas rotas administrativas e do
  contador de visita agregada no site gerado.
- Sites já publicados continuam com o código antigo até republicar.

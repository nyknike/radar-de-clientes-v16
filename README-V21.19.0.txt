RADAR DE CLIENTES — V21.19.0
Radar comercial inteligente (Fase 6 do roadmap)

O que esta versão adiciona
--------------------------
Um CRM de leads dentro do Radar (painel "🎯 Radar comercial — Leads"):

1. Cadastro manual de empresas e importação de lista colada/CSV
   (arquivo .csv/.txt ou texto colado). O importador aceita separadores
   ";" e "," (e tabulação), aspas com vírgulas dentro, aspas escapadas,
   cabeçalho opcional e linhas só com nomes. Duplicados (mesmo nome +
   telefone/WhatsApp, site ou Instagram normalizados) e linhas com erro
   são relatados por linha, sem derrubar a importação. Resultado mostra
   novos/duplicados/erros. Limite de 1000 linhas e 1 MB por importação.
   Também dá para salvar uma empresa encontrada na busca do Radar com o
   botão "🎯 Salvar como lead" no resultado.
2. Campos de presença digital preenchidos/confirmados por você: site,
   Instagram, WhatsApp, cardápio/catálogo online, pagamento online/Pix,
   link de pedido no Instagram, nota e quantidade de avaliações,
   endereço, bairro, cidade, segmento e telefone/e-mail públicos.
   Campo vazio significa "não informado". Só marque "confirmado: não
   tem" quando tiver certeza — a análise trata os dois casos de forma
   diferente e nunca assume ausência a partir de campo vazio.
3. Análise de presença digital com pontuação transparente (0 a 100):
   site 25 (http vale 15), WhatsApp 15, cardápio online 15, Instagram
   10, link de pedido 5, pagamento online/Pix 10, avaliações 10,
   telefone/e-mail 5, endereço/bairro 5. Cada item mostra pontos e o
   motivo no card do lead ("Como a pontuação foi calculada"). Só soma
   o que está informado no cadastro.
4. Oportunidades detectadas a partir do cadastro (sem site confirmado,
   site não informado, site sem HTTPS, sem cardápio online, sem
   Pix/pagamento online, Instagram sem link de pedido, sem Instagram,
   sem WhatsApp, nota informada abaixo de 4,0), sempre rotuladas como
   baseadas no cadastro, com peso maior para ausência confirmada.
5. Classificação de prioridade alta/média/baixa derivada das regras,
   com motivos visíveis e ajuste manual opcional no cadastro.
6. Pipeline manual de status: novo, contatado, respondeu, proposta
   enviada, fechou, perdeu, não abordar. Histórico de contatos por
   lead (data, canal, nota, próximo passo e data). Registrar um contato
   move "novo" para "contatado"; mudanças de status também entram no
   histórico. Nada é enviado pelo Radar: contato é sempre manual.
7. Integração com o criador de sites: "Criar site pré-preenchido" gera
   um rascunho com nome, segmento/tipo, telefone, WhatsApp, Instagram,
   e-mail e endereço do lead, vinculado ao lead (e o site guarda o
   leadId). Não publica sozinho e não inventa produtos/preços. Se já
   houver site vinculado, o botão abre o existente.
8. Busca, filtros (status, prioridade, segmento, bairro/cidade, texto)
   e ordenação (prioridade, presença, próximo passo, recente, nome),
   utilizáveis no celular com os padrões visuais existentes.
9. IA opcional ("Resumir com IA"): resume/classifica só a partir dos
   dados cadastrados, com resposta filtrada por allowlist no servidor
   (resumo, prioridade sugerida, próximo passo e chaves de oportunidade
   já calculadas). Sem OPENROUTER_API_KEY configurada, tudo funciona
   sem IA — pontuação, oportunidades e prioridade são das regras.

Segurança e ética
-----------------
- Nenhum scraping de plataformas, nenhuma coleta não autorizada de
  dados pessoais e nenhuma abordagem automática a empresas. Os leads
  nascem do seu cadastro manual, da sua lista importada ou de empresas
  da busca pública do Radar salvas por você. Importe só dados que você
  tem direito de usar e respeite quem pedir para não ser abordado
  (status "Não abordar").
- Validações no servidor (nome, e-mail, telefone, URLs, nota, status,
  canal), rotas administrativas com a mesma sessão do painel e nenhuma
  chave em código, log, zip ou frontend.
- Persistência no estado já existente (radar_state.leads): nenhum SQL
  novo é necessário nesta versão.

Formato da lista/CSV
--------------------
Com cabeçalho (recomendado), colunas reconhecidas: nome; segmento;
telefone; whatsapp; instagram; site; bairro; endereco; cidade; email;
nota; avaliacoes; cardapio_online; pagamento_online;
link_pedido_instagram; observacoes; status; prioridade.
Sem cabeçalho, vale a ordem: nome, segmento, telefone, whatsapp,
instagram, site, bairro, endereco, email, nota, avaliacoes,
cardapio_online, pagamento_online, link_pedido_instagram.
Em site/instagram/whatsapp, escreva "não" para ausência confirmada;
vazio = não informado. Em cardapio_online/pagamento_online/
link_pedido_instagram use sim/não ou o link do cardápio. Nota aceita
"4,8" ou "4.8".

O que não mudou
---------------
Design original preservado (style.css idêntico ao da V21.18.0),
carrinho/pedidos/estoque, pagamentos Mercado Pago, reservas, editor/
autosave/histórico, publicação/domínios e o site gerado continuam
como estavam. Sites já publicados seguem com o código gerado anterior
até serem republicados.

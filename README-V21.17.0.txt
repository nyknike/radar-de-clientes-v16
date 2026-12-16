RADAR DE CLIENTES — V21.17.0
Fase 4: Editor de sites avançado

O QUE JÁ EXISTIA (verificado, não reimplementado)
- Editor visual com abas (prévia, informações, edição manual, IA,
  seções/cardápio, estilo visual, funções, publicar), prévia ao vivo
  alternável celular/computador, personalização de cores/fonte/tamanhos,
  propostas de design, galeria com envio de imagens, edição por IA com
  chave só no servidor e editor rolável no celular.

O QUE ESTA VERSÃO COMPLETA
- SALVAMENTO AUTOMÁTICO: toda edição (texto, cor, seção, galeria, IA)
  salva o rascunho sozinha após ~1 segundo, com indicador de estado no
  rodapé do editor ("Alterações não salvas…" → "✓ Salvo
  automaticamente às HH:MM"). Publicar continua sendo ação manual.
- HISTÓRICO DE ALTERAÇÕES: nova aba "Histórico" com até 10 versões
  recentes do site (limite de tamanho ~1,5 MB por projeto). Restaurar
  uma versão guarda a atual como "Antes de restaurar"; edição com IA
  guarda "Antes da edição com IA".
- SEÇÕES DE VERDADE: a ordem escolhida na Edição manual agora vale no
  site gerado e na prévia (antes a ordem era fixa), e cada seção pode
  ser ligada/desligada ali mesmo — incluindo galeria, avaliações e
  equipe, que antes só obedeciam ao módulo.
- CORES E FONTES: fonte dos títulos separada da fonte do texto, cor do
  título principal e 3 fontes novas (Arial, Palatino Linotype, Segoe
  UI), refletindo no site gerado.
- GALERIA: adicionar, remover e reordenar (↑/↓) também na aba Estilo
  visual; limite de 12 imagens.
- PRÉVIA: botões celular (390px) e computador (largura total) com
  estado ativo claro, na aba Prévia e no canvas ao lado.
- IA COM MAIS LIBERDADE, COM LIMITE: a edição por IA agora pode mudar
  também fonte/cor do título, alinhamento, enquadramento do banner e
  ordem/presença das seções — sempre por uma allowlist validada no
  servidor (lib/editor.js). HTML, JavaScript, chaves ou campos
  desconhecidos vindos do modelo são descartados; preço e imagem dos
  itens atuais são preservados; nada é publicado automaticamente.

PASSO A PASSO — SENHOR NIKE
1. Esta versão parte da V21.16.0 (reservas). Para valer no ar, o SQL
   supabase-v21.16.0.sql continua precisando ser rodado (ver
   README-V21.16.0.txt).
2. Suba para GitHub/Render só com a sua aprovação e confira
   /api/health = V21.17.0.
3. Republique os sites já publicados para ganharem a nova ordem de
   seções/cores/fontes no site do cliente. O editor novo vale assim
   que o deploy entrar, sem republicar.
4. Teste no celular: editar um texto e ver o "Salvo automaticamente",
   abrir o Histórico e restaurar, reordenar seções e conferir a prévia
   em celular e computador.

OBSERVAÇÕES
- O histórico fica salvo junto do projeto (estado do Radar); projetos
  antigos ganham histórico a partir da primeira abertura no editor.
- Identidade visual do Radar preservada: style.css idêntico ao da
  V21.15.0/V21.16.0; nenhum CSS novo foi necessário.

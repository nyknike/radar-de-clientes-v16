RADAR DE CLIENTES — V21.20.2 — ACABAMENTO PROFISSIONAL

Versão cirúrgica sobre a V21.20.1 (backup e segurança): nenhuma função
grande nova, nenhum redesign. Só acabamento para o site do cliente e
para a operação parecerem profissionais na entrega. O design original
foi preservado; style.css NÃO mudou nesta versão (a correção do modal
de acesso foi nos estilos embutidos do próprio modal, em app.js).

O QUE MUDOU

Site do cliente (gerado/publicado — vale após republicar):
- Compartilhamento completo: og:type, og:locale, og:image (foto
  principal/galeria), twitter:card/title/description/image,
  theme-color e favicon a partir da logo/foto do negócio quando houver.
  (Título, meta description e og:title/og:description já existiam.)
- Texto alternativo significativo nas imagens (item, galeria, equipe,
  sobre, quartos) com carregamento preguiçoso (loading="lazy").
- Rodapé discreto: © ano + nome do negócio e crédito pequeno
  "Site criado com o Radar de Clientes" (saiu a coluna de propaganda).
- Foco visível de teclado nos links/botões/campos do site gerado.

Painel/Central:
- Modal de acesso não corta mais o botão "Entrar" em tela estreita
  (largura limitada à viewport, sem min-width estourando).
- Alerta visível na Central quando o backup nunca foi baixado ou o
  último download tem 7+ dias (só para o dono; não trava nada).
- Status do backup mostra o tamanho do estado, com aviso de
  crescimento a partir de 5 MB e alerta a partir de 20 MB.
- Painel e admin com noindex/nofollow, favicon e theme-color.
- Remover item do editor agora pede confirmação (o histórico do
  editor continua guardando a versão anterior).

Servidor:
- /robots.txt (libera /site/, bloqueia /api/, /admin.html e /demo/)
  e /sitemap.xml só com sites publicados.
- 404 amigável: página com identidade do Radar e caminho de volta;
  na API, JSON claro em português.
- /api/health sem host do banco nem código cru de falha.

JÁ ESTAVA OK (auditado, não duplicado):
- Título/meta description/og:title/og:description do site gerado.
- Labels nos formulários de pedido/reserva, botões de enviar com
  estado "Enviando…" desabilitado (sem clique duplo) e mensagens de
  erro claras em português para o cliente final.
- Confirmações antes das ações destrutivas principais (apagar
  plataforma/lead/usuário/snapshot, desativar segredo, restaurar).
- Timeout em todas as chamadas externas (Mercado Pago, Supabase,
  Cloudflare, IA, DNS/HTTPS) e logs sem segredos.

OPERAÇÃO E VENDA: consulte OPERACAO-E-VENDA.txt (rotina semanal do
dono, o que prometer/não prometer ao cliente e checklist de entrega
de um site novo). Preço e contrato são decisão do dono com o
responsável adulto — não estão definidos neste pacote.

Correção encontrada na auditoria: a compatibilidade de versão do
backup tinha o limite fixo em V21.20.1 e recusaria restaurar um
backup da própria V21.20.2. Agora o limite é derivado da versão
instalada (backup da mesma versão e de versões anteriores restaura;
backup de versão futura continua recusado).

SEM SQL NOVO nesta versão. Sites já publicados continuam com o HTML
antigo até serem republicados (republicação em lote na Central).

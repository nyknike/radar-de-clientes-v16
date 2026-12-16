RADAR DE CLIENTES — V21.18.0
Fase 5: Publicação e domínios

O QUE JÁ EXISTIA (verificado, não reimplementado)
- Publicação no Radar: salvar/publicar grava o site no servidor e o
  endereço /site/ID abre o site do cliente (prévia pública incluída).
- Publicação Cloudflare Pages: com token/conta configurados, TODOS os
  sites com HTML vão para um único projeto Pages
  (projeto.pages.dev/site/ID/), com limite de frequência.
- Campo de domínio no editor (texto livre, sem validação) e o botão
  antigo de "verificar conexão", que respondia que o conector ainda
  não existia.

O QUE ESTA VERSÃO COMPLETA
- PAINEL DE VÁRIOS SITES ("Publicação e domínios" na página inicial):
  lista todos os sites com status (publicado / com alterações não
  republicadas / rascunho), última publicação, versão do gerador,
  domínio e status dele, e ações Abrir / Republicar / Verificar
  domínio / Domínio-DNS.
- REPUBLICAÇÃO EM LOTE: botão "Republicar todos os publicados" regenera
  o HTML de cada site, registra a publicação de todos de uma vez e faz
  um único deploy Cloudflare (se configurado).
- REPUBLICAÇÃO AUTOMÁTICA AO SALVAR: liga/desliga por site (desligado
  por padrão, no painel e na aba Publicar do editor). Ligado, salvar o
  rascunho republica o site já publicado sozinho após alguns segundos.
- REGISTRO DE PUBLICAÇÃO: cada publicação guarda quando foi, como
  (manual, automática, lote, demonstração, Cloudflare), a versão do
  gerador e o endereço. Prévia pública não conta como publicação.
- DOMÍNIO PERSONALIZADO POR SITE: cadastro validado no servidor
  (aceita colar a URL inteira, converte acentos para punycode), um
  domínio por site e o mesmo domínio não pode ir para dois sites
  (www e raiz contam como o mesmo).
- INSTRUÇÕES DE DNS EXATAS: ao cadastrar, o Radar mostra os registros
  para criar no provedor do domínio do cliente (tipo, nome, valor e
  TTL), para raiz, www e subdomínio.
- VERIFICAÇÃO DE PUBLICAÇÃO/DNS/HTTPS: botão Verificar consulta o DNS
  e o HTTPS pelo servidor, com proteção contra destinos internos, e
  mostra status honesto: pendente, propagando, ativo ou erro. O
  domínio só fica "ativo" com DNS certo e HTTPS respondendo.
- ROTEAMENTO POR DOMÍNIO: com o DNS apontando para o Radar, o domínio
  do cliente (raiz e www) abre o site dele na página inicial. Domínio
  desconhecido não abre site de outro cliente.

LIMITES HONESTOS (passos externos, guiados pelo Radar)
- Comprar/registrar o domínio é na conta do cliente (Registro.br etc.).
- Criar os registros DNS é no provedor do domínio; o Radar mostra os
  registros exatos, mas não entra na conta de ninguém.
- O certificado HTTPS é emitido pela hospedagem do Radar (Render):
  depois do DNS, é preciso adicionar o mesmo domínio em Render →
  Settings → Custom Domains. Sem isso o navegador mostra erro de
  certificado mesmo com o DNS certo — a verificação mostra
  "propagando" nesse caso.
- A Cloudflare Pages continua sendo um projeto único para todos os
  sites; por isso o domínio personalizado aponta para o Radar, e não
  para a raiz do projeto Pages (que mostraria todos os sites).

PASSO A PASSO — SENHOR NIKE
1. Suba para GitHub/Render só com a sua aprovação e confira
   /api/health = V21.18.0.
2. Republicar em lote uma vez para todos os sites ganharem o registro
   de publicação com a versão nova do gerador.
3. Para um cliente com domínio: aba Publicar do editor (ou painel de
   publicação) → cadastrar o domínio → criar os registros DNS no
   provedor → adicionar o domínio no Render → tocar em Verificar até
   ficar "ativo".
4. Teste no celular: painel de publicação, republicar, ligar a
   republicação automática, editar um texto e conferir o site público
   atualizado; abrir o domínio do cliente.

OBSERVAÇÕES
- Nenhum SQL novo é necessário: domínio, status e registro de
  publicação ficam no estado persistido que o Radar já usa.
- Identidade visual do Radar preservada: style.css idêntico ao da
  V21.17.0; nenhum CSS novo foi necessário.

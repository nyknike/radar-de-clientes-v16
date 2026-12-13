RADAR DE CLIENTES — V21.13.2
CORREÇÃO DO CARDÁPIO/PEDIDOS E DO DEPLOY

O QUE ESTAVA QUEBRADO NA V21.13.1
1. O script do carrinho gerado saía com erro de sintaxe por dois motivos:
   a) ao injetar o siteId, a segunda metade do script deixou de ser
      String.raw e os escapes (aspas, \n, \D) foram consumidos;
   b) o HTML gerado tinha um fechamento de script escapado, então o navegador
      juntava os scripts de reservas e do carrinho em um só.
   Resultado: o carrinho/pedidos do site do cliente não funcionava.
2. O preço brasileiro (ex.: 49,90) virava NaN no total do carrinho.
3. Se o upload ao GitHub achatasse ou perdesse as pastas lib/ e config/, o
   servidor caía no Render com ERR_MODULE_NOT_FOUND (causa já registrada nos
   logs de uma tentativa anterior). Agora há fallback para as cópias da raiz.
4. O servidor usava a pasta de trabalho atual como raiz dos arquivos; se o
   start rodasse de outra pasta, a página inicial retornava 404. Agora a raiz
   é a pasta do próprio server.js.

COMO ATUALIZAR (Render)
1. Faça backup do repositório e do Supabase. Preserve todas as variáveis de
   ambiente existentes; não copie segredos para arquivos.
2. Substitua os arquivos do repositório pelo CONTEÚDO da pasta Radar-V21.13.2
   (os arquivos ficam na raiz do repositório, mantendo as pastas lib/, config/,
   docs/ e test/). Não envie a pasta Radar-V21.13.2 como subpasta única.
3. Build: npm install · Start: npm start · Health check: /api/health
4. Antes do deploy, rode: npm run check && npm test
5. Depois do deploy, confira /api/health (versão V21.13.2,
   persistentStorage=true) e faça um pedido de teste num site publicado.

IMPORTANTE
- Sites já publicados/exportados antes desta correção continuam com o script
  antigo: é preciso republicar/regenerar o site para o carrinho funcionar.
- Os testes locais não comprovam acesso real ao Supabase, OpenRouter,
  Cloudflare ou Mercado Pago.
- Não execute SQL nem recrie a tabela radar_state nesta atualização.

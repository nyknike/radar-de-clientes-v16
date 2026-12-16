// V21.20.1 — Headers de segurança (CSP e companhia).
//
// A política precisa conviver com o que o Radar já faz, sem quebrar nada:
// - Painel (index.html/app.js): scripts e estilos próprios, estilos inline
//   (atributos style= e <style>), imagens de bancos externos (Unsplash,
//   Pollinations) e URLs que o dono cola, busca de empresas em APIs
//   públicas (Overpass/Nominatim/Photon) direto do navegador.
// - Site gerado/publicado: HTML único com <style> e <script> inline
//   (carrinho, reservas, visita agregada), imagens externas/data:, chamada
//   à API do Radar, redirecionamento para WhatsApp (wa.me) e para o
//   Checkout Pro do Mercado Pago. A mesma política vai como <meta> no HTML
//   gerado (ver RADAR_CSP em app.js — manter as duas em sincronia; há teste).
// - Prévia do editor: iframe srcdoc da mesma origem. frame-ancestors 'self'
//   + X-Frame-Options SAMEORIGIN permitem a prévia e bloqueiam embutir o
//   painel em site de terceiro (clickjacking).
//
// Exceções conscientes (documentadas no README-V21.20.1.txt):
// - script-src/style-src com 'unsafe-inline': o site gerado é um arquivo só
//   com script/estilo inline e a prévia srcdoc herda a política da página.
//   Sem isso, carrinho/reservas/prévia quebram. Não há 'unsafe-eval'.
// - img-src/media-src com http:/https:: foto de produto pode ser URL colada
//   pelo dono (inclusive http antigo). Imagem não executa código.
// - connect-src https: (qualquer host): as APIs públicas de busca de
//   empresas são várias e a API do Radar pode estar em outro domínio quando
//   o site gerado é hospedado fora. Continua sem http: para dados.
// - form-action inclui wa.me e domínios do Mercado Pago/Mercado Livre para
//   o fluxo de pedido/pagamento não ser bloqueado.

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob: http: https:",
  "media-src 'self' data: blob: http: https:",
  "connect-src 'self' https:",
  "frame-src 'self' blob: data:",
  "frame-ancestors 'self'",
  "form-action 'self' https://wa.me https://*.mercadopago.com.br https://*.mercadopago.com https://*.mercadolivre.com.br",
  "base-uri 'self'",
  "object-src 'none'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
].join("; ");

export const PERMISSIONS_POLICY = [
  "camera=()",
  "microphone=()",
  "payment=(self \"https://*.mercadopago.com.br\" \"https://*.mercadopago.com\")",
  "usb=()",
  "serial=()",
  "bluetooth=()",
  "geolocation=(self)",
  "fullscreen=(self)",
].join(", ");

// HSTS só quando a requisição chegou por HTTPS de verdade ou por proxy
// confiável (Render em produção / RADAR_TRUST_PROXY=1). Atrás de HTTP local
// ele travaria o navegador em HTTPS num endereço que não tem certificado.
export function shouldSendHsts({ secure = false, forwardedProto = "", isProduction = false, trustProxy = false } = {}) {
  if (secure) return true;
  const proto = String(forwardedProto || "").split(",")[0].trim().toLowerCase();
  return proto === "https" && (isProduction || trustProxy);
}

export function securityHeaders(context = {}) {
  const headers = {
    "Content-Security-Policy": CONTENT_SECURITY_POLICY,
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "Permissions-Policy": PERMISSIONS_POLICY,
    "X-Frame-Options": "SAMEORIGIN",
    "Cross-Origin-Opener-Policy": "same-origin-allow-popups",
    "X-Permitted-Cross-Domain-Policies": "none",
  };
  if (shouldSendHsts(context)) {
    headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains";
  }
  return headers;
}

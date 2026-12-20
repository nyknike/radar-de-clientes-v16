// V21.18.0 — Publicação e domínios (Fase 5): regras puras e verificação
// segura de domínio personalizado.
//
// Arquitetura real (auditoria da V21.17.0):
// - O servidor do Radar (Render) serve o site em /site/:id a partir do
//   registro publicado (publishedSites no estado persistido).
// - A Cloudflare Pages recebe TODOS os sites num único projeto
//   (<projeto>.pages.dev/site/:id/); por isso um domínio personalizado
//   NÃO pode apontar para a raiz desse projeto compartilhado — ele
//   mostraria o projeto inteiro, não o site do cliente.
// - Portanto o domínio personalizado aponta (CNAME/ALIAS) para o host do
//   Radar, e o servidor roteia pelo Host para o site certo. Adicionar o
//   domínio no provedor de hospedagem (Render) e emitir o certificado
//   HTTPS continuam sendo passos externos, guiados e verificados aqui.
//
// Segurança da verificação: só domínios cadastrados são consultados; os
// endereços resolvidos são validados (bloqueia IPs privados/loopback/
// link-local/reservados) e a conexão HTTPS é fixada no IP validado
// (anti DNS-rebinding), sem seguir redirecionamento para outro host.
import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";

export const GENERATOR_VERSION = "V21.20.2";
export const DOMAIN_STATUSES = ["pendente", "propagando", "ativo", "erro"];
export const PUBLISH_TRIGGERS = ["manual", "auto", "batch", "preview", "demo", "cloudflare"];

// Sufixos públicos compostos comuns (para reconhecer o domínio raiz).
const COMPOUND_SUFFIXES = new Set([
  "com.br", "net.br", "org.br", "gov.br", "edu.br", "art.br", "blog.br",
  "co.uk", "org.uk", "com.au", "net.au", "co.jp", "com.mx", "com.ar",
  "com.co", "com.pe", "com.ve", "com.uy", "com.py", "com.bo", "com.ec",
]);
// Hosts de provedor que nunca são domínio personalizado do cliente.
const BLOCKED_SUFFIXES = [".pages.dev", ".onrender.com", ".local", ".internal", ".invalid", ".test", ".example", ".localhost", ".home", ".lan", ".corp"];

function isIpLiteral(value) {
  return net.isIP(String(value || "").replace(/^\[|\]$/g, "")) !== 0;
}

// Normaliza o que o usuário colou: remove protocolo, caminho, consulta,
// porta e ponto final; converte IDN para punycode (xn--). Não remove
// "www." — ele faz parte do host cadastrado (a unicidade trata www/raiz
// como o mesmo domínio, ver domainCanonicalKey).
export function normalizeDomain(input) {
  let raw = String(input ?? "").trim();
  if (!raw) return { ok: false, error: "Informe o domínio (ex.: www.seunegocio.com.br)." };
  if (/\s/.test(raw)) return { ok: false, error: "O domínio não pode conter espaços." };
  if (raw.includes("*")) return { ok: false, error: "Domínio curinga (*) não é aceito. Informe o host exato, ex.: www.seunegocio.com.br." };
  // Aceita colar a URL inteira: https://www.exemplo.com.br/cardapio?x=1
  let host = raw;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    host = url.hostname;
  } catch {
    return { ok: false, error: "Domínio inválido. Use o formato www.seunegocio.com.br, sem espaços." };
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, error: "Domínio inválido. Use o formato www.seunegocio.com.br." };
  if (isIpLiteral(host)) return { ok: false, error: "Endereço IP não é domínio personalizado. Informe um nome de domínio registrado." };
  if (host === "localhost" || BLOCKED_SUFFIXES.some(suffix => host.endsWith(suffix))) {
    return { ok: false, error: "Esse host é de provedor/rede interna e não pode ser o domínio do cliente." };
  }
  if (host.length > 253) return { ok: false, error: "Domínio longo demais (máximo de 253 caracteres)." };
  const labels = host.split(".");
  if (labels.length < 2) return { ok: false, error: "Informe o domínio completo, com a extensão (ex.: seunegocio.com.br)." };
  for (const label of labels) {
    if (!label || label.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) {
      return { ok: false, error: `Trecho inválido no domínio: "${label}". Use apenas letras, números e hífen, sem começar/terminar com hífen.` };
    }
  }
  const tld = labels[labels.length - 1];
  if (!/^(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(tld)) {
    return { ok: false, error: "Extensão do domínio inválida (ex.: .com.br, .com, .net)." };
  }
  return { ok: true, domain: host };
}

// www.exemplo.com.br e exemplo.com.br são o mesmo domínio para fins de
// unicidade e roteamento (o servidor atende os dois hosts).
export function domainCanonicalKey(domain) {
  const host = String(domain || "").toLowerCase().replace(/\.$/, "");
  return host.startsWith("www.") ? host.slice(4) : host;
}

export function hostMatchesDomain(host, domain) {
  const h = String(host || "").toLowerCase().split(":")[0].replace(/\.$/, "");
  if (!h || !domain) return false;
  return domainCanonicalKey(h) === domainCanonicalKey(domain);
}

// sites: registros publicados (com id e customDomain). Retorna o registro
// conflitante ou null. O próprio site pode manter/re-salvar seu domínio.
export function findDomainConflict(sites, domain, excludeSiteId = null) {
  const key = domainCanonicalKey(domain);
  return (Array.isArray(sites) ? sites : []).find(site =>
    site?.customDomain &&
    String(site.id) !== String(excludeSiteId ?? "") &&
    domainCanonicalKey(site.customDomain) === key
  ) || null;
}

export function isApexDomain(domain) {
  const labels = String(domain || "").split(".").filter(Boolean);
  if (labels.length <= 2) return true;
  const lastTwo = labels.slice(-2).join(".");
  return COMPOUND_SUFFIXES.has(lastTwo) && labels.length === 3;
}

// Instruções DNS exatas para o provedor do cliente, conforme a
// arquitetura real: o domínio aponta para o host do Radar (Render), que
// roteia pelo Host. Nada aqui promete certificado: ele é emitido pelo
// provedor de hospedagem depois que o domínio é adicionado lá e o DNS
// propaga.
export function dnsInstructions({ domain, radarHost }) {
  const target = String(radarHost || "").toLowerCase().replace(/\.$/, "");
  const apex = isApexDomain(domain);
  const records = [];
  const notes = [];
  if (!target) {
    return { domain, target: null, records, notes: ["O host público do Radar ainda não está configurado no servidor (PUBLIC_BASE_URL); as instruções exatas aparecem depois dessa configuração."] };
  }
  if (apex) {
    records.push({
      type: "ALIAS/ANAME (ou CNAME, se o provedor aceitar na raiz)",
      name: "@",
      value: target,
      ttl: "Automático ou 3600",
      purpose: `Faz ${domain} abrir o site deste cliente no Radar.`,
    });
    records.push({
      type: "CNAME",
      name: "www",
      value: target,
      ttl: "Automático ou 3600",
      purpose: `Faz www.${domain} abrir o mesmo site.`,
    });
    notes.push("Domínio raiz não aceita CNAME no DNS clássico: use ALIAS/ANAME (Registro.br, Cloudflare, Route 53 e outros oferecem; na Cloudflare, CNAME na raiz também funciona). Se o provedor não oferecer, use www como endereço principal e crie um redirecionamento da raiz para www no próprio provedor.");
  } else {
    const labels = domain.split(".");
    const registrableCount = COMPOUND_SUFFIXES.has(labels.slice(-2).join(".")) ? 3 : 2;
    const name = labels.slice(0, labels.length - registrableCount).join(".") || labels[0];
    records.push({
      type: "CNAME",
      name,
      value: target,
      ttl: "Automático ou 3600",
      purpose: `Faz ${domain} abrir o site deste cliente no Radar.`,
    });
    if (domain.startsWith("www.")) {
      notes.push(`Para a raiz (${domain.slice(4)}) abrir também, crie ALIAS/ANAME @ → ${target} ou um redirecionamento da raiz para www no provedor do domínio.`);
    }
  }
  notes.push("Apague registros antigos A, AAAA ou CNAME com o mesmo nome antes de salvar, senão o domínio continua apontando para o lugar antigo.");
  notes.push("Depois do DNS, adicione este mesmo domínio no serviço de hospedagem do Radar (Render → Settings → Custom Domains): é lá que o certificado HTTPS é emitido. Sem esse passo o navegador mostra erro de certificado, mesmo com o DNS certo.");
  notes.push("A propagação pode levar de minutos a algumas horas. Use o botão Verificar para conferir DNS e HTTPS sem presumir que já está ativo.");
  return { domain, target, records, notes };
}

// --- Anti-SSRF: endereços que nunca podem ser destino da verificação ---
export function isPrivateIp(ip) {
  const value = String(ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  const family = net.isIP(value);
  if (!family) return true; // não é IP: trata como bloqueado
  if (family === 4) {
    const [a, b, c] = value.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // link-local (metadados cloud)
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // reservado/TEST-NET-1
    if (a === 198 && (b === 18 || b === 19)) return true; // benchmark
    if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
    if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
    if (a >= 224) return true; // multicast/reservado
    return false;
  }
  if (value === "::1" || value === "::") return true;
  if (value.startsWith("::ffff:")) return isPrivateIp(value.slice(7));
  if (/^fe[89ab]/.test(value)) return true; // fe80::/10 link-local
  if (/^f[cd]/.test(value)) return true; // fc00::/7 unique-local
  if (value.startsWith("2001:db8")) return true; // documentação
  if (value.startsWith("ff")) return true; // multicast
  return false;
}

const DNS_MISSING = new Set(["ENOTFOUND", "ENODATA", "NXDOMAIN"]);

async function withTimeout(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error(`${label} excedeu o tempo limite.`), { code: "ETIMEDOUT" })), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
}

// Conexão HTTPS real fixada no IP já validado (sem nova resolução, sem
// seguir redirecionamento). Retorna status/Location ou o erro TLS/rede.
export function pinnedHttpsCheck({ domain, addresses, timeoutMs = 8000 }) {
  const address = (addresses || []).find(ip => !isPrivateIp(ip));
  if (!address) return Promise.resolve({ ok: false, blocked: true, detail: "Nenhum endereço público validado para conectar." });
  const family = net.isIP(address);
  return new Promise(resolve => {
    const req = https.request({
      host: domain,
      port: 443,
      path: "/",
      method: "GET",
      servername: domain,
      timeout: timeoutMs,
      headers: { Host: domain, "User-Agent": "Radar-Domain-Check/V21.20.2", Accept: "text/html" },
      lookup: (_hostname, _options, callback) => callback(null, address, family),
    }, response => {
      response.resume();
      response.on("end", () => resolve({ ok: true, statusCode: response.statusCode, location: response.headers.location || null }));
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("HTTPS excedeu o tempo limite."), { code: "ETIMEDOUT" })));
    req.on("error", error => resolve({ ok: false, errorCode: error?.code || null, detail: String(error?.message || error).slice(0, 200) }));
    req.end();
  });
}

// Verificação completa e honesta de um domínio CADASTRADO.
// Dependências injetáveis para teste (DNS/HTTPS mockados); por padrão usa
// o DNS do sistema e a conexão HTTPS fixada acima.
// Status: pendente (sem DNS ainda) · propagando (DNS certo, HTTPS/
// certificado ainda não) · ativo (DNS + HTTPS respondendo) · erro
// (aponta para outro lugar, HTTPS recusado, ou destino bloqueado).
export async function verifyDomain({
  domain,
  expectedTarget,
  resolveCname = host => dns.resolveCname(host),
  resolve4 = host => dns.resolve4(host),
  resolve6 = host => dns.resolve6(host),
  httpsCheck = pinnedHttpsCheck,
  timeoutMs = 8000,
} = {}) {
  const checkedAt = new Date().toISOString();
  const target = String(expectedTarget || "").toLowerCase().replace(/\.$/, "");
  const result = {
    domain, expectedTarget: target || null, status: "pendente", checkedAt,
    dns: { ok: false, cnameChain: [], addresses: [], detail: "" },
    https: { ok: false, statusCode: null, detail: "" },
    detail: "",
  };
  if (!target) {
    result.status = "erro";
    result.detail = "O host público do Radar não está configurado no servidor (PUBLIC_BASE_URL); não há destino esperado para conferir.";
    return result;
  }

  // 1) Cadeia CNAME (seguindo até 5 saltos, com detecção de laço).
  let cnamePointsToTarget = false;
  let sawAnyRecord = false;
  try {
    let current = domain;
    for (let hop = 0; hop < 5; hop++) {
      let cnames;
      try { cnames = await withTimeout(Promise.resolve().then(() => resolveCname(current)), timeoutMs, "Consulta DNS"); }
      catch (error) { if (DNS_MISSING.has(error?.code)) break; throw error; }
      const next = (cnames || []).map(x => String(x).toLowerCase().replace(/\.$/, "")).filter(Boolean);
      if (!next.length) break;
      sawAnyRecord = true;
      result.dns.cnameChain.push(next[0]);
      if (next.includes(target)) { cnamePointsToTarget = true; break; }
      if (result.dns.cnameChain.includes(next[0]) && hop > 0) break;
      current = next[0];
    }
  } catch (error) {
    result.status = error?.code === "ETIMEDOUT" ? "propagando" : "erro";
    result.dns.detail = `Falha ao consultar o DNS: ${String(error?.message || error).slice(0, 160)}`;
    result.detail = result.dns.detail;
    return result;
  }

  // 2) Endereços finais do domínio (e do destino esperado, para aceitar
  // ALIAS/ANAME e CNAME achatado, que resolvem direto para o IP).
  const lookupAddresses = async host => {
    const [v4, v6] = await Promise.allSettled([
      withTimeout(Promise.resolve().then(() => resolve4(host)), timeoutMs, "Consulta DNS"),
      withTimeout(Promise.resolve().then(() => resolve6(host)), timeoutMs, "Consulta DNS"),
    ]);
    const addresses = [];
    for (const settled of [v4, v6]) if (settled.status === "fulfilled") addresses.push(...(settled.value || []));
    return addresses;
  };
  result.dns.addresses = await lookupAddresses(domain);
  if (result.dns.addresses.length) sawAnyRecord = true;

  // Anti-SSRF: se qualquer endereço resolvido for privado/reservado, a
  // verificação para aqui e nenhuma conexão é feita.
  const privateAddress = result.dns.addresses.find(ip => isPrivateIp(ip));
  if (privateAddress) {
    result.status = "erro";
    result.dns.detail = `O domínio resolve para um endereço interno/reservado (${privateAddress}); a verificação foi bloqueada por segurança. Corrija o DNS para apontar para ${target}.`;
    result.detail = result.dns.detail;
    return result;
  }

  let addressMatchesTarget = false;
  if (!cnamePointsToTarget && result.dns.addresses.length) {
    const targetAddresses = await lookupAddresses(target);
    addressMatchesTarget = result.dns.addresses.some(ip => targetAddresses.includes(ip));
  }
  result.dns.ok = cnamePointsToTarget || addressMatchesTarget;

  if (!result.dns.ok) {
    if (!sawAnyRecord) {
      result.status = "pendente";
      result.dns.detail = `Nenhum registro DNS encontrado para ${domain} ainda. Crie os registros indicados no provedor do domínio e verifique de novo.`;
    } else {
      result.status = "erro";
      const found = result.dns.cnameChain.length ? `CNAME → ${result.dns.cnameChain[result.dns.cnameChain.length - 1]}` : `endereços ${result.dns.addresses.join(", ")}`;
      result.dns.detail = `O DNS de ${domain} aponta para outro lugar (${found}); o esperado é ${target}. Corrija o registro no provedor.`;
    }
    result.detail = result.dns.detail;
    return result;
  }
  result.dns.detail = cnamePointsToTarget
    ? `DNS correto: ${domain} → ${target}.`
    : `DNS correto: ${domain} resolve para o mesmo endereço de ${target} (ALIAS/achatado).`;

  // 3) HTTPS no domínio, fixado no IP validado, sem seguir redirect.
  if (!result.dns.addresses.length) {
    result.status = "propagando";
    result.https.detail = "O CNAME está certo, mas o domínio ainda não resolve para um endereço final. Aguarde a propagação e verifique de novo.";
    result.detail = result.https.detail;
    return result;
  }
  const httpsResult = await withTimeout(
    Promise.resolve().then(() => httpsCheck({ domain, addresses: result.dns.addresses, timeoutMs })),
    timeoutMs + 2000, "Verificação HTTPS"
  ).catch(error => ({ ok: false, errorCode: error?.code || null, detail: String(error?.message || error).slice(0, 200) }));

  if (httpsResult.blocked) {
    result.status = "erro";
    result.https.detail = httpsResult.detail || "Destino bloqueado por segurança.";
    result.detail = result.https.detail;
    return result;
  }
  if (!httpsResult.ok) {
    // DNS certo + TLS/conexão falhando = certificado ainda não emitido ou
    // domínio ainda não adicionado na hospedagem: propagando, não ativo.
    result.status = "propagando";
    result.https.detail = `DNS correto, mas o HTTPS ainda não respondeu (${httpsResult.errorCode || "erro de conexão"}). Confira se o domínio foi adicionado na hospedagem do Radar (Render) para o certificado ser emitido e aguarde a propagação.`;
    result.detail = result.https.detail;
    return result;
  }
  result.https.statusCode = httpsResult.statusCode;
  if (httpsResult.statusCode >= 300 && httpsResult.statusCode < 400 && httpsResult.location) {
    let locationHost = null;
    try { locationHost = new URL(httpsResult.location, `https://${domain}/`).hostname.toLowerCase(); } catch { /* mantém null */ }
    const allowed = locationHost && (hostMatchesDomain(locationHost, domain) || locationHost === target);
    if (!allowed) {
      result.status = "erro";
      result.https.detail = `O domínio redireciona para outro host (${locationHost || "destino inválido"}); a verificação não segue redirecionamentos externos. Confira o DNS/hospedagem.`;
      result.detail = result.https.detail;
      return result;
    }
  }
  if (httpsResult.statusCode >= 200 && httpsResult.statusCode < 400) {
    result.status = "ativo";
    result.https.ok = true;
    result.https.detail = `HTTPS respondendo (HTTP ${httpsResult.statusCode}) com certificado válido para ${domain}.`;
    result.detail = `Domínio ativo: DNS apontando para o Radar e HTTPS respondendo em https://${domain}/.`;
    return result;
  }
  result.status = "erro";
  result.https.detail = `O HTTPS respondeu HTTP ${httpsResult.statusCode}. O domínio chegou a um servidor, mas o site não foi entregue; confira se o domínio foi adicionado na hospedagem do Radar.`;
  result.detail = result.https.detail;
  return result;
}

// --- Registro de publicação -------------------------------------------------
export function normalizePublishTrigger(trigger) {
  return PUBLISH_TRIGGERS.includes(trigger) ? trigger : "manual";
}

// Carimba uma publicação no registro do site (sem apagar o restante):
// quando, como (manual/automática/lote), versão do gerador e destino.
// Prévia não conta como publicação.
export function stampPublication(record, { trigger = "manual", target = "radar", url = null, at = new Date().toISOString(), generatorVersion = GENERATOR_VERSION } = {}) {
  const cleanTrigger = normalizePublishTrigger(trigger);
  const next = { ...(record || {}) };
  if (cleanTrigger === "preview") return next;
  next.lastPublishedAt = at;
  next.generatorVersion = generatorVersion;
  next.publishCount = (Number(next.publishCount) || 0) + 1;
  const history = Array.isArray(next.publishHistory) ? [...next.publishHistory] : [];
  history.push({ at, trigger: cleanTrigger, target, url: url || null, generatorVersion });
  next.publishHistory = history.slice(-20);
  return next;
}

// Status honesto de um site para o painel de vários sites.
// `info` guarda domínio/auto-republicação por site (pode existir antes da
// primeira publicação); `record` é o registro publicado em si.
export function sitePublishSummary(record, platform, info = {}) {
  const published = Boolean(record?.platform || record?.html);
  const lastPublishedAt = record?.lastPublishedAt || record?.cloudflarePublishedAt || (published ? record?.updatedAt || null : null);
  const platformUpdatedAt = platform?.updatedAt || record?.platform?.updatedAt || null;
  let status = "rascunho";
  if (published) {
    status = platformUpdatedAt && lastPublishedAt && Date.parse(platformUpdatedAt) > Date.parse(lastPublishedAt)
      ? "desatualizado"
      : "publicado";
  }
  return {
    id: String(record?.id ?? platform?.id ?? ""),
    name: platform?.name || record?.platform?.name || "Sem nome",
    type: platform?.type || record?.platform?.type || "other",
    status,
    published,
    lastPublishedAt,
    generatorVersion: record?.generatorVersion || null,
    publishCount: Number(record?.publishCount) || 0,
    autoRepublish: info?.autoRepublish === true,
    customDomain: info?.customDomain || null,
    domainStatus: info?.customDomain ? (DOMAIN_STATUSES.includes(info.domainStatus) ? info.domainStatus : "pendente") : null,
    domainCheckedAt: info?.domainCheckedAt || null,
    domainDetail: info?.domainDetail || null,
    cloudflareUrl: record?.cloudflareUrl || null,
    cloudflarePublishedAt: record?.cloudflarePublishedAt || null,
    updatedAt: platformUpdatedAt,
  };
}

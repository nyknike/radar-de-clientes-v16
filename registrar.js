// V21.20.3 — Domínio automático: registrador plugável (Cloudflare Registrar
// API beta ou Porkbun) + orquestração segura do provisionamento.
//
// Desenho (decisão do dono): pagamento/recebimento fica por último. Esta
// versão nasce pronta para o evento interno "pagamento confirmado" chamar
// provisionDomain(); enquanto o pagamento não existe, o dono dispara o
// mesmo caminho por endpoint protegido (permissão domains.provision, só
// dono). Nenhum checkout novo é inventado aqui.
//
// Segurança do dinheiro:
// - Sem credencial do registrador: recurso desligado, erro claro, resto do
//   sistema intacto. Segredo só em variável de ambiente; nunca em código,
//   zip, log ou resposta da API.
// - Antes de registrar: disponibilidade e preço conferidos NA HORA;
//   domínio ocupado aborta sem cobrar; preço acima do teto configurável
//   aborta sem cobrar; só extensões permitidas; premium fora por padrão.
// - Idempotência por site+domínio: disparo duplo nunca registra/cobra 2x
//   (o estado já registrado pula direto para as etapas seguras: DNS).
// - Registro de domínio é irreversível e sem reembolso no provedor; por
//   isso ele só acontece depois de todas as travas, uma única vez.
// - Falha depois do registro NÃO tenta registrar de novo: o estado guarda
//   "registrado" e a retomada só refaz DNS/verificação (etapas seguras).
// - Renovação automática desligada por padrão; ligar exige ação explícita
//   do dono. O Radar alerta 30/7 dias antes do vencimento, sem cobrar.
//
// Limites honestos: .com.br (Registro.br) NÃO entra nesta automação; as
// extensões suportadas dependem do provedor. A conta do registrador e o
// cartão/saldo dela precisam de titular adulto — o sistema automatiza o
// trabalho, não contorna a regra de quem guarda o dinheiro.
import { normalizeDomain, domainCanonicalKey } from "./publishing.js";

export const REGISTRAR_PROVIDERS = ["cloudflare", "porkbun"];
export const DEFAULT_ALLOWED_TLDS = ["com", "net", "org", "store", "site", "online"];
export const DEFAULT_MAX_PRICE = 25; // USD
// V21.20.5: teto RÍGIDO — variável de ambiente pode baixar, nunca elevar
// acima de US$ 25 por domínio.
export const HARD_MAX_PRICE_USD = 25;
export const AUTO_DOMAIN_STATUSES = ["registrando", "registrado", "propagando", "ativo", "erro"];

export class RegistrarError extends Error {
  constructor(message, code = "registrar_error", status = 502) {
    super(message);
    this.name = "RegistrarError";
    this.code = code;
    this.status = status;
  }
}

function cleanEnv(value) { return String(value ?? "").trim(); }

// Base de mock só fora de produção (mesmo padrão do MP_API_BASE_URL).
function mockBaseUrl(env) {
  if (env.NODE_ENV !== "production" && env.REGISTRAR_API_BASE_URL) {
    try {
      const url = new URL(env.REGISTRAR_API_BASE_URL);
      if (url.protocol === "http:" || url.protocol === "https:") return url.origin + url.pathname.replace(/\/$/, "");
    } catch { /* ignora base inválida */ }
  }
  return null;
}

export function parseAllowedTlds(env = {}) {
  const raw = cleanEnv(env.RADAR_DOMAIN_ALLOWED_TLDS);
  if (!raw) return [...DEFAULT_ALLOWED_TLDS];
  const list = raw.split(",").map(x => x.trim().toLowerCase().replace(/^\./, "")).filter(x => /^[a-z]{2,}$/.test(x));
  return list.length ? [...new Set(list)] : [...DEFAULT_ALLOWED_TLDS];
}

export function parseMaxPrice(env = {}) {
  const value = Number(cleanEnv(env.RADAR_DOMAIN_MAX_PRICE));
  const configured = Number.isFinite(value) && value > 0 ? value : DEFAULT_MAX_PRICE;
  return Math.min(configured, HARD_MAX_PRICE_USD);
}

// Configuração pública (sem segredo) + credenciais internas separadas.
export function registrarConfig(env = process.env) {
  const requested = cleanEnv(env.RADAR_REGISTRAR_PROVIDER).toLowerCase();
  const cloudflareToken = cleanEnv(env.CLOUDFLARE_REGISTRAR_API_TOKEN) || cleanEnv(env.CLOUDFLARE_API_TOKEN);
  const cloudflareAccount = cleanEnv(env.CLOUDFLARE_ACCOUNT_ID);
  const porkbunKey = cleanEnv(env.PORKBUN_API_KEY);
  const porkbunSecret = cleanEnv(env.PORKBUN_SECRET_API_KEY);
  const available = {
    cloudflare: Boolean(cloudflareToken && cloudflareAccount),
    porkbun: Boolean(porkbunKey && porkbunSecret),
  };
  let provider = null;
  if (REGISTRAR_PROVIDERS.includes(requested)) provider = available[requested] ? requested : null;
  else if (available.cloudflare) provider = "cloudflare";
  else if (available.porkbun) provider = "porkbun";
  return {
    configured: Boolean(provider),
    provider,
    requestedProvider: REGISTRAR_PROVIDERS.includes(requested) ? requested : null,
    maxPrice: parseMaxPrice(env),
    allowedTlds: parseAllowedTlds(env),
    allowPremium: cleanEnv(env.RADAR_DOMAIN_ALLOW_PREMIUM) === "1",
    credentials: { cloudflareToken, cloudflareAccount, porkbunKey, porkbunSecret },
    mockBase: mockBaseUrl(env),
  };
}

export function publicRegistrarStatus(config) {
  return {
    configured: config.configured,
    provider: config.provider,
    maxPrice: config.maxPrice,
    currency: "USD",
    allowedTlds: config.allowedTlds,
    allowPremium: config.allowPremium,
    detail: config.configured
      ? `Registrador conectado (${config.provider === "cloudflare" ? "Cloudflare Registrar" : "Porkbun"}). Teto de preço por domínio: US$ ${config.maxPrice}.`
      : "Domínio automático desligado: nenhuma conta de registrador configurada no servidor. O resto do Radar funciona normalmente; o domínio manual (cadastrar + DNS guiado) continua disponível.",
  };
}

export function domainTld(domain) {
  const labels = String(domain || "").toLowerCase().split(".").filter(Boolean);
  return labels.length >= 2 ? labels[labels.length - 1] : "";
}

// Só domínio raiz registrável (sem www/subdomínio) e extensão permitida.
export function validateRegistrableDomain(input, allowedTlds = DEFAULT_ALLOWED_TLDS) {
  const normalized = normalizeDomain(input);
  if (!normalized.ok) return normalized;
  const domain = domainCanonicalKey(normalized.domain);
  const labels = domain.split(".");
  if (labels.length !== 2) {
    return { ok: false, error: "Para registrar automaticamente, informe o domínio raiz sem www e sem subdomínio (ex.: seunegocio.com). Domínios .com.br são pelo Registro.br e não entram nesta automação." };
  }
  const tld = labels[1];
  if (!allowedTlds.includes(tld)) {
    return { ok: false, error: `A extensão .${tld} não está liberada para registro automático. Extensões permitidas: ${allowedTlds.map(x => "." + x).join(", ")}. (.com.br é pelo Registro.br e fica fora desta automação.)` };
  }
  return { ok: true, domain, tld };
}

export function idempotencyKeyFor(siteId, domain) {
  return `domain:${String(siteId)}:${domainCanonicalKey(domain)}`;
}

// Alerta de expiração: 30 dias, 7 dias, vencido. Nunca cobra sozinho.
export function expiryAlert(expiresAt, now = new Date()) {
  if (!expiresAt) return null;
  const expiry = new Date(expiresAt).getTime();
  if (Number.isNaN(expiry)) return null;
  const days = Math.ceil((expiry - now.getTime()) / 86400000);
  if (days < 0) return { level: "vencido", days, detail: `Domínio vencido há ${Math.abs(days)} dia(s). Renove no registrador para não perder o endereço.` };
  if (days <= 7) return { level: "7dias", days, detail: `Domínio vence em ${days} dia(s). Renove agora para não perder o endereço.` };
  if (days <= 30) return { level: "30dias", days, detail: `Domínio vence em ${days} dia(s). Programe a renovação.` };
  return null;
}

async function fetchJson(fetchImpl, url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...options, signal: controller.signal });
    const data = await response.json().catch(() => null);
    return { status: response.status, ok: response.ok, data };
  } catch (error) {
    if (error?.name === "AbortError") throw new RegistrarError("O registrador demorou demais para responder. Nada foi cobrado; tente de novo.", "registrar_timeout", 504);
    throw new RegistrarError("Falha de comunicação com o registrador. Nada foi cobrado; tente de novo.", "registrar_network", 502);
  } finally {
    clearTimeout(timer);
  }
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

// --- Cloudflare Registrar API (beta) ---------------------------------------
// search: GET /accounts/{id}/registrar/domain-search?q=
// check:  POST /accounts/{id}/registrar/domain-check {domains:[...]}
// register: POST /accounts/{id}/registrar/registrations {domain_name, auto_renew}
// DNS: zona na mesma conta (POST /zones) + registros (POST /zones/{id}/dns_records).
// A cobrança sai do método de pagamento padrão da conta Cloudflare.
function cloudflareClient(config, fetchImpl, timeoutMs) {
  const { cloudflareToken: token, cloudflareAccount: account } = config.credentials;
  const base = config.mockBase || "https://api.cloudflare.com/client/v4";
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  const call = async (method, pathName, body) => {
    const { status, ok, data } = await fetchJson(fetchImpl, `${base}${pathName}`, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    }, timeoutMs);
    if (!ok || data?.success === false) {
      const detail = data?.errors?.[0]?.message || data?.error || `HTTP ${status}`;
      throw new RegistrarError(`Cloudflare recusou a operação: ${String(detail).slice(0, 300)}`, "cloudflare_error", status >= 400 && status < 500 ? 422 : 502);
    }
    return data?.result ?? data;
  };
  const parseCheck = (item, fallbackDomain) => ({
    domain: String(item?.domain || item?.name || fallbackDomain || "").toLowerCase(),
    available: item?.available === true || item?.registrable === true || item?.status === "available",
    price: num(item?.price ?? item?.registration_price ?? item?.pricing?.registration),
    currency: String(item?.currency || "USD").toUpperCase(),
    premium: item?.premium === true || item?.is_premium === true,
  });
  return {
    provider: "cloudflare",
    async search(query) {
      const result = await call("GET", `/accounts/${account}/registrar/domain-search?q=${encodeURIComponent(query)}`);
      const items = Array.isArray(result) ? result : (result?.domains || result?.results || []);
      return items.map(item => parseCheck(item)).filter(x => x.domain);
    },
    async check(domain) {
      const result = await call("POST", `/accounts/${account}/registrar/domain-check`, { domains: [domain] });
      const items = Array.isArray(result) ? result : (result?.domains || result?.results || [result]);
      const found = items.map(item => parseCheck(item, domain)).find(x => x.domain === domain) || parseCheck(items[0], domain);
      return { ...found, domain };
    },
    async register(domain, { autoRenew = false } = {}) {
      const result = await call("POST", `/accounts/${account}/registrar/registrations`, { domain_name: domain, auto_renew: autoRenew === true });
      const info = Array.isArray(result) ? result[0] : result;
      return {
        domain,
        status: String(info?.status || "registered"),
        expiresAt: info?.expires_at || info?.expiration_date || info?.expiresAt || null,
        price: num(info?.price ?? info?.charged_price),
        currency: String(info?.currency || "USD").toUpperCase(),
      };
    },
    async setDns(domain, targetHost) {
      // Zona na conta (se já existir, a Cloudflare devolve a existente/erro
      // de duplicada; nesse caso buscamos pelo nome).
      let zoneId = null;
      try {
        const zone = await call("POST", "/zones", { name: domain, type: "full" });
        zoneId = zone?.id || null;
      } catch (error) {
        if (!/already exists|duplicate|1061/i.test(error.message)) throw error;
      }
      if (!zoneId) {
        const zones = await call("GET", `/zones?name=${encodeURIComponent(domain)}`);
        zoneId = (Array.isArray(zones) ? zones[0]?.id : zones?.[0]?.id) || null;
      }
      if (!zoneId) throw new RegistrarError("Domínio registrado, mas não foi possível localizar a zona DNS na Cloudflare. Use Retomar para tentar só o DNS de novo.", "dns_zone_missing");
      // CNAME na raiz com achatamento da Cloudflare + www, ambos para o Radar.
      for (const name of [domain, `www.${domain}`]) {
        try {
          await call("POST", `/zones/${zoneId}/dns_records`, { type: "CNAME", name, content: targetHost, proxied: false, ttl: 3600 });
        } catch (error) {
          if (!/already exists|duplicate|81057|81053/i.test(error.message)) throw error;
        }
      }
      return { records: [`CNAME @ → ${targetHost}`, `CNAME www → ${targetHost}`] };
    },
    async setAutoRenew(domain, enabled) {
      await call("PATCH", `/accounts/${account}/registrar/registrations/${encodeURIComponent(domain)}`, { auto_renew: enabled === true });
      return { domain, autoRenew: enabled === true };
    },
  };
}

// --- Porkbun (saldo pré-pago) ----------------------------------------------
// check: POST /domain/checkDomain/{domain}; create: POST /domain/create/{domain}
// (cost em centavos + agreeToTerms); DNS: POST /dns/create/{domain}.
function porkbunClient(config, fetchImpl, timeoutMs) {
  const { porkbunKey: apikey, porkbunSecret: secretapikey } = config.credentials;
  const base = config.mockBase || "https://api.porkbun.com/api/json/v3";
  const call = async (pathName, body = {}) => {
    const { status, data } = await fetchJson(fetchImpl, `${base}${pathName}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apikey, secretapikey, ...body }),
    }, timeoutMs);
    if (!data || data.status !== "SUCCESS") {
      const detail = data?.message || `HTTP ${status}`;
      throw new RegistrarError(`Porkbun recusou a operação: ${String(detail).slice(0, 300)}`, "porkbun_error", 422);
    }
    return data;
  };
  return {
    provider: "porkbun",
    async search(query, allowedTlds) {
      const label = String(query || "").toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, "");
      if (!label) return [];
      const results = [];
      for (const tld of allowedTlds.slice(0, 6)) results.push(await this.check(`${label}.${tld}`));
      return results;
    },
    async check(domain) {
      const data = await call(`/domain/checkDomain/${encodeURIComponent(domain)}`);
      const r = data.response || {};
      return {
        domain,
        available: r.avail === "yes" || r.avail === true,
        price: num(r.price),
        currency: "USD",
        premium: r.premium === "yes" || r.premium === true,
      };
    },
    async register(domain, { price } = {}) {
      const cost = price != null ? Math.round(Number(price) * 100) : undefined;
      const data = await call(`/domain/create/${encodeURIComponent(domain)}`, { cost, agreeToTerms: "yes" });
      return {
        domain,
        status: "registered",
        expiresAt: data.expiresAt || data.response?.expiresAt || null,
        price: price ?? null,
        currency: "USD",
      };
    },
    async setDns(domain, targetHost) {
      for (const name of ["", "www"]) {
        try {
          await call(`/dns/create/${encodeURIComponent(domain)}`, { name, type: "CNAME", content: targetHost, ttl: 3600 });
        } catch (error) {
          if (!/already|duplicate|exists/i.test(error.message)) throw error;
        }
      }
      return { records: [`CNAME @ → ${targetHost}`, `CNAME www → ${targetHost}`] };
    },
    async setAutoRenew() {
      throw new RegistrarError("No Porkbun, a renovação automática é ligada no painel da conta (Auto-Renew do domínio). O Radar continua alertando 30/7 dias antes.", "auto_renew_unsupported", 422);
    },
  };
}

export function createRegistrarClient(config, { fetchImpl = fetch, timeoutMs = 20000 } = {}) {
  if (!config?.configured) return null;
  return config.provider === "porkbun"
    ? porkbunClient(config, fetchImpl, timeoutMs)
    : cloudflareClient(config, fetchImpl, timeoutMs);
}

// Orquestração: o caminho que o "pagamento confirmado" vai chamar.
// existing = automação já gravada para este site (idempotência/retomada).
// onStep(step) recebe cada etapa para persistir/auditar sem segredos.
export async function provisionDomain({ client, config, domain, radarHost, existing = null, autoRenew = false, onStep = null, onRegistered = null }) {
  const steps = [];
  const step = async (name, detail, extra = {}) => { const entry = { step: name, detail, at: new Date().toISOString(), ...extra }; steps.push(entry); if (onStep) await onStep(entry); return entry; };
  if (!client) throw new RegistrarError("Domínio automático desligado: nenhuma conta de registrador configurada no servidor.", "registrar_not_configured", 503);
  const validated = validateRegistrableDomain(domain, config.allowedTlds);
  if (!validated.ok) throw new RegistrarError(validated.error, "domain_invalid", 400);
  const target = validated.domain;
  if (!radarHost) throw new RegistrarError("Host público do Radar não configurado (PUBLIC_BASE_URL); sem ele o DNS não tem para onde apontar.", "radar_host_missing", 503);

  // V21.20.5: registro prévio gravado (registeredAt) vale mesmo se uma
  // falha posterior deixou status "erro": a retomada pula disponibilidade
  // e vai direto ao DNS — nunca trata domínio já pago como "ocupado".
  const alreadyRegistered = existing?.domain === target
    && (["registrado", "propagando", "ativo"].includes(existing?.status) || Boolean(existing?.registeredAt));
  let registration = alreadyRegistered
    ? { domain: target, status: existing.status, expiresAt: existing.expiresAt || null, price: existing.price ?? null, currency: existing.currency || "USD", registeredAt: existing.registeredAt || null }
    : null;
  const maxPrice = Math.min(Number(config.maxPrice) > 0 ? Number(config.maxPrice) : DEFAULT_MAX_PRICE, HARD_MAX_PRICE_USD);

  if (!alreadyRegistered) {
    await step("verificando", `Conferindo disponibilidade e preço de ${target} na hora.`);
    const check = await client.check(target);
    if (!check.available) {
      await step("ocupado", `${target} não está disponível para registro. Nada foi cobrado.`);
      throw new RegistrarError(`O domínio ${target} não está disponível (já registrado por outra pessoa). Nada foi cobrado; escolha outro nome.`, "domain_unavailable", 409);
    }
    if (check.premium && !config.allowPremium) {
      await step("premium", `${target} é domínio premium e está fora da automação. Nada foi cobrado.`);
      throw new RegistrarError(`O domínio ${target} é premium (preço especial) e não entra no registro automático. Nada foi cobrado.`, "domain_premium", 422);
    }
    if (check.price == null) {
      throw new RegistrarError("O registrador não informou o preço; por segurança, nada foi registrado nem cobrado.", "price_unknown", 502);
    }
    if (String(check.currency || "USD").toUpperCase() !== "USD") {
      await step("moeda_diferente", `${target} foi cotado em ${check.currency}, não USD. Nada foi cobrado.`);
      throw new RegistrarError(`O domínio ${target} foi cotado em ${check.currency}, moeda diferente de USD. Por segurança (teto em dólar), nada foi registrado nem cobrado.`, "currency_not_usd", 422);
    }
    if (check.price > maxPrice) {
      await step("preco_acima_do_teto", `${target} custa ${check.currency} ${check.price}, acima do teto de US$ ${maxPrice}. Nada foi cobrado.`);
      throw new RegistrarError(`O domínio ${target} custa ${check.currency} ${check.price}, acima do teto de US$ ${maxPrice} (teto rígido de US$ ${HARD_MAX_PRICE_USD}; RADAR_DOMAIN_MAX_PRICE só pode baixar). Nada foi cobrado.`, "price_above_cap", 422);
    }
    await step("registrando", `Registrando ${target} por ${check.currency} ${check.price} (registro irreversível, sem reembolso no provedor).`);
    registration = await client.register(target, { autoRenew: autoRenew === true, price: check.price });
    if (registration.price == null) registration.price = check.price;
    registration.registeredAt = new Date().toISOString();
    // V21.20.5: persistir "registrado" IMEDIATAMENTE (onRegistered/onStep
    // aguardados) antes do DNS — falha no DNS não perde o registro pago.
    if (onRegistered) await onRegistered({ domain: target, provider: client.provider, price: registration.price ?? null, currency: registration.currency || "USD", expiresAt: registration.expiresAt || null, registeredAt: registration.registeredAt });
    await step("registrado", `${target} registrado${registration.expiresAt ? `, vence em ${registration.expiresAt}` : ""}.`,
      { price: registration.price ?? null, currency: registration.currency || "USD", expiresAt: registration.expiresAt || null, registeredAt: registration.registeredAt });
  } else {
    await step("ja_registrado", `${target} já estava registrado para este site; nenhum novo registro/cobrança. Retomando só as etapas seguras.`);
  }

  await step("dns", `Apontando ${target} e www.${target} para o Radar (${radarHost}).`);
  const dns = await client.setDns(target, radarHost);
  await step("propagando", "DNS criado. Aguardando propagação e HTTPS; use Verificar para confirmar quando ficar ativo.");
  return {
    domain: target,
    provider: client.provider,
    status: "propagando",
    price: registration.price ?? null,
    currency: registration.currency || "USD",
    registeredAt: registration.registeredAt || null,
    expiresAt: registration.expiresAt || null,
    autoRenew: autoRenew === true,
    dnsRecords: dns.records,
    steps,
    alreadyRegistered,
  };
}

// Resumo público da automação gravada (sem segredo, com alerta de expiração).
export function publicDomainAutomation(info, now = new Date()) {
  const auto = info?.domainAutomation;
  if (!auto?.domain) return null;
  return {
    domain: auto.domain,
    provider: auto.provider || null,
    status: AUTO_DOMAIN_STATUSES.includes(auto.status) ? auto.status : "erro",
    price: auto.price ?? null,
    currency: auto.currency || "USD",
    registeredAt: auto.registeredAt || null,
    expiresAt: auto.expiresAt || null,
    autoRenew: auto.autoRenew === true,
    lastError: auto.lastError || null,
    updatedAt: auto.updatedAt || null,
    history: Array.isArray(auto.history) ? auto.history.slice(-12) : [],
    expiryAlert: expiryAlert(auto.expiresAt, now),
  };
}

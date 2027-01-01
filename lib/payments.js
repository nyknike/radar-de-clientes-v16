// V21.15.0 — Pagamentos Mercado Pago por site/restaurante.
//
// Decisão do Senhor Nike (2026-12-14): o dinheiro cai DIRETO na conta
// Mercado Pago de cada restaurante. Nada passa por conta da plataforma.
//
// Caminho escolhido nesta versão: credenciais do próprio restaurante
// (access token + segredo de webhook da aplicação dele), coladas pelo
// dono/admin no painel e guardadas CRIPTOGRAFADAS (AES-256-GCM) com a
// chave de ambiente PAYMENT_CREDENTIALS_KEY. O OAuth de marketplace do
// Mercado Pago (authorization code + refresh token) exige uma aplicação
// da plataforma com client_id/client_secret e redirect URI cadastrados,
// que ainda não existem; o registro de configuração já guarda os campos
// de origem (source: "credentials" | "oauth") para migrar depois sem
// mudar o restante do fluxo (checkout/webhook usam só o token do site).
import crypto from "node:crypto";

export const PAYMENT_STATUSES = ["pending", "approved", "rejected", "cancelled", "refunded", "expired"];

// PAYMENT_CREDENTIALS_KEY: 32 bytes em hexadecimal (64 caracteres) ou base64.
// Sem chave válida, pagamentos ficam desabilitados — nunca salvar token puro.
export function parseCredentialsKey(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^[0-9a-fA-F]{64}$/.test(value)) return Buffer.from(value, "hex");
  try {
    const buf = Buffer.from(value, "base64");
    if (buf.length === 32) return buf;
  } catch { /* chave inválida */ }
  return null;
}
export function credentialsKeyConfigured(env = process.env) {
  return parseCredentialsKey(env.PAYMENT_CREDENTIALS_KEY) !== null;
}

export function encryptSecret(plaintext, key, aad = "") {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  if (aad) cipher.setAAD(Buffer.from(String(aad), "utf8"));
  const data = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ["v1", iv.toString("base64url"), tag.toString("base64url"), data.toString("base64url")].join(":");
}
export function decryptSecret(encoded, key, aad = "") {
  const parts = String(encoded || "").split(":");
  if (parts.length !== 4 || parts[0] !== "v1") throw new Error("Credencial armazenada em formato desconhecido.");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(parts[1], "base64url"));
  if (aad) decipher.setAAD(Buffer.from(String(aad), "utf8"));
  decipher.setAuthTag(Buffer.from(parts[2], "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(parts[3], "base64url")), decipher.final()]).toString("utf8");
}
export function maskSecret(value) {
  const v = String(value || "");
  if (!v) return "";
  return v.length <= 8 ? "••••" : `${v.slice(0, 4)}••••${v.slice(-4)}`;
}

// Visão pública/administrativa da configuração: status e máscara, nunca o
// token nem o segredo (nem criptografados).
export function publicPaymentConfig(siteId, record, env = process.env) {
  const keyOk = credentialsKeyConfigured(env);
  if (!record) {
    return { siteId: String(siteId), connected: false, provider: "mercadopago", encryptionConfigured: keyOk, environment: null, collectorId: null, accessTokenMask: "", webhookSecretConfigured: false, source: null, connectedAt: null, updatedAt: null };
  }
  return {
    siteId: String(siteId),
    connected: Boolean(record.accessTokenEnc && record.webhookSecretEnc),
    provider: "mercadopago",
    encryptionConfigured: keyOk,
    environment: record.environment || null,
    collectorId: record.collectorId || null,
    accessTokenMask: record.accessTokenMask || "••••",
    webhookSecretConfigured: Boolean(record.webhookSecretEnc),
    source: record.source || "credentials",
    connectedAt: record.connectedAt || null,
    updatedAt: record.updatedAt || null
  };
}

// V21.20.5: chave de idempotência determinística por site+pedido+método.
// Retry após timeout (sem transação gravada) reusa a MESMA chave e o MP
// devolve o mesmo pagamento em vez de criar um segundo Pix pagável.
// `attempt` só muda quando uma tentativa anterior já consta expirada no
// estado — aí a chave nova evita o MP devolver o Pix vencido.
export function paymentIdempotencyKey(siteId, orderId, method, attempt = 0) {
  const hash = crypto.createHash("sha256")
    .update(`${String(siteId)}:${String(orderId)}:${String(method)}:${Number(attempt) || 0}`)
    .digest("hex").slice(0, 40);
  return `radar-${hash}`;
}

export function buildExternalReference(siteId, orderId) {
  return `radar:v1:${encodeURIComponent(String(siteId))}:${encodeURIComponent(String(orderId))}`;
}
export function parseExternalReference(ref) {
  const m = /^radar:v1:([^:]+):([^:]+)$/.exec(String(ref || ""));
  if (!m) return null;
  try { return { siteId: decodeURIComponent(m[1]), orderId: decodeURIComponent(m[2]) }; } catch { return null; }
}

// Mapeia o status do Mercado Pago para os estados do Radar.
export function mapMercadoPagoStatus(status, statusDetail = "", dateOfExpiration = null, now = Date.now()) {
  const s = String(status || "").toLowerCase();
  const detail = String(statusDetail || "").toLowerCase();
  if (s === "approved") return "approved";
  if (s === "refunded" || s === "charged_back") return "refunded";
  if (s === "rejected") return "rejected";
  if (s === "cancelled") return detail.includes("expired") || detail.includes("expiration") ? "expired" : "cancelled";
  if (["pending", "in_process", "in_mediation", "authorized"].includes(s)) {
    if (dateOfExpiration && new Date(dateOfExpiration).getTime() < now) return "expired";
    return "pending";
  }
  return "pending";
}

// Validação oficial da assinatura do webhook (x-signature: ts=...,v1=...).
// Manifesto: id:<data.id>;request-id:<x-request-id>;ts:<ts>;
// (partes ausentes são omitidas; data.id alfanumérico vai em minúsculas).
export function webhookManifest({ dataId, requestId, ts }) {
  const parts = [];
  if (dataId !== undefined && dataId !== null && String(dataId) !== "") {
    const id = String(dataId);
    parts.push(`id:${/^[a-zA-Z0-9]+$/.test(id) ? id.toLowerCase() : id};`);
  }
  if (requestId) parts.push(`request-id:${requestId};`);
  if (ts) parts.push(`ts:${ts};`);
  return parts.join("");
}
export function verifyWebhookSignature({ signatureHeader, requestId, dataId, secret }) {
  if (!secret || !signatureHeader) return false;
  const fields = {};
  for (const part of String(signatureHeader).split(",")) {
    const idx = part.indexOf("=");
    if (idx > 0) fields[part.slice(0, idx).trim()] = part.slice(idx + 1).trim();
  }
  if (!fields.ts || !fields.v1) return false;
  const manifest = webhookManifest({ dataId, requestId, ts: fields.ts });
  const expected = crypto.createHmac("sha256", String(secret)).update(manifest).digest("hex");
  const a = Buffer.from(fields.v1.toLowerCase()), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
export function signWebhookForTest({ dataId, requestId, ts, secret }) {
  const manifest = webhookManifest({ dataId, requestId, ts });
  const v1 = crypto.createHmac("sha256", String(secret)).update(manifest).digest("hex");
  return `ts=${ts},v1=${v1}`;
}

export function mercadoPagoBaseUrl(env = process.env) {
  // Override só fora de produção (mock local/testes). Em produção o token do
  // restaurante nunca pode ser enviado para outro host por variável errada.
  if (env.NODE_ENV !== "production" && env.MP_API_BASE_URL) {
    try {
      const url = new URL(env.MP_API_BASE_URL);
      if (["http:", "https:"].includes(url.protocol)) return url.toString().replace(/\/$/, "");
    } catch { /* usa o oficial */ }
  }
  return "https://api.mercadopago.com";
}

export class MercadoPagoError extends Error {
  constructor(message, status = 502) { super(message); this.status = status; }
}

// Cliente mínimo da API do Mercado Pago, sempre com o token DO RESTAURANTE.
export function createMercadoPagoClient({ env = process.env, fetchImpl = fetch } = {}) {
  const base = mercadoPagoBaseUrl(env);
  async function request(path, { method = "GET", token, body, idempotencyKey } = {}) {
    if (!token) throw new MercadoPagoError("Conta Mercado Pago do restaurante não conectada.", 503);
    let response;
    try {
      response = await fetchImpl(`${base}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(idempotencyKey ? { "X-Idempotency-Key": idempotencyKey } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(15000)
      });
    } catch {
      throw new MercadoPagoError("Não foi possível falar com o Mercado Pago agora. Tente novamente.", 502);
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const detail = String(data?.message || data?.error || "").slice(0, 200);
      throw new MercadoPagoError(detail ? `Mercado Pago recusou a operação: ${detail}` : `Mercado Pago respondeu HTTP ${response.status}.`, response.status === 401 || response.status === 403 ? 400 : 502);
    }
    return data;
  }
  return {
    // Confirma de quem é o token (e se ele é válido) sem expor o token.
    async getCollector(token) {
      const me = await request("/users/me", { token });
      return { collectorId: me?.id ? String(me.id) : null, nickname: me?.nickname || null, email: me?.email || null };
    },
    // Pix: POST /v1/payments com o total calculado no servidor.
    async createPixPayment({ token, amount, description, externalReference, payerEmail, notificationUrl, idempotencyKey, expiresAt }) {
      const data = await request("/v1/payments", {
        method: "POST", token, idempotencyKey,
        body: {
          transaction_amount: Math.round(Number(amount) * 100) / 100,
          description: String(description || "Pedido").slice(0, 256),
          payment_method_id: "pix",
          external_reference: externalReference,
          notification_url: notificationUrl,
          date_of_expiration: expiresAt,
          payer: { email: payerEmail }
        }
      });
      const tx = data?.point_of_interaction?.transaction_data || {};
      return {
        id: String(data.id),
        status: data.status,
        statusDetail: data.status_detail || "",
        qrCode: tx.qr_code || "",
        qrCodeBase64: tx.qr_code_base64 || "",
        ticketUrl: tx.ticket_url || "",
        dateOfExpiration: data.date_of_expiration || expiresAt || null,
        raw: data
      };
    },
    // Cartão (e demais meios) via Checkout Pro: preferência/link do MP.
    async createCheckoutPreference({ token, amount, title, externalReference, notificationUrl, backUrls, idempotencyKey, expiresAt, environment }) {
      const data = await request("/checkout/preferences", {
        method: "POST", token, idempotencyKey,
        body: {
          items: [{ id: externalReference, title: String(title || "Pedido").slice(0, 256), quantity: 1, currency_id: "BRL", unit_price: Math.round(Number(amount) * 100) / 100 }],
          external_reference: externalReference,
          notification_url: notificationUrl,
          back_urls: backUrls,
          auto_return: "approved",
          expires: true,
          expiration_date_to: expiresAt
        }
      });
      return {
        id: String(data.id),
        // V21.20.5: conta de teste vai para o sandbox, nunca produção.
        checkoutUrl: environment === "test"
          ? (data.sandbox_init_point || data.init_point || "")
          : (data.init_point || data.sandbox_init_point || ""),
        raw: data
      };
    },
    async getPayment({ token, paymentId }) {
      return request(`/v1/payments/${encodeURIComponent(String(paymentId))}`, { token });
    }
  };
}

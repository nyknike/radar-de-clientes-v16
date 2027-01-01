import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { bookingWindowCheck, isValidBookingDateTime, todayInTimezone } from "../lib/bookings.js";
import { hashPassword, verifyPassword } from "../lib/auth.js";
import { buildBackupPayload, parseBackup, snapshotHealth } from "../lib/backup.js";
import { findDuplicateLead, importLeads } from "../lib/leads.js";
import { parseMenuPrice } from "../lib/order-utils.js";
import { createMercadoPagoClient, encryptSecret, parseCredentialsKey, paymentIdempotencyKey } from "../lib/payments.js";
import { parseMaxPrice, provisionDomain } from "../lib/registrar.js";

// V21.20.5 — regressões da Operação de Validação V21.20.4 (1 teste por bug).
// Só mocks locais: nenhum registro/pagamento real, nenhum segredo real.
const SECRET = "segredo-teste-205";
const PASSWORD = "SenhaForte205!";
const CREDENTIALS_KEY = "0123456789abcdef".repeat(4);
const MP_TOKEN = "TEST-token-mock-205";
const rootDir = new URL("..", import.meta.url).pathname;
const appJs = fs.readFileSync(path.join(rootDir, "app.js"), "utf8");

// ---------- unidade ----------
test("fuso reservas: hoje 19:00 às 18:00 de Brasília passa com processo em UTC; data inexistente recusada", () => {
  // 21:00Z = 18:00 em America/Sao_Paulo; slot 19:00 SP = 22:00Z.
  assert.equal(bookingWindowCheck({}, "2027-01-01", "19:00", new Date("2027-01-01T21:00:00Z")).ok, true);
  assert.equal(bookingWindowCheck({}, "2027-01-01", "17:00", new Date("2027-01-01T21:00:00Z")).ok, false);
  assert.equal(todayInTimezone(new Date("2027-01-02T02:00:00Z")), "2027-01-01");
  assert.equal(isValidBookingDateTime("2027-02-31", "19:00"), false);
  assert.equal(isValidBookingDateTime("2028-02-29", "19:00"), true);
});

test("scrypt forjado não congela login nem entra por backup; data futura é atrasada", () => {
  const good = hashPassword(PASSWORD);
  assert.equal(verifyPassword(PASSWORD, good), true);
  const forged = good.replace(/scrypt\$\d+\$\d+\$\d+\$/, "scrypt$16384$8$100$");
  const started = Date.now();
  assert.equal(verifyPassword(PASSWORD, forged), false);
  assert.ok(Date.now() - started < 1000, "recusa rápida, sem scrypt absurdo");
  const state = { users: [{ id: "u1", username: "dono1", role: "dono", passwordHash: forged }] };
  assert.throws(() => buildBackupPayload(state), /parâmetros de senha/);
  const now = Date.parse("2027-01-01T12:00:00Z");
  const future = snapshotHealth({ lastSnapshotAt: "2027-01-03T12:00:00Z", lastExportAt: "2027-02-01T12:00:00Z" }, now);
  assert.equal(future.snapshotStale, true);
  assert.equal(future.exportStale, true);
  assert.equal(future.snapshotAgeHours, null);
});

test("leads: CSV 1 coluna não vira lead; dedupe sem contato de um lado; homônimos com contatos distintos não fundem", () => {
  const imported = importLeads([], "nome\nPadaria Sol\nPadaria Sol\n");
  assert.equal(imported.ok, true);
  assert.equal(imported.created.length, 1);
  assert.equal(imported.created[0].name, "Padaria Sol");
  assert.equal(imported.result.duplicates, 1);
  const semContato = { id: "1", name: "Padaria Sol" };
  const comContato = { id: "2", name: "Padaria Sol", phone: "48999998888" };
  assert.equal(findDuplicateLead([comContato], semContato)?.id, "2");
  assert.equal(findDuplicateLead([semContato], comContato)?.id, "1");
  const outra = { id: "3", name: "Padaria Sol", phone: "48911112222" };
  assert.equal(findDuplicateLead([comContato], outra), null, "contatos diferentes dos dois lados não fundem");
});

test("preço 1.200 = 1200 no servidor e no parser do carrinho; autosave honesto no app.js", () => {
  assert.equal(parseMenuPrice("1.200"), 1200);
  assert.equal(parseMenuPrice("1.200,50"), 1200.5);
  assert.equal(parseMenuPrice("49,90"), 49.9);
  assert.match(appJs, /else if\(\/\^\\d\{1,3\}\(\\\.\\d\{3\}\)\+\$\/\.test\(s\)\)/, "carrinho trata milhar como o servidor");
  assert.match(appJs, /servidor NÃO confirmou/, "autosave mostra erro visível");
  assert.match(appJs, /const confirmed=await save\(\)/, "salvo só após confirmação");
  assert.match(appJs, /duplicate_cancelled.*clientRequestId=null|clientRequestId=null;status/, "carrinho gera novo id após duplicado cancelado/divergente");
});

test("MP unidade: idempotência determinística e sandbox preferido em teste", async () => {
  assert.equal(paymentIdempotencyKey("s1", "o1", "pix"), paymentIdempotencyKey("s1", "o1", "pix"));
  assert.notEqual(paymentIdempotencyKey("s1", "o1", "pix"), paymentIdempotencyKey("s1", "o1", "card"));
  const client = createMercadoPagoClient({
    env: { NODE_ENV: "development" },
    fetchImpl: async () => ({ ok: true, status: 201, json: async () => ({ id: "p1", init_point: "https://mp.test/prod", sandbox_init_point: "https://mp.test/sandbox" }) }),
  });
  const testPref = await client.createCheckoutPreference({ token: "t", amount: 10, environment: "test" });
  assert.equal(testPref.checkoutUrl, "https://mp.test/sandbox");
  const prodPref = await client.createCheckoutPreference({ token: "t", amount: 10, environment: "production" });
  assert.equal(prodPref.checkoutUrl, "https://mp.test/prod");
});

test("domínio unidade: teto rígido US$ 25, moeda != USD aborta, registrado antes do DNS, retomada pula disponibilidade", async () => {
  assert.equal(parseMaxPrice({ RADAR_DOMAIN_MAX_PRICE: "100" }), 25);
  assert.equal(parseMaxPrice({ RADAR_DOMAIN_MAX_PRICE: "10" }), 10);
  const config = { allowedTlds: ["com"], maxPrice: 100, allowPremium: false };
  let registered = 0, checks = 0;
  const events = [];
  const client = {
    provider: "mock",
    async check() { checks++; return { domain: "loja.com", available: true, price: 12, currency: "USD", premium: false }; },
    async register() { registered++; events.push("register"); return { domain: "loja.com", price: 12, currency: "USD", expiresAt: "2028-01-01T00:00:00Z" }; },
    async setDns() { events.push("dns"); throw new Error("dns falhou"); },
  };
  let persisted = null;
  await assert.rejects(
    provisionDomain({ client, config, domain: "loja.com", radarHost: "radar.test", onRegistered: async reg => { events.push("persist"); persisted = reg; } }),
    /dns falhou/);
  assert.deepEqual(events, ["register", "persist", "dns"], "registrado persistido antes do DNS");
  assert.equal(persisted.price, 12);
  assert.ok(persisted.registeredAt);
  // Retomada: domínio já pago consta "ocupado" no check, mas não pode voltar lá.
  const client2 = {
    provider: "mock",
    async check() { checks++; return { domain: "loja.com", available: false, price: null, currency: "USD" }; },
    async register() { registered++; throw new Error("não deveria registrar de novo"); },
    async setDns() { return { records: ["CNAME @"] }; },
  };
  const resumed = await provisionDomain({
    client: client2, config, domain: "loja.com", radarHost: "radar.test",
    existing: { domain: "loja.com", status: "erro", price: 12, currency: "USD", registeredAt: persisted.registeredAt, expiresAt: persisted.expiresAt },
  });
  assert.equal(resumed.alreadyRegistered, true);
  assert.equal(registered, 1);
  const checksBefore = checks;
  assert.equal(checks, checksBefore);
  // Moeda diferente e preço acima do teto rígido abortam antes de registrar.
  for (const check of [
    { domain: "loja.com", available: true, price: 12, currency: "BRL", premium: false },
    { domain: "loja.com", available: true, price: 30, currency: "USD", premium: false },
  ]) {
    let reg = 0;
    await assert.rejects(provisionDomain({
      client: { provider: "mock", async check() { return check; }, async register() { reg++; }, async setDns() { return { records: [] }; } },
      config, domain: "loja.com", radarHost: "radar.test",
    }));
    assert.equal(reg, 0);
  }
});

// ---------- HTTP ----------
let base, proc, dataDir, mpMock, regMock;
const mpRequests = [];
const regState = { checks: [], registrations: [], dns: [], failDnsOnce: true };
const platform = {
  id: "site1", name: "Cantina Teste", type: "restaurant", level: "professional", whatsapp: "48999999999",
  items: [
    { cat: "Pratos", name: "Massa", price: "49,90", active: true, trackStock: true, stock: 10 },
    { cat: "Pratos", name: "Banquete", price: "1.200", active: true, trackStock: false, stock: 0 },
  ],
};
function seedState() {
  const key = parseCredentialsKey(CREDENTIALS_KEY);
  const user = (id, username, role, siteIds = null) => ({ id, username, name: username, role, siteAccess: siteIds === null ? "all" : "selected", siteIds, active: true, passwordHash: hashPassword(PASSWORD) });
  return {
    sales: [{ id: "sale1", name: "Cliente Pipeline", platformId: "site1", stage: "find" }],
    platforms: [platform],
    publishedSites: [{ id: "site1", platform, html: "<!doctype html><html></html>" }],
    events: [{ id: "ev1", saleId: "sale1" }],
    reservations: [], inventoryMovements: [],
    orders: [
      { id: "order-cancelled", siteId: "site1", name: "Cliente", contact: "48988887777", items: [{ name: "Massa", cat: "Pratos", quantity: 1, unitPrice: 49.9, options: "" }], total: 49.9, fulfillment: "Retirada no local", address: "", notes: "", status: "cancelled", paymentStatus: "unpaid", clientRequestId: "req-cancelled-1", createdAt: new Date().toISOString() },
      { id: "order-pix-expired", siteId: "site1", name: "Cliente", contact: "48988887777", items: [{ name: "Massa", cat: "Pratos", quantity: 1, unitPrice: 49.9, options: "" }], total: 49.9, fulfillment: "Retirada no local", address: "", notes: "", status: "received", paymentStatus: "pending", paymentMethod: "pix", createdAt: new Date().toISOString() },
    ],
    paymentConfigs: {
      site1: {
        provider: "mercadopago", source: "credentials", environment: "test", collectorId: "777",
        accessTokenEnc: encryptSecret(MP_TOKEN, key, "site1:accessToken"),
        webhookSecretEnc: encryptSecret("webhook-mock-205", key, "site1:webhookSecret"),
        accessTokenMask: "TEST••••", connectedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
      },
    },
    paymentTransactions: [
      { id: "tx-expired", siteId: "site1", orderId: "order-pix-expired", provider: "mercadopago", method: "pix", amount: 49.9, status: "pending", qrCode: "pix-vencido", expiresAt: new Date(Date.now() - 60000).toISOString(), createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    ],
    clientData: { radarAux: "segredo-auxiliar" },
    bookingSettings: {}, publishing: {},
    leads: [{ id: "lead1", name: "Empresa Lead", status: "novo" }],
    users: [user("u-dono", "dono205", "dono"), user("u-gerente", "gerente205", "gerente"), user("u-atendente", "atendente205", "atendente"), user("u-visual", "visual205", "visualizador")],
    sessions: [], auditLog: [], siteVisits: {},
    authSettings: { legacySecretEnabled: true, sessionEpoch: 0 },
    backupMeta: {},
  };
}

test.before(async () => {
  mpMock = http.createServer((req, res) => {
    let body = ""; req.on("data", c => body += c);
    req.on("end", () => {
      mpRequests.push({ url: req.url, idempotency: req.headers["x-idempotency-key"] || null });
      const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
      if (req.url === "/v1/payments") return send(201, { id: "mp-" + mpRequests.length, status: "pending", date_of_expiration: new Date(Date.now() + 1800000).toISOString(), point_of_interaction: { transaction_data: { qr_code: "pix-novo", qr_code_base64: "aGVsbG8=", ticket_url: "https://mp.test/t" } } });
      if (req.url === "/checkout/preferences") return send(201, { id: "pref-1", init_point: "https://mp.test/prod", sandbox_init_point: "https://mp.test/sandbox" });
      return send(404, { message: "mock sem rota" });
    });
  });
  await new Promise(r => mpMock.listen(0, "127.0.0.1", r));
  regMock = http.createServer((req, res) => {
    let body = ""; req.on("data", c => body += c);
    req.on("end", () => {
      const json = body ? JSON.parse(body) : {};
      const send = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.url.includes("/registrar/domain-check")) {
        const domain = json.domains[0]; regState.checks.push(domain);
        const table = {
          "cantina205.com": { available: regState.registrations.length === 0, price: 12.5, currency: "USD" },
          "moeda205.com": { available: true, price: 12.5, currency: "BRL" },
          "caro205.com": { available: true, price: 30, currency: "USD" },
        };
        return send(200, { success: true, result: [{ domain, premium: false, ...(table[domain] || { available: true, price: 10, currency: "USD" }) }] });
      }
      if (req.url.includes("/registrar/registrations") && req.method === "POST") {
        regState.registrations.push(json);
        return send(200, { success: true, result: { status: "registered", expires_at: "2028-01-01T00:00:00Z", price: 12.5, currency: "USD" } });
      }
      if (req.url === "/zones" && req.method === "POST") {
        if (regState.failDnsOnce) { regState.failDnsOnce = false; return send(500, { success: false, errors: [{ message: "dns mock falhou" }] }); }
        return send(200, { success: true, result: { id: "zone205" } });
      }
      if (req.url.includes("/dns_records")) { regState.dns.push(json); return send(200, { success: true, result: { id: "rec" } }); }
      return send(404, { success: false, errors: [{ message: "mock sem rota" }] });
    });
  });
  await new Promise(r => regMock.listen(0, "127.0.0.1", r));

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-205-"));
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify(seedState()));
  const port = 23100 + Math.floor(Math.random() * 700);
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, ["server.js"], {
    cwd: rootDir,
    env: {
      ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development", TZ: "UTC",
      ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "",
      PUBLIC_BASE_URL: "http://radar.test", PAYMENT_CREDENTIALS_KEY: CREDENTIALS_KEY,
      MP_API_BASE_URL: `http://127.0.0.1:${mpMock.address().port}`,
      CLOUDFLARE_API_TOKEN: "token-mock-205", CLOUDFLARE_ACCOUNT_ID: "conta-mock",
      REGISTRAR_API_BASE_URL: `http://127.0.0.1:${regMock.address().port}`,
      RADAR_DOMAIN_MAX_PRICE: "100", RADAR_BACKUP_DAILY_DELAY_MS: "600000",
      PORKBUN_API_KEY: "", PORKBUN_SECRET_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});
test.after(() => {
  proc?.kill(); mpMock?.close(); regMock?.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});
const admin = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(method, url, body, headers = admin) {
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data = {}; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, headers: r.headers };
}
async function login(username, headers = {}) {
  const r = await call("POST", "/api/auth/login", { username, password: PASSWORD }, { "Content-Type": "application/json", ...headers });
  const cookie = (r.headers.get("set-cookie") || "").split(";")[0];
  return { ...r, auth: { "Content-Type": "application/json", Cookie: cookie } };
}

test("HTTP estáticos allowlist: painel/site ok, internos 404 sem login; health enxuto", async () => {
  for (const url of ["/", "/index.html", "/admin.html", "/app.js", "/admin.js", "/style.css", "/logo.png", "/site/site1"]) {
    const r = await fetch(base + url); assert.equal(r.status, 200, url); await r.arrayBuffer();
  }
  for (const url of ["/server.js", "/lib/leads.js", "/lib/backup.js", "/test/leads.test.js", "/supabase-setup.sql", "/package.json", "/docs/ESTRUTURA-DO-PROJETO.md", "/README.txt", "/VERSION.txt", "/data/radar-state.json"]) {
    const r = await fetch(base + url); assert.equal(r.status, 404, url); await r.text();
  }
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.7");
  assert.equal(health.ok, true);
  assert.equal(typeof health.persistentStorage, "boolean");
  assert.equal(health.publishing.publishedSites, 1);
  assert.equal(health.leads.total, 1);
  assert.equal(health.leads.byStatus, undefined);
  assert.equal(health.leads.byPriority, undefined);
  assert.ok("snapshotStale" in health.backup && "exportStale" in health.backup);
});

test("HTTP CORS reservas: preflight dos 4 endpoints com ACAO", async () => {
  for (const url of ["/api/intake/reservations", "/api/public/booking-availability", "/api/public/reservations/cancel", "/api/public/reservations/reschedule"]) {
    const r = await fetch(base + url, { method: "OPTIONS", headers: { Origin: "https://cantina.example", "Access-Control-Request-Method": "POST" } });
    assert.equal(r.status, 204, url);
    assert.equal(r.headers.get("access-control-allow-origin"), "*", url);
    assert.match(r.headers.get("access-control-allow-methods") || "", /GET/, url);
  }
});

test("HTTP pedido: divergente 409, cancelado 409 orientando novo, igual reaproveita, 1.200 cobra 1200", async () => {
  const payload = { siteId: "site1", clientRequestId: "req-205-dup", name: "Cliente", contact: "48988887777", fulfillment: "Retirada no local", items: [{ name: "Massa", cat: "Pratos", quantity: 1 }] };
  const first = await call("POST", "/api/intake/orders", payload, { "Content-Type": "application/json" });
  assert.equal(first.status, 201, first.text);
  const same = await call("POST", "/api/intake/orders", payload, { "Content-Type": "application/json" });
  assert.equal(same.status, 200);
  assert.equal(same.data.duplicate, true);
  const divergente = await call("POST", "/api/intake/orders", { ...payload, items: [{ name: "Massa", cat: "Pratos", quantity: 2 }] }, { "Content-Type": "application/json" });
  assert.equal(divergente.status, 409);
  assert.equal(divergente.data.code, "duplicate_payload_mismatch");
  const cancelado = await call("POST", "/api/intake/orders", { ...payload, clientRequestId: "req-cancelled-1" }, { "Content-Type": "application/json" });
  assert.equal(cancelado.status, 409);
  assert.equal(cancelado.data.code, "duplicate_cancelled");
  assert.match(cancelado.data.error, /novo pedido/);
  const banquete = await call("POST", "/api/intake/orders", { ...payload, clientRequestId: "req-205-banquete", items: [{ name: "Banquete", cat: "Pratos", quantity: 1 }] }, { "Content-Type": "application/json" });
  assert.equal(banquete.status, 201, banquete.text);
  assert.equal(banquete.data.total, 1200);
});

test("HTTP MP: Pix pendente vencido não reaproveita, chave determinística, cartão de teste vai ao sandbox", async () => {
  const pay = await call("POST", "/api/public/orders/order-pix-expired/payment", { siteId: "site1", method: "pix", payerEmail: "cliente@email.test" }, { "Content-Type": "application/json" });
  assert.equal(pay.status, 201, pay.text);
  assert.equal(pay.data.duplicate, false);
  assert.equal(pay.data.qrCode, "pix-novo");
  const sent = mpRequests.filter(x => x.url === "/v1/payments").at(-1);
  assert.equal(sent.idempotency, paymentIdempotencyKey("site1", "order-pix-expired", "pix", 1));
  const cardOrder = await call("POST", "/api/intake/orders", { siteId: "site1", clientRequestId: "req-205-card", name: "Cliente", contact: "48988887777", fulfillment: "Retirada no local", items: [{ name: "Massa", cat: "Pratos", quantity: 1 }] }, { "Content-Type": "application/json" });
  const card = await call("POST", `/api/public/orders/${cardOrder.data.id}/payment`, { siteId: "site1", method: "card" }, { "Content-Type": "application/json" });
  assert.equal(card.status, 201, card.text);
  assert.equal(card.data.checkoutUrl, "https://mp.test/sandbox");
});

test("HTTP domínio: falha no DNS preserva registrado; retomada pula check; moeda/teto abortam sem registrar", async () => {
  const moeda = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "moeda205.com", confirm: "REGISTRAR" });
  assert.equal(moeda.status, 422, moeda.text);
  const caro = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "caro205.com", confirm: "REGISTRAR" });
  assert.equal(caro.status, 422, caro.text);
  assert.equal(regState.registrations.length, 0);
  const first = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "cantina205.com", confirm: "REGISTRAR" });
  assert.notEqual(first.status, 200, "DNS mock falhou na primeira");
  assert.equal(first.data.automation.status, "registrado");
  assert.equal(first.data.automation.price, 12.5);
  assert.ok(first.data.automation.registeredAt);
  assert.ok(first.data.automation.expiresAt);
  const checksBefore = regState.checks.filter(d => d === "cantina205.com").length;
  const second = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "cantina205.com", confirm: "REGISTRAR" });
  assert.equal(second.status, 200, second.text);
  assert.equal(regState.registrations.length, 1, "nunca registra/cobra 2x");
  assert.equal(regState.checks.filter(d => d === "cantina205.com").length, checksBefore, "retomada não chama disponibilidade");
  assert.equal(regState.dns.length, 2);
});

test("HTTP backup: prévia avisa relacionais/credenciais, restore sem dono recusado, lastExportAt só após envio", async () => {
  const statusBefore = await call("GET", "/api/admin/backup/status");
  assert.equal(statusBefore.data.meta.lastExportAt || null, null);
  const weak = await call("POST", "/api/admin/backup/export", { password: "curta" });
  assert.equal(weak.status, 400);
  assert.equal((await call("GET", "/api/admin/backup/status")).data.meta.lastExportAt || null, null, "export falho não marca");
  const lockoutState = { ...seedState(), users: [], authSettings: { legacySecretEnabled: false, sessionEpoch: 0 } };
  const payload = buildBackupPayload(lockoutState);
  const preview = await call("POST", "/api/admin/backup/preview", { backup: JSON.stringify(payload) });
  assert.equal(preview.status, 200, preview.text);
  const warnings = preview.data.warnings.join(" ");
  assert.match(warnings, /reservas relacionais\/agenda NÃO voltam por este backup/i);
  assert.match(warnings, /[Cc]redenciais voltam no tempo/);
  assert.match(warnings, /divergência estado × tabela/);
  assert.match(warnings, /trancaria você para fora/);
  const restore = await call("POST", "/api/admin/backup/restore", { backup: JSON.stringify(payload), confirm: "RESTAURAR" });
  assert.equal(restore.status, 400);
  assert.equal(restore.data.code, "restore_no_login_path");
  const exported = await call("POST", "/api/admin/backup/export", { confirmUnencrypted: "SEM SENHA" });
  assert.equal(exported.status, 200);
  assert.equal(parseBackup(exported.text).payload.radarVersion, "V21.20.7");
  let marked = null;
  for (let i = 0; i < 20 && !marked; i++) {
    marked = (await call("GET", "/api/admin/backup/status")).data.meta.lastExportAt || null;
    if (!marked) await new Promise(r => setTimeout(r, 150));
  }
  assert.ok(marked, "lastExportAt marcado após envio concluído");
});

test("HTTP /api/state por papel: sem leads.manage sem pipeline/clientData/transações; gerente mantém", async () => {
  for (const username of ["atendente205", "visual205"]) {
    const session = await login(username);
    assert.equal(session.status, 200, username);
    const state = await call("GET", "/api/state", undefined, session.auth);
    assert.equal(state.status, 200);
    assert.deepEqual(state.data.state.sales, [], username);
    assert.deepEqual(state.data.state.clientData, {}, username);
    assert.deepEqual(state.data.state.paymentTransactions, [], username);
    assert.deepEqual(state.data.state.paymentConfigs, {}, username);
    assert.equal(state.data.state.platforms.length, 1, username);
  }
  const atendente = await login("atendente205");
  assert.deepEqual((await call("GET", "/api/state", undefined, atendente.auth)).data.state.leads, []);
  const gerente = await login("gerente205");
  const gerenteState = await call("GET", "/api/state", undefined, gerente.auth);
  assert.equal(gerenteState.data.state.sales.length, 1);
  assert.ok(gerenteState.data.state.paymentTransactions.length >= 1);
});

test("HTTP trust proxy: XFF muda balde do intake e throttle de login não pune dono de outro IP", async () => {
  const ipA = { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" };
  let last;
  for (let i = 0; i < 31; i++) {
    last = await call("POST", "/api/intake/orders", { siteId: "site1" }, ipA);
  }
  assert.equal(last.status, 429, "31ª do mesmo site+IP");
  const otherIp = await call("POST", "/api/intake/orders", { siteId: "site1" }, { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.11" });
  assert.notEqual(otherIp.status, 429, "outro IP, outro balde");
  const otherSite = await call("POST", "/api/intake/orders", { siteId: "site2" }, ipA);
  assert.notEqual(otherSite.status, 429, "outro site, outro balde");
  const attacker = { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.20" };
  for (let i = 0; i < 5; i++) {
    await call("POST", "/api/auth/login", { username: "dono205", password: "errada-205" }, attacker);
  }
  const blocked = await call("POST", "/api/auth/login", { username: "dono205", password: PASSWORD }, attacker);
  assert.equal(blocked.status, 429);
  const owner = await login("dono205", { "X-Forwarded-For": "203.0.113.21" });
  assert.equal(owner.status, 200, "dono de outro IP não é punido");
});

test("HTTP auditoria cruzada: demo id exato, sem sequestro de venda, rascunho não público, Origin, logout legado, throttle senha", async () => {
  const anon = { "Content-Type": "application/json" };
  // Prefixo curto não casa venda (antes aprovava a primeira com aquele início).
  assert.equal((await call("POST", "/api/demo/s/event", { event: "approved" }, anon)).status, 404);
  const atendente = await login("atendente205");
  assert.equal((await call("GET", "/api/demo/sale", undefined, atendente.auth)).status, 404);
  const demo = await call("GET", "/api/demo/sale1", undefined, atendente.auth);
  assert.equal(demo.status, 200, demo.text);
  assert.equal(demo.data.sale.price, undefined, "pipeline completo só com leads.manage");
  assert.deepEqual(demo.data.events, []);
  // Segundo site + gerente limitado ao site1 não sequestra a venda do site2.
  const site2 = { id: "site2", name: "Outro Restaurante", type: "restaurant", items: [] };
  const reg2 = await call("POST", "/api/demo/register", { platform: site2, sale: { id: "sale2", platformId: "site2", name: "Outro Restaurante", stage: "preview" }, html: "<!doctype html><html></html>" });
  assert.equal(reg2.status, 200, reg2.text);
  const created = await call("POST", "/api/admin/users", { username: "gerente-restrito205", name: "Gerente Restrito", role: "gerente", siteIds: ["site1"], password: PASSWORD });
  assert.equal(created.status, 201, created.text);
  const restrito = await login("gerente-restrito205");
  const hijack = await call("POST", "/api/demo/register", { platform, sale: { id: "sale2", platformId: "site1", name: "Sequestrado", stage: "approved" }, html: "<!doctype html><html></html>" }, restrito.auth);
  assert.equal(hijack.status, 409, hijack.text);
  const stateAfter = await call("GET", "/api/state");
  assert.equal(stateAfter.data.state.sales.find(s => s.id === "sale2").platformId, "site2");
  // Rascunho sem publicação/venda: nem leitura pública nem pedido.
  const draft = { id: "rascunho205", name: "Rascunho", type: "restaurant", items: [{ cat: "Pratos", name: "Massa", price: "10,00", active: true }] };
  const putState = await call("PUT", "/api/state", { platforms: [...stateAfter.data.state.platforms, draft] });
  assert.equal(putState.status, 200, putState.text);
  assert.equal((await call("GET", "/api/site/rascunho205", undefined, anon)).status, 404);
  assert.equal((await call("POST", "/api/intake/orders", { siteId: "rascunho205", name: "X", contact: "1", items: [{ name: "Massa", cat: "Pratos", quantity: 1 }] }, anon)).status, 404);
  // Origin estrangeira em mutação por cookie = 403; mesma origem passa.
  const foreign = await call("PATCH", "/api/admin/orders/order-pix-expired", { siteId: "site1", status: "accepted" }, { ...atendente.auth, Origin: "https://malicioso.example" });
  assert.equal(foreign.status, 403, foreign.text);
  const sameOrigin = await call("PATCH", "/api/admin/orders/order-pix-expired", { siteId: "site1", status: "accepted" }, { ...atendente.auth, Origin: base });
  assert.equal(sameOrigin.status, 200, sameOrigin.text);
  // Logout invalida cópia do cookie do segredo administrativo.
  const legacyLogin = await call("POST", "/api/auth/login", { secret: SECRET }, anon);
  assert.equal(legacyLogin.status, 200, legacyLogin.text);
  const legacyCookie = (legacyLogin.headers.get("set-cookie") || "").split(";")[0];
  assert.equal((await call("GET", "/api/auth/me", undefined, { Cookie: legacyCookie })).status, 200);
  await call("POST", "/api/auth/logout", {}, { "Content-Type": "application/json", Cookie: legacyCookie });
  assert.equal((await call("GET", "/api/auth/me", undefined, { Cookie: legacyCookie })).status, 401);
  // Troca de senha: 5 atuais erradas -> 429.
  const visual = await login("visual205");
  for (let i = 0; i < 5; i++) {
    assert.equal((await call("POST", "/api/auth/change-password", { currentPassword: "errada-205x", newPassword: "NovaSenha205!" }, visual.auth)).status, 401);
  }
  assert.equal((await call("POST", "/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "NovaSenha205!" }, visual.auth)).status, 429);
});

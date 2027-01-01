import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  hashPassword, verifyPassword, passwordPolicyError, normalizeUsername,
  can, createLoginThrottle, sessionIsValid, publicUser, PERMISSIONS,
} from "../lib/auth.js";
import {
  localDay, localHour, parsePeriod, buildCentral, buildSalesReport,
  salesReportCsv, sitesReportCsv, csvCell,
} from "../lib/reports.js";

// V21.20.1 — Central de gerenciamento (Fase 7). Sem rede externa: HTTP local,
// sem Supabase/Cloudflare/IA. Dados conhecidos para conferir totais à mão.
const SECRET = "segredo-teste-200";
const PASSWORD = "SenhaForte123";

// --- Unidade: senha, permissão, força bruta, sessão -------------------------
test("senha: hash scrypt com salt, verifica, não reversível e política mínima", () => {
  const hash = hashPassword(PASSWORD);
  assert.match(hash, /^scrypt\$16384\$8\$1\$/);
  assert.equal(hash.includes(PASSWORD), false);
  assert.equal(verifyPassword(PASSWORD, hash), true);
  assert.equal(verifyPassword("SenhaErrada123", hash), false);
  assert.notEqual(hashPassword(PASSWORD), hash, "salt diferente a cada hash");
  assert.equal(verifyPassword(PASSWORD, "texto-puro"), false);
  assert.ok(passwordPolicyError("curta1", "maria"));
  assert.ok(passwordPolicyError("somentesemnumero", "maria"));
  assert.ok(passwordPolicyError("12345678901", "maria"));
  assert.equal(passwordPolicyError(PASSWORD, "maria"), null);
  assert.equal(normalizeUsername(" Maria@Loja.com.br "), "maria@loja.com.br");
  assert.equal(normalizeUsername("maria silva"), null);
  const pub = publicUser({ id: "1", username: "maria", role: "gerente", siteIds: ["site1"], passwordHash: hash });
  assert.equal(pub.passwordHash, undefined);
});

test("matriz de permissões: papéis, escopo por site e ação global", () => {
  assert.ok(PERMISSIONS.dono.includes("users.manage"));
  assert.equal(can({ role: "gerente", siteIds: null }, "users.manage"), false);
  assert.equal(can({ role: "gerente", siteIds: null }, "payments.manage"), false, "credencial MP é só do dono");
  assert.equal(can({ role: "gerente", siteIds: ["site1"] }, "sites.publish", "site1"), true);
  assert.equal(can({ role: "gerente", siteIds: ["site1"] }, "sites.publish", "site2"), false);
  assert.equal(can({ role: "gerente", siteIds: ["site1"] }, "leads.view"), false, "lead não tem recorte por site");
  assert.equal(can({ role: "atendente", siteIds: ["site1"] }, "orders.manage", "site1"), true);
  assert.equal(can({ role: "atendente", siteIds: null }, "reports.export"), false);
  assert.equal(can({ role: "visualizador", siteIds: null }, "orders.view"), false, "V21.20.7: sem associação explícita, nenhum site");
  assert.equal(can({ role: "visualizador", siteAccess: "all" }, "orders.view"), true);
  assert.equal(can({ role: "visualizador", siteIds: null }, "orders.manage"), false);
  assert.equal(can({ role: "dono", siteIds: null }, "users.manage"), true);
  assert.equal(can(null, "central.view"), false);
});

test("força bruta limitada e sessão expirada/revogada não vale", () => {
  const throttle = createLoginThrottle({ maxAttempts: 5, lockMs: 60000 });
  const now = Date.now();
  for (let i = 0; i < 5; i++) throttle.recordFailure("maria|ip", now + i);
  assert.ok(throttle.retryAfterMs("maria|ip", now + 10) > 0);
  throttle.recordSuccess("maria|ip");
  assert.equal(throttle.retryAfterMs("maria|ip", now + 10), 0);
  assert.equal(sessionIsValid({ expiresAt: now + 1000 }, now), true);
  assert.equal(sessionIsValid({ expiresAt: now - 1 }, now), false);
  assert.equal(sessionIsValid({ expiresAt: now + 1000, revokedAt: "x" }, now), false);
});

// --- Unidade: período/fuso, central, relatório e CSV ------------------------
const seedState = () => {
  const platform1 = { id: "site1", name: "Cantina Teste", type: "restaurant", items: [
    { cat: "Pratos", name: "Massa", price: "49,90", active: true, trackStock: true, stock: 3 },
    { cat: "Bebidas", name: "Suco", price: "10,00", active: true, trackStock: true, stock: 20 },
  ] };
  const platform2 = { id: "site2", name: "Pizzaria Dois", type: "pizza", items: [
    { cat: "Pizzas", name: "Pizza", price: "80,00", active: true, trackStock: true, stock: 0 },
  ] };
  return {
    platforms: [platform1, platform2],
    publishedSites: [
      { id: "site1", platform: platform1, html: "<!doctype html><html></html>", lastPublishedAt: "2026-12-09T15:00:00.000Z", publishCount: 2 },
      { id: "site2", platform: platform2, html: "<!doctype html><html></html>", lastPublishedAt: "2026-12-08T15:00:00.000Z", publishCount: 1 },
    ],
    orders: [
      { id: "o1", siteId: "site1", name: '=Formula; "x"', status: "completed", paymentStatus: "approved", paymentMethod: "pix", fulfillment: "Entrega", total: 99.80, createdAt: "2026-12-10T15:00:00.000Z", items: [{ name: "Massa", quantity: 2, unitPrice: 49.90 }] },
      { id: "o2", siteId: "site1", name: "Ana", status: "received", paymentStatus: "unpaid", fulfillment: "Retirada no local", total: 49.90, createdAt: "2026-12-10T23:30:00.000Z", items: [{ name: "Massa", quantity: 1, unitPrice: 49.90 }] },
      { id: "o3", siteId: "site1", name: "Beto", status: "cancelled", paymentStatus: "unpaid", total: 49.90, createdAt: "2026-12-11T02:00:00.000Z", items: [{ name: "Massa", quantity: 1, unitPrice: 49.90 }] },
      { id: "o4", siteId: "site2", name: "Caio", status: "completed", paymentStatus: "approved", total: 80, createdAt: "2026-12-12T15:00:00.000Z", items: [{ name: "Pizza", quantity: 1, unitPrice: 80 }] },
      { id: "o5", siteId: "site1", name: "Fora", status: "completed", total: 1000, createdAt: "2026-11-01T15:00:00.000Z", items: [] },
    ],
    paymentTransactions: [
      { id: "t1", siteId: "site1", orderId: "o1", status: "approved", amount: 99.80, createdAt: "2026-12-10T15:05:00.000Z", updatedAt: "2026-12-10T16:00:00.000Z" },
      { id: "t2", siteId: "site1", orderId: "o2", status: "pending", amount: 49.90, createdAt: "2026-12-10T23:35:00.000Z", updatedAt: "2026-12-10T23:35:00.000Z" },
      { id: "t3", siteId: "site2", orderId: "o4", status: "approved", amount: 80, createdAt: "2026-12-12T15:05:00.000Z", updatedAt: "2026-12-12T15:10:00.000Z" },
    ],
    reservations: [
      { id: "r1", siteId: "site1", date: "2026-12-20", time: "19:00", people: 4, status: "confirmed" },
      { id: "r2", siteId: "site1", date: "2026-12-20", time: "20:00", people: 2, status: "cancelled" },
      { id: "r3", siteId: "site2", date: "2026-12-21", time: "19:00", people: 2, status: "confirmed" },
    ],
    paymentConfigs: { site1: { accessTokenEnc: "x" } },
    publishing: {},
    siteVisits: { site1: { "2026-12-10": 5, "2026-11-01": 100 }, site2: { "2026-12-12": 3 } },
  };
};
const PERIOD = { from: "2026-12-01", to: "2026-12-31", timezone: "America/Sao_Paulo" };

test("fuso America/Sao_Paulo: dia e hora locais do pedido", () => {
  assert.equal(localDay("2026-12-11T02:00:00.000Z"), "2026-12-10");
  assert.equal(localHour("2026-12-11T02:00:00.000Z"), 23);
  assert.equal(localDay("2026-12-20"), "2026-12-20");
  const period = parsePeriod({ from: "2026-12-31", to: "2026-12-01" });
  assert.deepEqual([period.from, period.to], ["2026-12-01", "2026-12-31"]);
});

test("central agrega vários sites com totais conferindo à mão", () => {
  const central = buildCentral(seedState(), { period: PERIOD });
  const site1 = central.sites.find(s => s.id === "site1");
  assert.equal(site1.orders.orders, 3);
  assert.equal(site1.orders.cancelledOrders, 1);
  assert.equal(site1.orders.cancellationRate, 33.3);
  assert.equal(site1.orders.revenue, 149.70);
  assert.equal(site1.orders.averageTicket, 74.85);
  assert.deepEqual(site1.orders.peakHours.map(h => h.hour).sort((a, b) => a - b), [12, 20, 23]);
  assert.equal(site1.payments.approvedAmount, 99.80);
  assert.equal(site1.payments.pending, 1);
  assert.equal(site1.reservations.reservations, 2);
  assert.equal(site1.reservations.people, 4);
  assert.equal(site1.visits, 5);
  assert.deepEqual(site1.criticalStock.map(i => i.name), ["Massa"]);
  assert.equal(central.totals.revenue, 229.70);
  assert.equal(central.totals.orders, 4);
  assert.equal(central.totals.visits, 8);
  assert.equal(central.totals.criticalStockItems, 2);
  const onlySite1 = buildCentral(seedState(), { period: PERIOD, siteIds: ["site1"] });
  assert.deepEqual(onlySite1.sites.map(s => s.id), ["site1"]);
  assert.equal(onlySite1.totals.revenue, 149.70);
});

test("relatório de vendas e CSV: escape, fórmula neutralizada e total", () => {
  const report = buildSalesReport(seedState(), { period: PERIOD });
  assert.equal(report.rows.length, 4);
  assert.equal(report.totals.revenue, 229.70);
  assert.equal(report.bySite.find(s => s.siteId === "site1").revenue, 149.70);
  const csv = salesReportCsv(report);
  assert.ok(csv.includes("99,80"));
  assert.ok(csv.includes("'=Formula"), "célula de fórmula neutralizada");
  assert.ok(csv.includes('""x""'), "aspas escapadas");
  assert.match(csv, /TOTAL;.*229,70/);
  assert.equal(csvCell('a;b"c'), '"a;b""c"');
  const sitesCsv = sitesReportCsv(buildCentral(seedState(), { period: PERIOD }));
  assert.match(sitesCsv, /Cantina Teste;sim;2026-12-09;5;3;1;33,3;149,70;74,85/);
  assert.match(sitesCsv, /TOTAL;2\/2/);
});

// --- HTTP local --------------------------------------------------------------
let server, base, dataDir;
async function startServer(extraEnv = {}, seed = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-200-"));
  if (seed) fs.writeFileSync(path.join(dir, "radar-state.json"), JSON.stringify(seed));
  const port = 19800 + Math.floor(Math.random() * 90);
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", OPENROUTER_API_KEY: "", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "", ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${url}/api/health`); if (r.ok) return { proc, url, dir }; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error("servidor de teste não subiu");
}
test.before(async () => {
  const seed = { sales: [{ id: "sale1", platformId: "site1", businessId: "site1", name: "Cantina Teste" }], events: [], clientData: {}, leads: [], ...seedState() };
  ({ proc: server, url: base, dir: dataDir } = await startServer({}, seed));
});
test.after(() => { server?.kill(); if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); });

const legacy = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(method, url, body, headers = legacy, baseUrl = base) {
  const r = await fetch(baseUrl + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data = {};
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, headers: r.headers };
}
async function login(username, password = PASSWORD, baseUrl = base) {
  const r = await call("POST", "/api/auth/login", { username, password }, { "Content-Type": "application/json" }, baseUrl);
  const cookie = (r.headers.get("set-cookie") || "").split(";")[0];
  return { ...r, cookie, auth: { "Content-Type": "application/json", Cookie: cookie } };
}
const users = {};
async function createUser(username, role, siteIds = null) {
  const r = await call("POST", "/api/admin/users", { username, name: username, role, siteAccess: siteIds === null ? "all" : "selected", siteIds, password: PASSWORD });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.user.passwordHash, undefined);
  users[username] = r.data.user;
  return r.data.user;
}

test("HTTP: health V21.20.7, central exige login e segredo atual vale como dono", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.7");
  const denied = await call("GET", "/api/admin/central", undefined, { "Content-Type": "application/json" });
  assert.equal(denied.status, 401);
  const central = await call("GET", "/api/admin/central?from=2026-12-01&to=2026-12-31");
  assert.equal(central.status, 200, JSON.stringify(central.data));
  assert.equal(central.data.totals.revenue, 229.70);
  assert.equal(central.data.sites.length, 2);
  assert.equal(central.data.auth.role, "dono");
  const me = await call("GET", "/api/auth/me");
  assert.equal(me.data.auth.kind, "legacy");
  assert.equal(me.data.legacySecretEnabled, true);
});

test("HTTP: criar usuários por papel/escopo, senha fraca e duplicado recusados", async () => {
  const weak = await call("POST", "/api/admin/users", { username: "fraco", role: "gerente", password: "abc123" });
  assert.equal(weak.status, 400);
  await createUser("dono2", "dono");
  await createUser("gerente", "gerente");
  await createUser("gerente1", "gerente", ["site1"]);
  await createUser("atendente1", "atendente", ["site1"]);
  await createUser("visualizador", "visualizador");
  const duplicate = await call("POST", "/api/admin/users", { username: "gerente", role: "gerente", password: PASSWORD });
  assert.equal(duplicate.status, 409);
  const list = await call("GET", "/api/admin/users");
  assert.equal(list.data.users.length, 5);
  assert.ok(!JSON.stringify(list.data).includes("scrypt$"), "hash nunca vai para o frontend");
  const state = await call("GET", "/api/state");
  assert.equal(state.data.state.users, undefined);
  assert.ok(!JSON.stringify(state.data).includes("passwordHash"));
  const file = fs.readFileSync(path.join(dataDir, "radar-state.json"), "utf8");
  assert.ok(file.includes("scrypt$16384$8$1$"), "senha guardada só como hash");
  assert.equal(file.includes(PASSWORD), false, "senha em texto nunca é gravada");
});

test("HTTP: login certo/errado, cookie HttpOnly e logout encerra a sessão", async () => {
  const wrong = await login("gerente", "SenhaErrada123");
  assert.equal(wrong.status, 401);
  assert.match(wrong.data.error, /incorretos/);
  const unknown = await login("ninguem", PASSWORD);
  assert.equal(unknown.status, 401);
  assert.equal(unknown.data.error, wrong.data.error, "não vaza se o usuário existe");
  const ok = await login("gerente");
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.match(ok.headers.get("set-cookie") || "", /HttpOnly/);
  assert.match(ok.headers.get("set-cookie") || "", /SameSite=Lax/);
  const token = ok.cookie.split("=")[1];
  const file = fs.readFileSync(path.join(dataDir, "radar-state.json"), "utf8");
  assert.equal(file.includes(decodeURIComponent(token)), false, "token da sessão só como hash no servidor");
  const me = await call("GET", "/api/auth/me", undefined, ok.auth);
  assert.equal(me.data.auth.role, "gerente");
  const out = await call("POST", "/api/auth/logout", {}, ok.auth);
  assert.equal(out.status, 200);
  const after = await call("GET", "/api/auth/me", undefined, ok.auth);
  assert.equal(after.status, 401);
});

test("HTTP: cada papel faz o permitido e recebe 403 no negado", async () => {
  const gerente = await login("gerente");
  assert.equal((await call("GET", "/api/admin/leads", undefined, gerente.auth)).status, 200);
  assert.equal((await call("GET", "/api/admin/users", undefined, gerente.auth)).status, 403);
  assert.equal((await call("PUT", "/api/admin/payment-config", { siteId: "site1", accessToken: "x".repeat(30), webhookSecret: "segredo123" }, gerente.auth)).status, 403);
  assert.equal((await call("POST", "/api/integrations/test", { providers: ["supabase"] }, gerente.auth)).status, 403);
  assert.equal((await call("GET", "/api/admin/reports/sales.csv?from=2026-12-01&to=2026-12-31", undefined, gerente.auth)).status, 200);
  assert.equal((await call("GET", "/api/admin/audit", undefined, gerente.auth)).status, 200);

  const atendente = await login("atendente1");
  const central = await call("GET", "/api/admin/central?from=2026-12-01&to=2026-12-31", undefined, atendente.auth);
  assert.deepEqual(central.data.sites.map(s => s.id), ["site1"], "atendente limitado só vê o site dele");
  assert.equal((await call("PATCH", "/api/admin/orders/o2", { siteId: "site1", status: "accepted" }, atendente.auth)).status, 200);
  assert.equal((await call("PATCH", "/api/admin/orders/o4", { siteId: "site2", status: "accepted" }, atendente.auth)).status, 403, "negado em outro site");
  assert.equal((await call("GET", "/api/admin/inbox?siteId=site2", undefined, atendente.auth)).status, 403);
  assert.equal((await call("GET", "/api/admin/leads", undefined, atendente.auth)).status, 403);
  assert.equal((await call("GET", "/api/admin/reports/sales?from=2026-12-01&to=2026-12-31", undefined, atendente.auth)).status, 200);
  assert.equal((await call("GET", "/api/admin/reports/sales.csv", undefined, atendente.auth)).status, 403, "sem exportação");
  assert.equal((await call("GET", "/api/admin/reports/sales?siteId=site2", undefined, atendente.auth)).status, 403);
  assert.equal((await call("POST", "/api/admin/central/batch", { action: "republish", ids: ["site1"], confirm: true }, atendente.auth)).status, 403);
  assert.equal((await call("PUT", "/api/state", { platforms: [] }, atendente.auth)).status, 403);
  const state = await call("GET", "/api/state", undefined, atendente.auth);
  assert.deepEqual(state.data.state.platforms.map(p => p.id), ["site1"]);
  assert.deepEqual(state.data.state.leads, []);
  assert.ok(state.data.state.orders.every(o => o.siteId === "site1"));

  const visualizador = await login("visualizador");
  assert.equal((await call("GET", "/api/admin/central?from=2026-12-01&to=2026-12-31", undefined, visualizador.auth)).data.sites.length, 2);
  assert.equal((await call("GET", "/api/admin/leads", undefined, visualizador.auth)).status, 200);
  assert.equal((await call("PATCH", "/api/admin/orders/o2", { siteId: "site1", status: "preparing" }, visualizador.auth)).status, 403);
  assert.equal((await call("POST", "/api/admin/leads", { name: "Empresa X" }, visualizador.auth)).status, 403);

  const gerente1 = await login("gerente1");
  assert.equal((await call("PUT", "/api/admin/sites/site1/publish-settings", { autoRepublish: true }, gerente1.auth)).status, 200);
  assert.equal((await call("PUT", "/api/admin/sites/site2/domain", { domain: "exemplo.com.br" }, gerente1.auth)).status, 403);
  assert.equal((await call("GET", "/api/admin/leads", undefined, gerente1.auth)).status, 403, "gerente limitado não vê leads globais");
  assert.equal((await call("GET", "/api/admin/sites", undefined, gerente1.auth)).data.sites.length, 1);
});

test("HTTP: relatórios/CSV conferem com os pedidos e preço 49,90 sem NaN", async () => {
  const report = await call("GET", "/api/admin/reports/sales?from=2026-12-01&to=2026-12-31");
  assert.equal(report.data.totals.revenue, 229.70);
  assert.equal(report.data.rows.find(r => r.orderId === "o1").items[0].unitPrice, 49.90);
  const csv = await call("GET", "/api/admin/reports/sales.csv?from=2026-12-01&to=2026-12-31");
  assert.match(csv.headers.get("content-type") || "", /text\/csv/);
  assert.ok(csv.text.includes("49,90"));
  assert.equal(csv.text.includes("NaN"), false);
  assert.match(csv.text, /TOTAL;.*229,70/);
  const sitesCsv = await call("GET", "/api/admin/reports/sites.csv?from=2026-12-01&to=2026-12-31");
  assert.match(sitesCsv.text, /TOTAL;2\/2/);
  const site = await call("GET", "/api/site/site1", undefined, { "Content-Type": "application/json" });
  assert.equal(site.data.platform.items[0].price, "49,90");
});

test("HTTP: lote exige confirmação, resultado por item e escopo respeitado", async () => {
  const gerente = await login("gerente");
  const noConfirm = await call("POST", "/api/admin/central/batch", { action: "republish", ids: ["site1"] }, gerente.auth);
  assert.equal(noConfirm.status, 400);
  const batch = await call("POST", "/api/admin/central/batch", { action: "republish", ids: ["site1", "site2", "sumido"], confirm: true }, gerente.auth);
  assert.equal(batch.status, 200, JSON.stringify(batch.data));
  assert.deepEqual(batch.data.results.map(r => r.ok), [true, true, false]);
  const gerente1 = await login("gerente1");
  const scoped = await call("POST", "/api/admin/central/batch", { action: "republish", ids: ["site1", "site2"], confirm: true }, gerente1.auth);
  assert.deepEqual(scoped.data.results.map(r => r.ok), [true, false]);
  assert.match(scoped.data.results[1].error, /permissão/);
  const verify = await call("POST", "/api/admin/central/batch", { action: "verify-domains", ids: ["site1"], confirm: true }, gerente.auth);
  assert.equal(verify.data.results[0].ok, false);
  assert.match(verify.data.results[0].error, /domínio/);
  const exported = await call("POST", "/api/admin/central/batch", { action: "export", ids: ["site1"], confirm: true, from: "2026-12-01", to: "2026-12-31" }, gerente.auth);
  assert.equal(exported.data.results[0].ok, true);
  assert.match(exported.data.csv, /Cantina Teste/);
});

test("HTTP: visita agregada conta 1x, repete não infla e não guarda dado pessoal", async () => {
  const before = await call("GET", "/api/admin/central?days=365");
  const visitsBefore = before.data.sites.find(s => s.id === "site1").visits;
  const first = await call("POST", "/api/public/site-visit", { siteId: "site1" }, { "Content-Type": "application/json" });
  assert.deepEqual([first.status, first.data.counted], [200, true]);
  assert.equal(first.headers.get("set-cookie"), null, "sem cookie de rastreamento");
  const second = await call("POST", "/api/public/site-visit", { siteId: "site1" }, { "Content-Type": "application/json" });
  assert.equal(second.data.counted, false, "repetição imediata não infla");
  assert.equal((await call("POST", "/api/public/site-visit", { siteId: "sumido" }, { "Content-Type": "application/json" })).status, 404);
  const after = await call("GET", "/api/admin/central?days=365");
  assert.equal(after.data.sites.find(s => s.id === "site1").visits, visitsBefore + 1);
  const file = fs.readFileSync(path.join(dataDir, "radar-state.json"), "utf8");
  assert.equal(file.includes("127.0.0.1"), false, "IP não é guardado");
});

test("HTTP: força bruta bloqueia, troca de senha e desativação encerram sessões", async () => {
  await createUser("alvo", "visualizador");
  for (let i = 0; i < 5; i++) assert.equal((await login("alvo", "Errada12345")).status, 401);
  const blocked = await login("alvo");
  assert.equal(blocked.status, 429, "senha certa também espera durante o bloqueio");

  const atendente = await login("atendente1");
  const changed = await call("POST", "/api/auth/change-password", { currentPassword: PASSWORD, newPassword: "NovaSenha456" }, atendente.auth);
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  assert.equal((await call("GET", "/api/auth/me", undefined, atendente.auth)).status, 401, "sessão antiga invalidada");
  assert.equal((await login("atendente1", PASSWORD)).status, 401);
  const relogin = await login("atendente1", "NovaSenha456");
  assert.equal(relogin.status, 200);

  const disabled = await call("PATCH", `/api/admin/users/${users.atendente1.id}`, { active: false });
  assert.equal(disabled.status, 200);
  assert.equal((await call("GET", "/api/auth/me", undefined, relogin.auth)).status, 401, "desativado perde a sessão");
  assert.equal((await login("atendente1", "NovaSenha456")).status, 401, "desativado não entra");
  await call("PATCH", `/api/admin/users/${users.atendente1.id}`, { active: true });
  const reset = await call("POST", `/api/admin/users/${users.atendente1.id}/reset-password`, { password: PASSWORD });
  assert.equal(reset.status, 200);
  assert.equal((await login("atendente1")).status, 200);
});

test("HTTP: auditoria registra quem fez, sem senha/token; único dono protegido", async () => {
  const audit = await call("GET", "/api/admin/audit?limit=200");
  const actions = audit.data.entries.map(e => e.action);
  for (const expected of ["users.create", "auth.login", "central.batch.republish", "reports.export", "orders.status"]) {
    assert.ok(actions.includes(expected), expected);
  }
  assert.ok(audit.data.entries.every(e => e.username && e.at));
  assert.equal(JSON.stringify(audit.data).includes(PASSWORD), false);
  assert.equal(JSON.stringify(audit.data).includes("scrypt$"), false);
  const demote = await call("PATCH", `/api/admin/users/${users.dono2.id}`, { role: "gerente" });
  assert.equal(demote.status, 409, "único dono ativo não pode ser rebaixado");
});

test("HTTP: desativar o segredo só com dono criado e confirmação; usuário dono segue entrando", async () => {
  const noConfirm = await call("POST", "/api/admin/auth-settings", { legacySecretEnabled: false });
  assert.equal(noConfirm.status, 400);
  const disabled = await call("POST", "/api/admin/auth-settings", { legacySecretEnabled: false, confirm: "DESATIVAR" });
  assert.equal(disabled.status, 200, JSON.stringify(disabled.data));
  assert.equal((await call("GET", "/api/admin/central")).status, 401, "Bearer do segredo não vale mais");
  assert.equal((await call("POST", "/api/auth/login", { secret: SECRET }, { "Content-Type": "application/json" })).status, 401);
  const dono = await login("dono2");
  assert.equal(dono.status, 200);
  assert.equal((await call("GET", "/api/admin/central", undefined, dono.auth)).status, 200);
  const enabled = await call("POST", "/api/admin/auth-settings", { legacySecretEnabled: true }, dono.auth);
  assert.equal(enabled.status, 200);
  assert.equal((await call("GET", "/api/admin/central")).status, 200, "segredo reativado volta a valer como dono");
});

test("HTTP: sessão expirada não entra (TTL curto em servidor separado)", async () => {
  const seed = {
    sales: [], events: [], clientData: {}, leads: [], platforms: [], publishedSites: [], orders: [],
    reservations: [], paymentTransactions: [], paymentConfigs: {}, publishing: {}, siteVisits: {},
    users: [{ id: "u1", username: "dono", name: "Dono", role: "dono", siteIds: null, active: true, passwordHash: hashPassword(PASSWORD), createdAt: new Date().toISOString() }],
    sessions: [], auditLog: [], authSettings: { legacySecretEnabled: true },
  };
  const extra = await startServer({ RADAR_SESSION_TTL_MS: "1000" }, seed);
  try {
    const ok = await login("dono", PASSWORD, extra.url);
    assert.equal(ok.status, 200);
    assert.equal((await call("GET", "/api/auth/me", undefined, ok.auth, extra.url)).status, 200);
    await new Promise(r => setTimeout(r, 1150));
    assert.equal((await call("GET", "/api/auth/me", undefined, ok.auth, extra.url)).status, 401);
  } finally {
    extra.proc.kill();
    fs.rmSync(extra.dir, { recursive: true, force: true });
  }
});

test("interface da central presente e site gerado conta visita sem cookie", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const admin = fs.readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  for (const marker of ["centralPanel", "Central de gerenciamento", "centralUserCreate", "centralAudit", "America/Sao_Paulo"]) {
    assert.ok(html.includes(marker), marker);
  }
  for (const marker of ["loadCentral", "/api/admin/central/batch", "/api/auth/login", "site-visit", "radarAskCredentials"]) {
    assert.ok(app.includes(marker), marker);
  }
  assert.ok(admin.includes('id="username"'), "painel do estabelecimento com login por usuário");
});

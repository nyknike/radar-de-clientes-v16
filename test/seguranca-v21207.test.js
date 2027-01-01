import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { allowedSiteIds, can, hashPassword, normalizeSiteAccess, siteAccessOf } from "../lib/auth.js";

// V21.20.7 — decisões finais de segurança: acesso por site negado por
// padrão e aprovação de demonstração com token separado de uso único.
// Só ambiente local isolado, dados descartáveis.
const SECRET = "segredo-teste-207";
const PASSWORD = "SenhaForte207!";
const rootDir = new URL("..", import.meta.url).pathname;
const sha = v => crypto.createHash("sha256").update(v).digest("hex");

test("unidade: negar por padrão — sem associação explícita nenhum papel não-dono acessa", () => {
  for (const role of ["gerente", "atendente", "visualizador"]) {
    for (const auth of [{ role }, { role, siteIds: null }, { role, siteIds: [] }, { role, siteAccess: "none", siteIds: [] }]) {
      assert.equal(siteAccessOf(auth), "none", role);
      assert.equal(can(auth, "sites.view"), false, role);
      assert.equal(can(auth, "orders.view", "site1"), false, role);
      assert.equal(can(auth, "leads.view"), false, role);
      assert.deepEqual(allowedSiteIds(auth, ["site1", "site2"]), [], role);
    }
    assert.equal(can({ role, siteAccess: "all" }, "sites.view", "site2"), true, `${role} all explícito`);
    assert.deepEqual(allowedSiteIds({ role, siteAccess: "all" }, ["site1", "site2"]), ["site1", "site2"]);
    assert.equal(can({ role, siteAccess: "selected", siteIds: ["site1"] }, "orders.view", "site1"), true);
    assert.equal(can({ role, siteAccess: "selected", siteIds: ["site1"] }, "orders.view", "site2"), false);
  }
  assert.equal(can({ role: "dono" }, "users.manage"), true, "dono não depende de lista");
  assert.deepEqual(normalizeSiteAccess("gerente", {}), { siteAccess: "none", siteIds: [] });
  assert.deepEqual(normalizeSiteAccess("gerente", { siteIds: null }), { siteAccess: "none", siteIds: [] });
  assert.deepEqual(normalizeSiteAccess("gerente", { siteAccess: "all" }), { siteAccess: "all", siteIds: null });
  assert.deepEqual(normalizeSiteAccess("gerente", { siteIds: ["site1"] }), { siteAccess: "selected", siteIds: ["site1"] });
  assert.equal(normalizeSiteAccess("gerente", { siteAccess: "tudo" }), null);
});

let base, proc, dataDir;
const platform = id => ({ id, name: `Restaurante ${id}`, type: "restaurant", level: "professional", whatsapp: "48999999999", items: [{ cat: "Pratos", name: "Massa", price: "49,90", active: true, trackStock: true, stock: 5 }] });
const user = (id, username, role, extra = {}) => ({ id, username, name: username, role, active: true, passwordHash: hashPassword(PASSWORD), ...extra });
function seedState() {
  return {
    sales: [
      { id: "sale1", name: "Cliente Um", platformId: "site1", stage: "preview" },
      { id: "sale-expirada", name: "Cliente Expirado", platformId: "site1", stage: "preview", demoApprovalTokenHash: sha("token-expirado-207"), demoApprovalExpiresAt: new Date(Date.now() - 60000).toISOString(), demoApprovalUsedAt: null },
      { id: "sale-usada", name: "Cliente Usado", platformId: "site1", stage: "preview", demoApprovalTokenHash: sha("token-usado-207"), demoApprovalExpiresAt: new Date(Date.now() + 86400000).toISOString(), demoApprovalUsedAt: new Date().toISOString() },
    ],
    platforms: [platform("site1"), platform("site2")],
    publishedSites: [{ id: "site1", platform: platform("site1"), html: "<!doctype html><html></html>" }, { id: "site2", platform: platform("site2"), html: "<!doctype html><html></html>" }],
    events: [], reservations: [], inventoryMovements: [],
    orders: [{ id: "order1", siteId: "site1", name: "Cliente", contact: "48988887777", items: [{ name: "Massa", cat: "Pratos", quantity: 1, unitPrice: 49.9 }], total: 49.9, fulfillment: "Retirada no local", status: "received", paymentStatus: "unpaid", createdAt: new Date().toISOString() }],
    paymentConfigs: {}, paymentTransactions: [{ id: "tx1", siteId: "site1", orderId: "order1", method: "pix", amount: 49.9, status: "pending", createdAt: new Date().toISOString() }],
    clientData: {}, bookingSettings: {}, publishing: {},
    leads: [{ id: "lead1", name: "Empresa Lead", status: "novo" }],
    users: [
      user("u-dono", "dono207", "dono", { siteIds: null }),
      user("u-gall", "gerenteall207", "gerente", { siteAccess: "all", siteIds: null }),
      user("u-gsel", "gerentesel207", "gerente", { siteAccess: "selected", siteIds: ["site1"] }),
      user("u-gnone", "gerentenone207", "gerente", { siteIds: null }), // legado sem associação explícita
      user("u-anone", "atendentenone207", "atendente", {}),
      user("u-vnone", "visualnone207", "visualizador", { siteIds: [] }),
      user("u-asel", "atendentesel207", "atendente", { siteAccess: "selected", siteIds: ["site1"] }),
    ],
    sessions: [], auditLog: [], siteVisits: {},
    authSettings: { legacySecretEnabled: true, sessionEpoch: 0 }, backupMeta: {},
  };
}
test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-207-"));
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify(seedState()));
  const port = 24100 + Math.floor(Math.random() * 700);
  base = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, ["server.js"], {
    cwd: rootDir,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development", ADMIN_PANEL_SECRET: SECRET, RADAR_BACKUP_DAILY_DELAY_MS: "600000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 60; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});
test.after(() => { proc?.kill(); if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); });
const admin = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(method, url, body, headers = admin) {
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data = {}; try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, headers: r.headers };
}
async function login(username) {
  const r = await call("POST", "/api/auth/login", { username, password: PASSWORD }, { "Content-Type": "application/json" });
  const cookie = (r.headers.get("set-cookie") || "").split(";")[0];
  return { ...r, auth: { "Content-Type": "application/json", Cookie: cookie } };
}

test("HTTP sem associação: nenhum dado em state/central/leads/pedidos/transações/sites/demo", async () => {
  for (const username of ["gerentenone207", "atendentenone207", "visualnone207"]) {
    const session = await login(username);
    assert.equal(session.status, 200, username);
    assert.equal(session.data.auth.siteAccess, "none", username);
    for (const url of ["/api/state", "/api/admin/central", "/api/admin/leads", "/api/admin/inbox?siteId=site1", "/api/admin/payment-transactions?siteId=site1", "/api/admin/sites", "/api/demo/sale1", "/api/admin/reports/sales", "/api/admin/booking-calendar?siteId=site1"]) {
      const r = await call("GET", url, undefined, session.auth);
      assert.equal(r.status, 403, `${username} ${url} -> ${r.status}`);
      assert.ok(!r.text.includes("Cliente Um") && !r.text.includes("Empresa Lead"), `${username} ${url} sem vazamento`);
    }
    const write = await call("PATCH", "/api/admin/orders/order1", { siteId: "site1", status: "accepted" }, session.auth);
    assert.equal(write.status, 403, `${username} escrita negada`);
  }
});

test("HTTP associados preservados: dono, gerente all explícito, selecionado só no seu site", async () => {
  const dono = await login("dono207");
  assert.equal((await call("GET", "/api/state", undefined, dono.auth)).data.state.platforms.length, 2);
  const gall = await login("gerenteall207");
  const gallState = await call("GET", "/api/state", undefined, gall.auth);
  assert.equal(gallState.data.state.platforms.length, 2);
  assert.equal(gallState.data.state.leads.length, 1);
  assert.equal(gallState.data.state.sales[0].demoApprovalTokenHash, undefined, "hash do token nunca vai ao painel");
  const gsel = await login("gerentesel207");
  const gselState = await call("GET", "/api/state", undefined, gsel.auth);
  assert.deepEqual(gselState.data.state.platforms.map(p => p.id), ["site1"]);
  assert.deepEqual(gselState.data.state.leads, [], "selecionado sem leads globais");
  assert.equal((await call("GET", "/api/admin/inbox?siteId=site2", undefined, gsel.auth)).status, 403);
  const asel = await login("atendentesel207");
  assert.equal((await call("GET", "/api/admin/inbox?siteId=site1", undefined, asel.auth)).status, 200);
});

test("HTTP criação sem associação nasce sem acesso; all só explícito", async () => {
  const created = await call("POST", "/api/admin/users", { username: "novosem207", name: "Novo", role: "gerente", password: PASSWORD });
  assert.equal(created.status, 201, created.text);
  assert.equal(created.data.user.siteAccess, "none");
  assert.deepEqual(created.data.user.siteIds, []);
  const session = await login("novosem207");
  assert.equal((await call("GET", "/api/state", undefined, session.auth)).status, 403);
  const patched = await call("PATCH", `/api/admin/users/${created.data.user.id}`, { siteAccess: "selected", siteIds: ["site2"] });
  assert.equal(patched.data.user.siteAccess, "selected");
  const state = await call("GET", "/api/state", undefined, session.auth);
  assert.deepEqual(state.data.state.platforms.map(p => p.id), ["site2"], "associação do dono libera na hora");
});

test("HTTP demonstração: ID completo sem token não aprova; token válido aprova uma vez", async () => {
  const anon = { "Content-Type": "application/json" };
  assert.equal((await call("POST", "/api/demo/sale1/event", { event: "viewed" }, anon)).status, 200, "visualização segue pública");
  for (const body of [{ event: "approved" }, { event: "approved", approvalToken: "errado" }, { event: "approved", approvalToken: "sale1" }]) {
    const r = await call("POST", "/api/demo/sale1/event", body, anon);
    assert.equal(r.status, 403, JSON.stringify(body));
    assert.ok(!r.text.includes("Cliente Um"), "negativa sem vazamento");
  }
  assert.equal((await call("POST", "/api/demo/sale-expirada/event", { event: "approved", approvalToken: "token-expirado-207" }, anon)).status, 403, "expirado");
  assert.equal((await call("POST", "/api/demo/sale-usada/event", { event: "approved", approvalToken: "token-usado-207" }, anon)).status, 403, "reutilizado");
  // Registrar (dono) gera token novo; reenviar invalida o anterior.
  const reg1 = await call("POST", "/api/demo/register", { platform: platform("site1"), sale: { id: "sale1", platformId: "site1", name: "Cliente Um", stage: "preview" }, html: "<!doctype html><html></html>" });
  assert.equal(reg1.status, 200, reg1.text);
  assert.ok(reg1.data.approvalToken && reg1.data.approvalToken.length >= 32);
  const reg2 = await call("POST", "/api/demo/register", { platform: platform("site1"), sale: { id: "sale1", platformId: "site1", name: "Cliente Um", stage: "preview" }, html: "<!doctype html><html></html>" });
  assert.notEqual(reg2.data.approvalToken, reg1.data.approvalToken);
  assert.equal((await call("POST", "/api/demo/sale1/event", { event: "approved", approvalToken: reg1.data.approvalToken }, anon)).status, 403, "token anterior invalidado");
  const ok = await call("POST", "/api/demo/sale1/event", { event: "approved", approvalToken: reg2.data.approvalToken }, anon);
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.data.sale.stage, "approved");
  assert.equal((await call("POST", "/api/demo/sale1/event", { event: "approved", approvalToken: reg2.data.approvalToken }, anon)).status, 403, "uso único");
  const state = await call("GET", "/api/state");
  assert.equal(state.data.state.sales.find(s => s.id === "sale1").demoApprovalTokenHash, undefined, "hash fora do estado público");
});

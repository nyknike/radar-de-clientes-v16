import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  registrarConfig, publicRegistrarStatus, createRegistrarClient, provisionDomain,
  validateRegistrableDomain, expiryAlert, idempotencyKeyFor, RegistrarError,
} from "../lib/registrar.js";
import { can, PERMISSIONS } from "../lib/auth.js";

// V21.20.3 — Domínio automático. Registrador é mock local (formatos
// Cloudflare/Porkbun); nenhuma conta real, nenhum domínio real, nenhuma
// cobrança real. Pagamento não é escopo: o gatilho testado é o mesmo que
// o "pagamento confirmado" chamará.
const SECRET = "segredo-teste-203";

// --- Unidade: configuração e travas ------------------------------------------
test("config: sem credencial = desligado com erro claro; provedor detectado sem vazar segredo", () => {
  const off = registrarConfig({});
  assert.equal(off.configured, false);
  assert.equal(createRegistrarClient(off), null);
  assert.match(publicRegistrarStatus(off).detail, /desligado/);
  const cf = registrarConfig({ CLOUDFLARE_API_TOKEN: "token-secreto", CLOUDFLARE_ACCOUNT_ID: "acc1" });
  assert.equal(cf.provider, "cloudflare");
  assert.equal(JSON.stringify(publicRegistrarStatus(cf)).includes("token-secreto"), false);
  const pb = registrarConfig({ RADAR_REGISTRAR_PROVIDER: "porkbun", PORKBUN_API_KEY: "pk", PORKBUN_SECRET_API_KEY: "sk", CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" });
  assert.equal(pb.provider, "porkbun");
  assert.equal(registrarConfig({ RADAR_DOMAIN_MAX_PRICE: "40" }).maxPrice, 25, "teto rígido US$ 25 (V21.20.5)");
  assert.equal(registrarConfig({ RADAR_DOMAIN_MAX_PRICE: "lixo" }).maxPrice, 25);
});

test("validação: só raiz registrável e extensão permitida; .com.br fora da automação", () => {
  assert.deepEqual(validateRegistrableDomain("www.Cantina.com", ["com"]), { ok: true, domain: "cantina.com", tld: "com" });
  assert.equal(validateRegistrableDomain("cantina.com.br", ["com"]).ok, false);
  assert.match(validateRegistrableDomain("cantina.com.br", ["com"]).error, /Registro\.br/);
  assert.equal(validateRegistrableDomain("loja.cantina.com", ["com"]).ok, false);
  assert.equal(validateRegistrableDomain("cantina.xyz", ["com"]).ok, false);
  assert.equal(idempotencyKeyFor("site1", "www.cantina.com"), "domain:site1:cantina.com");
});

test("expiração: alerta 30/7 dias e vencido, sem cobrar sozinho", () => {
  const now = new Date("2026-12-20T00:00:00Z");
  assert.equal(expiryAlert("2027-12-20T00:00:00Z", now), null);
  assert.equal(expiryAlert("2027-01-10T00:00:00Z", now).level, "30dias");
  assert.equal(expiryAlert("2026-12-25T00:00:00Z", now).level, "7dias");
  assert.equal(expiryAlert("2026-12-01T00:00:00Z", now).level, "vencido");
  assert.equal(expiryAlert(null, now), null);
});

test("permissão: domains.provision é só do dono", () => {
  assert.ok(PERMISSIONS.dono.includes("domains.provision"));
  for (const role of ["gerente", "atendente", "visualizador"]) {
    assert.equal(can({ role, siteIds: null }, "domains.provision", "site1"), false, role);
  }
});

// --- Unidade: orquestração com cliente mock ----------------------------------
function mockClient({ check, registerImpl, dnsImpl } = {}) {
  const calls = { check: 0, register: 0, dns: 0 };
  return {
    provider: "cloudflare", calls,
    async check(domain) { calls.check++; return check(domain); },
    async register(domain) { calls.register++; if (registerImpl) return registerImpl(domain); return { domain, status: "registered", expiresAt: "2027-12-20T00:00:00Z", price: 12.5, currency: "USD" }; },
    async setDns(domain, host) { calls.dns++; if (dnsImpl) return dnsImpl(domain, host); return { records: [`CNAME @ → ${host}`] }; },
  };
}
const cfg = () => registrarConfig({ CLOUDFLARE_API_TOKEN: "t", CLOUDFLARE_ACCOUNT_ID: "a" });

test("fluxo: disponível dentro do teto registra, aponta DNS e fica propagando", async () => {
  const client = mockClient({ check: d => ({ domain: d, available: true, price: 12.5, currency: "USD", premium: false }) });
  const result = await provisionDomain({ client, config: cfg(), domain: "cantina.com", radarHost: "radar.test" });
  assert.equal(result.status, "propagando");
  assert.equal(result.price, 12.5);
  assert.deepEqual(client.calls, { check: 1, register: 1, dns: 1 });
});

test("travas: ocupado, premium e preço acima do teto abortam sem registrar", async () => {
  for (const [check, code] of [
    [d => ({ domain: d, available: false, price: null, currency: "USD" }), "domain_unavailable"],
    [d => ({ domain: d, available: true, price: 900, currency: "USD", premium: true }), "domain_premium"],
    [d => ({ domain: d, available: true, price: 99, currency: "USD", premium: false }), "price_above_cap"],
    [d => ({ domain: d, available: true, price: null, currency: "USD", premium: false }), "price_unknown"],
  ]) {
    const client = mockClient({ check });
    await assert.rejects(
      provisionDomain({ client, config: cfg(), domain: "cantina.com", radarHost: "radar.test" }),
      error => error instanceof RegistrarError && error.code === code && /Nada foi cobrado|nada foi registrado/.test(error.message)
    );
    assert.equal(client.calls.register, 0, code);
    assert.equal(client.calls.dns, 0, code);
  }
});

test("idempotência: já registrado não registra/cobra de novo, só retoma o DNS", async () => {
  const client = mockClient({ check: () => { throw new Error("não deveria consultar"); } });
  const existing = { domain: "cantina.com", status: "registrado", price: 12.5, currency: "USD", expiresAt: "2027-12-20T00:00:00Z" };
  const result = await provisionDomain({ client, config: cfg(), domain: "cantina.com", radarHost: "radar.test", existing });
  assert.equal(result.alreadyRegistered, true);
  assert.deepEqual(client.calls, { check: 0, register: 0, dns: 1 });
});

test("falha no registro: erro sobe e DNS não é tentado (nada conectado)", async () => {
  const client = mockClient({
    check: d => ({ domain: d, available: true, price: 10, currency: "USD", premium: false }),
    registerImpl: () => { throw new RegistrarError("Cloudflare recusou a operação: cartão recusado", "cloudflare_error", 422); },
  });
  await assert.rejects(
    provisionDomain({ client, config: cfg(), domain: "cantina.com", radarHost: "radar.test" }),
    /cartão recusado/
  );
  assert.equal(client.calls.dns, 0);
});

// --- HTTP local: mock Cloudflare + servidor do Radar --------------------------
let server, base, dataDir, mock, mockState;
const platform1 = { id: "site1", name: "Cantina Teste", type: "restaurant", level: "professional", whatsapp: "48999999999", items: [{ cat: "Pratos", name: "Massa", price: "49,90", desc: "", img: "", active: true, trackStock: true, stock: 5 }] };

test.before(async () => {
  mockState = { registrations: [], dnsRecords: [], checks: [] };
  mock = http.createServer((req, res) => {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => {
      const json = body ? JSON.parse(body) : {};
      const send = obj => { res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
      if (req.url.includes("/registrar/domain-search")) {
        return send({ success: true, result: [{ domain: "cantina-teste.com", available: true, price: 12.5, currency: "USD" }, { domain: "cantina-teste.net", available: false, price: null }] });
      }
      if (req.url.includes("/registrar/domain-check")) {
        const domain = json.domains[0];
        mockState.checks.push(domain);
        const table = {
          "cantina-teste.com": { available: true, price: 12.5 },
          "ocupado.com": { available: false, price: null },
          "caro.com": { available: true, price: 99 },
        };
        return send({ success: true, result: [{ domain, currency: "USD", premium: false, ...(table[domain] || { available: true, price: 10 }) }] });
      }
      if (req.url.includes("/registrar/registrations") && req.method === "POST") {
        mockState.registrations.push(json);
        return send({ success: true, result: { domain_name: json.domain_name, status: "registered", expires_at: "2027-12-20T00:00:00Z", price: 12.5, currency: "USD" } });
      }
      if (req.url === "/zones" && req.method === "POST") return send({ success: true, result: { id: "zone1", name: json.name } });
      if (req.url.includes("/dns_records")) { mockState.dnsRecords.push(json); return send({ success: true, result: { id: "rec" + mockState.dnsRecords.length } }); }
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ success: false, errors: [{ message: "mock: rota desconhecida " + req.url }] }));
    });
  });
  await new Promise(r => mock.listen(0, "127.0.0.1", r));
  const mockPort = mock.address().port;

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-203-"));
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify({
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform1],
    publishedSites: [{ id: "site1", platform: platform1, html: "<!doctype html><html><body>Massa R$ 49,90</body></html>" }],
  }));
  const port = 19900 + Math.floor(Math.random() * 90);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: {
      ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development",
      ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "",
      PUBLIC_BASE_URL: "http://radar.test",
      CLOUDFLARE_API_TOKEN: "token-mock", CLOUDFLARE_ACCOUNT_ID: "acc-mock",
      REGISTRAR_API_BASE_URL: `http://127.0.0.1:${mockPort}`,
      PORKBUN_API_KEY: "", PORKBUN_SECRET_API_KEY: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});
test.after(() => { server?.kill(); mock?.close(); if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); });

const admin = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(method, url, body, headers = admin) {
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

test("HTTP: health V21.20.7 com resumo do domínio automático sem segredo", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.7");
  assert.equal(health.domainsAuto.configured, true);
  assert.equal(health.domainsAuto.provider, "cloudflare");
  assert.equal(JSON.stringify(health).includes("token-mock"), false);
  const denied = await call("GET", "/api/admin/domains/registrar/status", undefined, { "Content-Type": "application/json" });
  assert.equal(denied.status, 401);
});

test("HTTP: busca mostra disponibilidade/preço e teto, sem cobrar", async () => {
  const search = await call("GET", "/api/admin/domains/search?q=cantina-teste");
  assert.equal(search.status, 200, JSON.stringify(search.data));
  const com = search.data.candidates.find(c => c.domain === "cantina-teste.com");
  assert.equal(com.available, true);
  assert.equal(com.price, 12.5);
  assert.equal(com.withinCap, true);
  assert.equal(mockState.registrations.length, 0);
});

test("HTTP: provisionar exige confirmação; ocupado e caro abortam sem registrar", async () => {
  const noConfirm = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "cantina-teste.com" });
  assert.equal(noConfirm.status, 400);
  const occupied = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "ocupado.com", confirm: "REGISTRAR" });
  assert.equal(occupied.status, 409);
  assert.match(occupied.data.error, /Nada foi cobrado/);
  const expensive = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "caro.com", confirm: "REGISTRAR" });
  assert.equal(expensive.status, 422);
  assert.match(expensive.data.error, /acima do teto/);
  assert.equal(mockState.registrations.length, 0);
});

test("HTTP: disparo registra 1x, conecta no site, DNS criado; disparo duplo não cobra de novo", async () => {
  const first = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "cantina-teste.com", confirm: "REGISTRAR", trigger: "payment_confirmed" });
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal(first.data.domain, "cantina-teste.com");
  assert.equal(first.data.domainStatus, "propagando", "propagando, nunca ativo sem verificação");
  assert.equal(first.data.automation.status, "propagando");
  assert.equal(first.data.automation.price, 12.5);
  assert.equal(first.data.automation.autoRenew, false, "renovação automática desligada por padrão");
  assert.equal(mockState.registrations.length, 1);
  assert.deepEqual(mockState.dnsRecords.map(r => [r.type, r.name, r.content]), [
    ["CNAME", "cantina-teste.com", "radar.test"],
    ["CNAME", "www.cantina-teste.com", "radar.test"],
  ]);

  const second = await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "cantina-teste.com", confirm: "REGISTRAR", trigger: "payment_confirmed" });
  assert.equal(second.status, 200, JSON.stringify(second.data));
  assert.match(second.data.message, /já estava registrado/);
  assert.equal(mockState.registrations.length, 1, "idempotência: 1 registro só");
});

test("HTTP: gerente não provisiona nem busca (403); pedido R$ 49,90 intacto", async () => {
  const created = await call("POST", "/api/admin/users", { username: "gerente203", name: "Gerente", role: "gerente", siteAccess: "all", password: "SenhaForte203!" });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const login = await fetch(`${base}/api/auth/login`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: "gerente203", password: "SenhaForte203!" }) });
  const cookie = login.headers.get("set-cookie");
  assert.ok(cookie, "login do gerente");
  const gerente = { "Content-Type": "application/json", Cookie: cookie.split(";")[0] };
  assert.equal((await call("GET", "/api/admin/domains/search?q=outro", undefined, gerente)).status, 403);
  assert.equal((await call("POST", "/api/admin/sites/site1/domain/provision", { domain: "outro.com", confirm: "REGISTRAR" }, gerente)).status, 403);

  const order = await fetch(`${base}/api/intake/orders`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ siteId: "site1", clientRequestId: "req-203-1", name: "Cliente", contact: "48988887777", fulfillment: "Retirada no local", items: [{ name: "Massa", cat: "Pratos", quantity: 1 }] }),
  });
  const data = await order.json();
  assert.equal(order.status, 201, JSON.stringify(data));
  assert.equal(data.total, 49.9);
});

test("HTTP sem credencial do registrador: desligado com erro claro e pedido R$ 49,90 funciona", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-203-off-"));
  fs.writeFileSync(path.join(dir, "radar-state.json"), JSON.stringify({
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform1],
    publishedSites: [{ id: "site1", platform: platform1, html: "<!doctype html><html><body>Massa</body></html>" }],
  }));
  const port = 19800 + Math.floor(Math.random() * 90);
  const off = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: {
      ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development",
      ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "",
      PUBLIC_BASE_URL: "http://radar.test",
      CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "", CLOUDFLARE_REGISTRAR_API_TOKEN: "",
      PORKBUN_API_KEY: "", PORKBUN_SECRET_API_KEY: "", REGISTRAR_API_BASE_URL: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    const offBase = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 50; i++) {
      try { const r = await fetch(`${offBase}/api/health`); if (r.ok) break; } catch {}
      await new Promise(r => setTimeout(r, 200));
    }
    const health = await (await fetch(`${offBase}/api/health`)).json();
    assert.equal(health.domainsAuto.configured, false);
    const provision = await fetch(`${offBase}/api/admin/sites/site1/domain/provision`, {
      method: "POST", headers: admin,
      body: JSON.stringify({ domain: "cantina-teste.com", confirm: "REGISTRAR" }),
    });
    assert.equal(provision.status, 503);
    assert.match((await provision.json()).error, /desligado/);
    const order = await fetch(`${offBase}/api/intake/orders`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ siteId: "site1", clientRequestId: "req-203-off", name: "Cliente", contact: "48988887777", fulfillment: "Retirada no local", items: [{ name: "Massa", cat: "Pratos", quantity: 1 }] }),
    });
    assert.equal(order.status, 201);
    assert.equal((await order.json()).total, 49.9);
  } finally {
    off.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

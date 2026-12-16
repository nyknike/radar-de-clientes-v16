import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  GENERATOR_VERSION, normalizeDomain, domainCanonicalKey, hostMatchesDomain,
  findDomainConflict, dnsInstructions, isPrivateIp, verifyDomain,
  stampPublication, sitePublishSummary,
} from "../lib/publishing.js";

// V21.18.0 — Publicação e domínios (Fase 5). DNS/HTTPS da verificação são
// mockados nas unidades; o HTTP local usa domínio inexistente (nunca
// ativo) e Host forjado para o roteamento. Nenhuma conta real é acessada.
const SECRET = "segredo-teste-180";
const TARGET = "radar-de-clientes-v16.onrender.com";
const dnsError = code => Object.assign(new Error(code), { code });

// --- Unidade: validação/normalização/unicidade ------------------------------
test("domínio: normaliza protocolo/caminho/caixa e converte IDN para punycode", () => {
  assert.deepEqual(normalizeDomain("https://www.Exemplo.com.br/cardapio?x=1"), { ok: true, domain: "www.exemplo.com.br" });
  assert.deepEqual(normalizeDomain("  exemplo.com.br. "), { ok: true, domain: "exemplo.com.br" });
  assert.deepEqual(normalizeDomain("loja.exemplo.com:8080"), { ok: true, domain: "loja.exemplo.com" });
  assert.equal(normalizeDomain("açaí.com.br").domain, "xn--aa-4iaz.com.br");
  for (const bad of ["", "sem-extensao", "localhost", "127.0.0.1", "::1", "*.exemplo.com", "-bad.com", "bad_.com", "exemplo.c", "foo.pages.dev", "foo.onrender.com", "com espaço.com", "a".repeat(64) + ".com"]) {
    assert.equal(normalizeDomain(bad).ok, false, `deveria recusar: ${bad}`);
  }
});

test("domínio: unicidade trata www e raiz como o mesmo domínio", () => {
  const sites = [{ id: "site1", customDomain: "www.cantina.com.br" }, { id: "site2", customDomain: "loja.exemplo.com" }];
  assert.equal(domainCanonicalKey("www.cantina.com.br"), "cantina.com.br");
  assert.equal(findDomainConflict(sites, "cantina.com.br", "site2")?.id, "site1");
  assert.equal(findDomainConflict(sites, "www.cantina.com.br", "site1"), null, "o próprio site pode manter o domínio");
  assert.equal(findDomainConflict(sites, "outro.com.br", "site2"), null);
  assert.equal(hostMatchesDomain("cantina.com.br:443", "www.cantina.com.br"), true);
  assert.equal(hostMatchesDomain("www.cantina.com.br", "cantina.com.br"), true);
  assert.equal(hostMatchesDomain("outro.com.br", "cantina.com.br"), false);
});

test("instruções DNS: registros exatos para raiz, www e subdomínio", () => {
  const apex = dnsInstructions({ domain: "cantina.com.br", radarHost: TARGET });
  assert.equal(apex.records.length, 2);
  assert.match(apex.records[0].type, /ALIAS\/ANAME/);
  assert.equal(apex.records[0].name, "@");
  assert.equal(apex.records[0].value, TARGET);
  assert.deepEqual([apex.records[1].type, apex.records[1].name, apex.records[1].value], ["CNAME", "www", TARGET]);
  assert.ok(apex.notes.some(n => /certificado HTTPS/.test(n)), "nota honesta sobre o certificado no provedor");

  const www = dnsInstructions({ domain: "www.cantina.com.br", radarHost: TARGET });
  assert.deepEqual(www.records.map(r => [r.type, r.name, r.value]), [["CNAME", "www", TARGET]]);

  const sub = dnsInstructions({ domain: "loja.cantina.com.br", radarHost: TARGET });
  assert.deepEqual(sub.records.map(r => [r.type, r.name, r.value]), [["CNAME", "loja", TARGET]]);
});

// --- Unidade: verificação com DNS/HTTPS mockados -----------------------------
const mockDns = ({ cname = {}, addresses = {} } = {}) => ({
  resolveCname: async host => { if (cname[host]) return cname[host]; throw dnsError("ENODATA"); },
  resolve4: async host => addresses[host] || [],
  resolve6: async () => [],
});

test("verificação: DNS + HTTPS respondendo = ativo", async () => {
  const result = await verifyDomain({
    domain: "www.cantina.com.br", expectedTarget: TARGET,
    ...mockDns({ cname: { "www.cantina.com.br": [TARGET] }, addresses: { "www.cantina.com.br": ["203.0.114.10"] } }),
    httpsCheck: async ({ domain, addresses }) => {
      assert.equal(domain, "www.cantina.com.br");
      assert.deepEqual(addresses, ["203.0.114.10"]);
      return { ok: true, statusCode: 200, location: null };
    },
  });
  assert.equal(result.status, "ativo");
  assert.equal(result.dns.ok, true);
  assert.equal(result.https.ok, true);
});

test("verificação: pendente sem DNS, propagando sem certificado, erro apontando para outro lugar", async () => {
  const pendente = await verifyDomain({
    domain: "www.cantina.com.br", expectedTarget: TARGET,
    ...mockDns(), httpsCheck: async () => { throw new Error("não deveria conectar"); },
  });
  assert.equal(pendente.status, "pendente");

  const propagando = await verifyDomain({
    domain: "www.cantina.com.br", expectedTarget: TARGET,
    ...mockDns({ cname: { "www.cantina.com.br": [TARGET] }, addresses: { "www.cantina.com.br": ["203.0.114.10"] } }),
    httpsCheck: async () => ({ ok: false, errorCode: "ERR_TLS_CERT_ALTNAME_INVALID", detail: "certificado de outro nome" }),
  });
  assert.equal(propagando.status, "propagando");
  assert.match(propagando.detail, /certificado|Render/);

  const erro = await verifyDomain({
    domain: "www.cantina.com.br", expectedTarget: TARGET,
    ...mockDns({ cname: { "www.cantina.com.br": ["outro-host.exemplo.net"] }, addresses: { "www.cantina.com.br": ["203.0.114.99"] } }),
    httpsCheck: async () => { throw new Error("não deveria conectar"); },
  });
  assert.equal(erro.status, "erro");
  assert.match(erro.detail, /outro lugar/);
});

test("verificação: SSRF bloqueado (IP privado/loopback/link-local) e redirect externo não seguido", async () => {
  for (const ip of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "192.168.1.1", "172.16.0.9", "::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(isPrivateIp(ip), true, ip);
  }
  assert.equal(isPrivateIp("203.0.114.10"), false);

  let httpsCalled = false;
  const blocked = await verifyDomain({
    domain: "www.cantina.com.br", expectedTarget: TARGET,
    ...mockDns({ cname: { "www.cantina.com.br": [TARGET] }, addresses: { "www.cantina.com.br": ["169.254.169.254"] } }),
    httpsCheck: async () => { httpsCalled = true; return { ok: true, statusCode: 200 }; },
  });
  assert.equal(blocked.status, "erro");
  assert.match(blocked.detail, /bloqueada por segurança/);
  assert.equal(httpsCalled, false, "nenhuma conexão pode ser feita para IP interno");

  const redirect = await verifyDomain({
    domain: "www.cantina.com.br", expectedTarget: TARGET,
    ...mockDns({ cname: { "www.cantina.com.br": [TARGET] }, addresses: { "www.cantina.com.br": ["203.0.114.10"] } }),
    httpsCheck: async () => ({ ok: true, statusCode: 302, location: "https://169.254.169.254/latest/meta-data" }),
  });
  assert.equal(redirect.status, "erro");
  assert.match(redirect.detail, /não segue redirecionamentos/);
});

// --- Unidade: registro de publicação e status do painel ----------------------
test("publicação: carimbo com quando/como/versão; prévia não conta; status honesto", () => {
  const at = "2026-12-15T22:00:00.000Z";
  const stamped = stampPublication({ id: "site1" }, { trigger: "batch", target: "radar", url: "/site/site1", at });
  assert.equal(stamped.lastPublishedAt, at);
  assert.equal(stamped.generatorVersion, GENERATOR_VERSION);
  assert.equal(stamped.publishCount, 1);
  assert.deepEqual(stamped.publishHistory[0], { at, trigger: "batch", target: "radar", url: "/site/site1", generatorVersion: GENERATOR_VERSION });
  assert.equal(stampPublication({ id: "site1" }, { trigger: "preview", at }).publishCount, undefined);

  const platform = { id: "site1", name: "Cantina", type: "restaurant", updatedAt: "2026-12-15T23:00:00.000Z" };
  assert.equal(sitePublishSummary(null, platform, {}).status, "rascunho");
  assert.equal(sitePublishSummary({ id: "site1", platform, lastPublishedAt: at }, platform, {}).status, "desatualizado");
  const ok = sitePublishSummary(
    { id: "site1", platform, lastPublishedAt: "2026-12-15T23:30:00.000Z", generatorVersion: GENERATOR_VERSION, publishCount: 2 },
    platform,
    { customDomain: "www.cantina.com.br", domainStatus: "propagando", autoRepublish: true }
  );
  assert.equal(ok.status, "publicado");
  assert.equal(ok.domainStatus, "propagando");
  assert.equal(ok.autoRepublish, true);
});

// --- HTTP local: painel, domínio, lote, automática e roteamento por Host -----
let server, base, dataDir, port;
const platform1 = { id: "site1", name: "Cantina Teste", type: "restaurant", level: "professional", whatsapp: "48999999999", items: [{ cat: "Pratos", name: "Massa", price: "49,90", desc: "", img: "", active: true, trackStock: true, stock: 5 }] };
const platform2 = { id: "site2", name: "Pizzaria Teste", type: "pizza", level: "professional", whatsapp: "48999999999", items: [] };

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-180-"));
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify({
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform1, platform2],
    publishedSites: [
      { id: "site1", platform: platform1, html: "<!doctype html><html><body>Massa R$ 49,90</body></html>" },
      { id: "site2", platform: platform2, html: "<!doctype html><html><body>Pizza</body></html>" },
    ],
  }));
  port = 19600 + Math.floor(Math.random() * 300);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development", ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "", PUBLIC_BASE_URL: "http://radar.test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});
test.after(() => { server?.kill(); if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); });

const admin = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(method, url, body, headers = admin) {
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
function callWithHost(urlPath, host) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: urlPath, method: "GET", headers: { Host: host } }, res => {
      let body = "";
      res.on("data", c => body += c);
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("health V21.20.0 com resumo de publicação e painel de vários sites", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.0");
  assert.equal(health.publishing.generatorVersion, "V21.20.0");
  assert.equal(health.publishing.publishedSites, 2);
  assert.equal(health.publishing.customDomains, 0);

  const denied = await call("GET", "/api/admin/sites", undefined, { "Content-Type": "application/json" });
  assert.equal(denied.status, 401);

  const panel = await call("GET", "/api/admin/sites");
  assert.equal(panel.status, 200);
  assert.equal(panel.data.radarHost, "radar.test");
  assert.equal(panel.data.cloudflareConfigured, false);
  assert.deepEqual(panel.data.sites.map(s => s.id).sort(), ["site1", "site2"]);
  assert.ok(panel.data.sites.every(s => s.url.startsWith("/site/") && s.status));
});

test("domínio por site: cadastro com instruções, inválido recusado e unicidade entre sites", async () => {
  const invalid = await call("PUT", "/api/admin/sites/site1/domain", { domain: "não é domínio" });
  assert.equal(invalid.status, 400);

  const saved = await call("PUT", "/api/admin/sites/site1/domain", { domain: "https://www.Cantina-Exemplo.com.br/cardapio" });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.domain, "www.cantina-exemplo.com.br");
  assert.equal(saved.data.domainStatus, "pendente", "cadastro não presume domínio ativo");
  assert.deepEqual(saved.data.instructions.records.map(r => [r.type, r.name, r.value]), [["CNAME", "www", "radar.test"]]);

  const conflict = await call("PUT", "/api/admin/sites/site2/domain", { domain: "cantina-exemplo.com.br" });
  assert.equal(conflict.status, 409, "raiz conflita com o www já cadastrado");
  assert.match(conflict.data.error, /já está cadastrado para outro site/);

  const compat = await call("POST", "/api/domain/connect", { domain: "pizzaria-exemplo.com.br", siteId: "site2" });
  assert.equal(compat.status, 200, JSON.stringify(compat.data));
  assert.equal(compat.data.domain, "pizzaria-exemplo.com.br");
  assert.equal(compat.data.instructions.records[0].name, "@");
});

test("roteamento por Host: domínio cadastrado abre o site certo; desconhecido não vaza site", async () => {
  const root = await callWithHost("/", "www.cantina-exemplo.com.br");
  assert.equal(root.status, 200);
  assert.match(root.body, /__RADAR_CUSTOM_SITE_ID__="site1"/);
  const apex = await callWithHost("/", "cantina-exemplo.com.br");
  assert.match(apex.body, /__RADAR_CUSTOM_SITE_ID__="site1"/, "raiz e www abrem o mesmo site");

  const unknown = await callWithHost("/", "desconhecido.exemplo.com.br");
  assert.equal(unknown.status, 200);
  assert.doesNotMatch(unknown.body, /__RADAR_CUSTOM_SITE_ID__/, "host desconhecido recebe o painel, não um site errado");

  const current = await callWithHost("/api/public/current-site", "pizzaria-exemplo.com.br");
  assert.equal(current.status, 200);
  assert.equal(JSON.parse(current.body).platform.id, "site2");
  const none = await callWithHost("/api/public/current-site", "desconhecido.exemplo.com.br");
  assert.equal(none.status, 404);
});

test("republicação em lote e automática registram quando/versão; prévia não registra", async () => {
  const settings = await call("PUT", "/api/admin/sites/site1/publish-settings", { autoRepublish: true });
  assert.equal(settings.data.autoRepublish, true);

  const preview = await call("PUT", "/api/public-sites/site1", { platform: platform1, html: "<!doctype html><html><body>prévia</body></html>", trigger: "preview" });
  assert.equal(preview.status, 200);
  const before = (await call("GET", "/api/admin/sites")).data.sites.find(s => s.id === "site1");
  assert.equal(before.publishCount, 0, "prévia não conta como publicação");
  assert.equal(before.autoRepublish, true);

  const auto = await call("PUT", "/api/public-sites/site1", { platform: platform1, html: "<!doctype html><html><body>Massa R$ 49,90</body></html>", trigger: "auto" });
  assert.equal(auto.data.trigger, "auto");
  assert.equal(auto.data.generatorVersion, "V21.20.0");
  assert.ok(auto.data.lastPublishedAt);

  const batch = await call("POST", "/api/admin/publish/batch", { ids: ["site1", "site2", "nao-existe"], cloudflare: true });
  assert.equal(batch.status, 200, JSON.stringify(batch.data));
  assert.deepEqual(batch.data.results.map(r => r.ok), [true, true, false]);
  assert.equal(batch.data.cloudflare.configured, false);
  assert.match(batch.data.cloudflare.error, /republicados no Radar/);

  const panel = await call("GET", "/api/admin/sites");
  const site1 = panel.data.sites.find(s => s.id === "site1");
  assert.equal(site1.publishCount, 2, "automática + lote registrados");
  assert.equal(site1.generatorVersion, "V21.20.0");
  assert.ok(site1.lastPublishedAt);
  assert.equal(site1.customDomain, "www.cantina-exemplo.com.br");

  const site = await (await fetch(`${base}/api/site/site1`)).json();
  assert.equal(site.platform.items[0].price, "49,90", "preço brasileiro preservado, nunca NaN");
});

test("verificação pelo servidor grava status honesto (domínio inexistente nunca fica ativo)", async () => {
  const result = await call("POST", "/api/admin/sites/site2/domain/verify", {});
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.notEqual(result.data.domainStatus, "ativo");
  assert.ok(["pendente", "propagando", "erro"].includes(result.data.domainStatus));
  assert.ok(result.data.domainCheckedAt);
  assert.ok(result.data.verification.detail);

  const again = await call("POST", "/api/admin/sites/site2/domain/verify", {});
  assert.equal(again.status, 429, "verificação tem limite de frequência");

  const noDomain = await call("DELETE", "/api/admin/sites/site2/domain");
  assert.equal(noDomain.data.domain, null);
  const verifyRemoved = await call("POST", "/api/admin/sites/site2/domain/verify", {});
  assert.equal(verifyRemoved.status, 409);
});

test("interface: painel de sites, lote, domínio/DNS e republicação automática presentes", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(html, /id="publishingPanel"/);
  assert.match(html, /id="publishingBatch"/);
  assert.match(html, /V21\.20\.0/);
  for (const marker of ["loadPublishingPanel", "batchRepublishAll", "scheduleAutoRepublish", "loadDomainPanel", "verifySiteDomainFromEditor", "data-pub-republish", "data-pub-verify", "__RADAR_CUSTOM_SITE_ID__"]) {
    assert.ok(app.includes(marker), `marcador ausente no app.js: ${marker}`);
  }
});

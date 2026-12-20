import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";

// V21.20.3 — acabamento profissional cirúrgico: SEO/OG/favicon do site
// gerado, alt significativo, rodapé discreto, foco visível, modal de
// acesso em tela estreita, robots/sitemap, 404 amigável, health sem
// host/código cru e status de backup com tamanho do estado.

function loadApp() {
  const makeEl = () => {
    const el = {
      style: {}, dataset: {}, children: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addEventListener() {}, querySelector: () => makeEl(), querySelectorAll: () => [],
      closest: () => null, appendChild() {}, remove() {}, setAttribute() {},
      getAttribute: () => null, click() {}, close() {}, showModal() {},
      innerHTML: "", textContent: "", value: "", hidden: false, disabled: false,
    };
    return new Proxy(el, {
      get: (t, k) => (k in t ? t[k] : () => makeEl()),
      set: (t, k, v) => { t[k] = v; return true; },
    });
  };
  const store = new Map();
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, Headers, Request, Blob, FormData,
    crypto: globalThis.crypto,
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      key: (i) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    },
    Storage: class { setItem() {} },
    location: { search: "", pathname: "/", origin: "http://localhost", href: "http://localhost/" },
    navigator: { geolocation: { getCurrentPosition() {} } },
    document: {
      getElementById: () => makeEl(), querySelector: () => makeEl(),
      querySelectorAll: () => [], createElement: () => makeEl(),
      addEventListener() {}, body: makeEl(), documentElement: makeEl(),
    },
    fetch: async () => ({
      ok: true, status: 200,
      json: async () => ({ ok: true, state: { sales: [], platforms: [], clientData: {} } }),
    }),
    alert() {}, confirm: () => true, prompt: () => "x",
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.fetch = sandbox.fetch;
  sandbox.window.addEventListener = () => {};
  vm.createContext(sandbox);
  const code = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8")
    + "\n;globalThis.__test = { fullDoc, norm };";
  vm.runInContext(code, sandbox, { filename: "app.js" });
  return sandbox.__test;
}

const platform = {
  id: "pizzaria1", name: "Bella Pizza", title: "Bella Pizza", type: "pizza",
  level: "professional", whatsapp: "48999999999", phone: "48999999999",
  description: "Pizzas artesanais no Centro", aboutText: "Desde 2010",
  banner: "https://exemplo.com/foto.jpg", gallery: ["https://exemplo.com/g1.jpg"],
  sections: [{ k: "items", on: true }, { k: "gallery", on: true }],
  items: [{ cat: "Pizzas", name: "Calabresa", price: "49,90", desc: "Molho e queijo", img: "https://exemplo.com/calabresa.jpg", active: true }],
  reviews: [], designImages: [],
};

test("site gerado: OG completo, twitter card, favicon e theme-color", () => {
  const { fullDoc, norm } = loadApp();
  const html = fullDoc(norm(JSON.parse(JSON.stringify(platform))));
  assert.match(html, /property="og:type" content="website"/);
  assert.match(html, /property="og:image" content="https:\/\/[^"]+"/);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  assert.match(html, /rel="icon" href="https:\/\/[^"]+"/);
  assert.match(html, /name="theme-color"/);
  assert.match(html, /name="description" content="Pizzas artesanais no Centro"/);
});

test("site gerado: alt significativo, rodapé discreto e foco visível", () => {
  const { fullDoc, norm } = loadApp();
  const html = fullDoc(norm(JSON.parse(JSON.stringify(platform))));
  assert.match(html, /alt="Calabresa"/);
  assert.match(html, /alt="Foto de Bella Pizza"/);
  assert.match(html, /Todos os direitos reservados/);
  assert.match(html, /Site criado com o Radar de Clientes/);
  assert.doesNotMatch(html, /Plataforma modular criada/);
  assert.match(html, /:focus-visible\{outline:3px solid/);
  // preço brasileiro continua sem NaN no carrinho
  assert.match(html, /data-price="49,90"/);
  assert.doesNotMatch(html, /NaN/);
});

test("modal de acesso cabe em tela estreita (sem min-width estourando)", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /dialog\.style\.cssText="width:min\(92vw,380px\);max-width:calc\(100vw - 24px\)/);
  assert.doesNotMatch(app, /min-width:min\(92vw,360px\)/);
  const index = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  assert.match(index, /name="robots" content="noindex,nofollow"/);
  assert.match(index, /id="centralBackupAlert"/);
  assert.match(app, /centralBackupAlert/);
  assert.match(app, /Você ainda não baixou nenhum backup/);
});

// --- HTTP local --------------------------------------------------------------
const servers = [];
async function startServer(seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-202-"));
  fs.writeFileSync(path.join(dir, "radar-state.json"), JSON.stringify(seed));
  const port = 21300 + Math.floor(Math.random() * 700);
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development",
      ADMIN_PANEL_SECRET: "segredo-teste-202", OPENROUTER_API_KEY: "",
      PUBLIC_BASE_URL: "https://radar.exemplo.com",
      RADAR_BACKUP_DAILY_DELAY_MS: "600000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`${url}/api/health`); if (r.ok) { servers.push({ proc, dir }); return { proc, url, dir }; } } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  proc.kill();
  throw new Error("servidor de teste não subiu");
}
test.after(() => {
  for (const { proc, dir } of servers) { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); }
});

let main;
test.before(async () => {
  main = await startServer({
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform],
    publishedSites: [{ id: "pizzaria1", platform, html: "<!doctype html><html></html>", updatedAt: "2026-12-19T12:00:00.000Z" }],
  });
});

test("HTTP: health V21.20.3 sem host nem código cru", async () => {
  const health = await (await fetch(`${main.url}/api/health`)).json();
  assert.equal(health.version, "V21.20.3");
  assert.equal(health.ok, true);
  assert.equal("host" in health.storage, false);
  assert.equal("failureCode" in health.storage, false);
  assert.equal("failureHint" in health.storage, false);
});

test("HTTP: robots.txt protege painel/API e aponta o sitemap", async () => {
  const r = await fetch(`${main.url}/robots.txt`);
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text, /Disallow: \/api\//);
  assert.match(text, /Disallow: \/admin\.html/);
  assert.match(text, /Allow: \/site\//);
  assert.match(text, /Sitemap: https:\/\/radar\.exemplo\.com\/sitemap\.xml/);
});

test("HTTP: sitemap lista só sites publicados", async () => {
  const r = await fetch(`${main.url}/sitemap.xml`);
  assert.equal(r.status, 200);
  const text = await r.text();
  assert.match(text, /<loc>https:\/\/radar\.exemplo\.com\/site\/pizzaria1<\/loc>/);
  assert.match(text, /<lastmod>2026-12-19<\/lastmod>/);
  assert.doesNotMatch(text, /admin|api/);
});

test("HTTP: 404 amigável na página e JSON claro na API", async () => {
  const page = await fetch(`${main.url}/pagina-que-nao-existe`);
  assert.equal(page.status, 404);
  const html = await page.text();
  assert.match(html, /Página não encontrada/);
  assert.match(html, /Voltar ao início/);
  const api = await fetch(`${main.url}/api/nao-existe`);
  assert.equal(api.status, 404);
  const data = await api.json();
  assert.equal(data.ok, false);
  assert.match(data.error, /não encontrado/i);
});

test("HTTP: status do backup traz tamanho do estado (só dono)", async () => {
  const headers = { "Content-Type": "application/json", Authorization: "Bearer segredo-teste-202" };
  const r = await fetch(`${main.url}/api/admin/backup/status`, { headers });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.version, "V21.20.3");
  assert.ok(Number.isInteger(data.stateBytes) && data.stateBytes > 0);
  const anon = await fetch(`${main.url}/api/admin/backup/status`);
  assert.equal(anon.status, 401);
});

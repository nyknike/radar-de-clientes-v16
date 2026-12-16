import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import http from "node:http";

// V21.14.1 — agendamento vira segunda aba com CTA chamativo; editor rolável.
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

function scriptsOf(html) {
  assert.equal(html.includes("<\\/script>"), false, "fechamento de script escapado");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  for (const s of scripts) new vm.Script(s); // sintaxe válida
  return scripts;
}

test("pet: CTA grande abre a aba de agendamento com formulário rotulado", async () => {
  const { fullDoc, norm } = loadApp();
  await new Promise((r) => setTimeout(r, 30));
  const project = norm({
    id: "pet1", name: "Campo Verde Agro Pet", type: "pet", level: "professional",
    whatsapp: "48999999999", phone: "48999999999",
    services: [{ name: "Banho e tosa", price: "60,00" }],
    staff: [{ name: "Ana", role: "Tosadora" }],
    items: [{ cat: "Pets", name: "Ração", price: "99,90", desc: "", img: "", active: true }],
  });
  const html = fullDoc(project);
  // Cartão CTA na página principal, sem o formulário pequeno inline
  assert.match(html, /booking-cta-card/);
  assert.match(html, /📅 Agendar atendimento/);
  assert.equal(html.includes('data-booking="1"'), false, "formulário inline antigo não deve existir");
  // CTA no hero, na navegação e na seção
  assert.ok((html.match(/data-open-booking/g) || []).length >= 3, "CTAs de agendamento");
  // Segunda aba: diálogo com voltar, rótulos e mesmos nomes de campo
  assert.match(html, /id="bookingDialog"/);
  assert.match(html, /data-close-booking/);
  assert.match(html, /← Voltar ao site/);
  for (const label of ["Seu nome completo", "Telefone / WhatsApp", "Serviço", "Profissional", "Data desejada", "Horário desejado"]) {
    assert.ok(html.includes(label), "rótulo: " + label);
  }
  for (const field of ["name", "contact", "email", "service", "professional", "date", "time", "birthday", "notes", "consent"]) {
    assert.ok(html.includes(`name="${field}"`), "campo preservado: " + field);
  }
  assert.match(html, /Banho e tosa/);
  assert.match(html, /font-size:16px/); // inputs sem zoom no iOS
  const scripts = scriptsOf(html);
  assert.match(scripts[0], /data-open-booking/);
  assert.match(scripts[0], /\/api\/intake\/reservations/);
  assert.match(scripts[0], /Escape/);
});

test("restaurante: CTA de reserva e aba com pessoas", async () => {
  const { fullDoc, norm } = loadApp();
  await new Promise((r) => setTimeout(r, 30));
  const project = norm({
    id: "rest1", name: "Cantina Teste", type: "restaurant", level: "professional",
    whatsapp: "48999999999", phone: "48999999999",
    items: [{ cat: "Pratos", name: "Massa", price: "49,90", desc: "", img: "", active: true, trackStock: true, stock: 5 }],
  });
  const html = fullDoc(project);
  assert.match(html, /🍽️ Fazer reserva/);
  assert.match(html, /Quantidade de pessoas/);
  assert.ok(html.includes('name="people"'));
  const scripts = scriptsOf(html);
  assert.equal(scripts.length, 3, "reservas + carrinho + visita agregada continuam juntos");
  assert.match(scripts[1], /clientRequestId/);
});

test("loja sem agendamento: nenhuma aba/CTA de agendamento", async () => {
  const { fullDoc, norm } = loadApp();
  await new Promise((r) => setTimeout(r, 30));
  const project = norm({
    id: "loja1", name: "Loja Teste", type: "shop", level: "professional",
    whatsapp: "48999999999", phone: "48999999999",
    items: [{ cat: "Produtos", name: "Camiseta", price: "79,90", desc: "", img: "", active: true }],
  });
  project.modules = (project.modules || []).map((m) =>
    ["booking", "reservations"].includes(m.k) ? { ...m, on: false } : m);
  const html = fullDoc(project);
  assert.equal(html.includes('data-open-booking="1"'), false);
  assert.equal(html.includes('id="bookingDialog"'), false);
  scriptsOf(html);
});

test("editor: painel de opções rolável e agrupado (estrutural)", () => {
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const fix = css.indexOf("V21.14.1 — rolagem do editor");
  assert.ok(fix > 0, "bloco V21.14.1 presente");
  const block = css.slice(fix);
  assert.match(block, /#edBody\{[^}]*overflow-y:auto/);
  assert.match(block, /touch-action:pan-y/);
  assert.match(block, /-webkit-overflow-scrolling:touch/);
  // Linhas proporcionais substituem os mínimos que cortavam o painel
  assert.match(block, /grid-template-rows:minmax\(0,40%\) minmax\(0,60%\)/);
  assert.ok(fix > css.indexOf("minmax(430px,64vh)"), "correção vem depois da regra antiga");
  assert.match(block, /\.editor-group\{/);
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.ok((app.match(/editor-group/g) || []).length >= 4, "grupos nas abas de personalização");
});

test("versão V21.20.1 nos arquivos principais", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(pkg.version, "21.20.1");
  assert.match(fs.readFileSync(new URL("../VERSION.txt", import.meta.url), "utf8"), /V21\.20\.1/);
  assert.match(fs.readFileSync(new URL("../index.html", import.meta.url), "utf8"), /V21\.20\.1/);
});

// Envio de agendamento ponta a ponta local + health na nova versão
let server, base, dataDir, supaMock, rpcPayload;
test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-1411-"));
  const platform = {
    id: "pet1", name: "Campo Verde Agro Pet", type: "pet", level: "professional",
    whatsapp: "48999999999", phone: "48999999999",
    items: [{ cat: "Pets", name: "Ração", price: "99,90", desc: "", img: "", active: true, trackStock: true, stock: 3 }],
  };
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify({
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform],
    publishedSites: [{ id: "pet1", platform, html: "<!doctype html><html></html>" }],
  }));
  // Mock local da RPC do Supabase usada pelo intake de agendamento/reserva
  supaMock = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => body += c);
    req.on("end", () => {
      if (req.url.includes("/rest/v1/rpc/radar_create_reservation")) {
        rpcPayload = JSON.parse(body || "{}");
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true, reservation: { id: "res-teste-1", siteId: rpcPayload.p_site_id, name: rpcPayload.p_customer_name, date: rpcPayload.p_slot_date, time: rpcPayload.p_slot_time, people: rpcPayload.p_people, status: "confirmed" } }));
      } else { res.writeHead(201, { "Content-Type": "application/json" }); res.end("[]"); }
    });
  });
  await new Promise((r) => supaMock.listen(0, "127.0.0.1", r));
  const port = 18950 + Math.floor(Math.random() * 100);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development", SUPABASE_URL: `http://127.0.0.1:${supaMock.address().port}`, SUPABASE_SERVICE_ROLE_KEY: "chave-teste" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});
test.after(() => {
  server?.kill();
  supaMock?.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

test("health V21.20.1 e agendamento enviado pela aba é registrado", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.1");
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const r = await fetch(`${base}/api/intake/reservations`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      siteId: "pet1", name: "Maria Silva", contact: "48988887777", email: "",
      date: tomorrow, time: "09:00", service: "Banho e tosa", professional: "Ana",
      birthday: "", notes: "Pet dócil", kind: "booking",
    }),
  });
  const data = await r.json();
  assert.equal(r.status, 201, JSON.stringify(data));
  assert.equal(rpcPayload.p_customer_name, "Maria Silva");
  assert.equal(rpcPayload.p_slot_time, "09:00");
  assert.ok(data.ok || data.id || data.reservation, "agendamento registrado");
});

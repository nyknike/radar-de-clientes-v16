import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

// Regressão V21.13.2: o HTML do site gerado tinha um fechamento de script
// escapado (<\/script>), então o navegador juntava os dois scripts do site
// (reservas + carrinho) em um só, com erro de sintaxe, e nenhum funcionava.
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

test("site gerado tem scripts fechados e sintaticamente válidos (carrinho/pedidos)", async () => {
  const { fullDoc, norm } = loadApp();
  await new Promise((r) => setTimeout(r, 50));
  const project = norm({
    id: "teste1", name: "Pizzaria Teste", type: "pizza", level: "professional",
    whatsapp: "48999999999", phone: "48999999999",
    items: [{ cat: "Pizzas", name: "Pizza Calabresa", price: "49,90", desc: "Molho e calabresa", img: "", active: true, trackStock: true, stock: 5 }],
  });
  const html = fullDoc(project);
  assert.equal(html.includes("<\\/script>"), false, "fechamento de script escapado no HTML gerado");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 3, "esperados os scripts de reservas, do carrinho e de visita agregada");
  assert.match(scripts[2], /\/api\/public\/site-visit/, "visita agregada sem cookie no site gerado");
  assert.equal(scripts[2].includes("document.cookie"), false);
  for (const script of scripts) new vm.Script(script); // lança se houver erro de sintaxe
  assert.match(scripts[1], /data-cart-add/);
  assert.match(scripts[1], /\/api\/intake\/orders/);
  // Preço brasileiro "49,90" não pode virar NaN no carrinho.
  assert.match(scripts[1], /function num\(/);
  assert.match(html, /data-price="49,90"/);
  // V21.14.0: carrinho envia clientRequestId estável por tentativa.
  assert.match(scripts[1], /clientRequestId/);
  assert.match(scripts[1], /newRequestId/);
});

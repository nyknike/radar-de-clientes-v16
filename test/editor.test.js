import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import {
  orderedSections, moveItem, toggleSection, normalizeGallery,
  moveGalleryImage, removeGalleryImage, makeHistorySnapshot,
  pushHistory, restoreHistorySnapshot, sanitizeAiPatch,
} from "../lib/editor.js";

// V21.17.0 — Editor de sites avançado: seções ordenáveis/ligáveis, cores e
// fontes (incl. fonte de títulos) no site gerado, galeria, prévia
// celular/computador, salvamento automático, histórico com restaurar e
// personalização com IA por allowlist (sem HTML/JS/chaves do modelo).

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
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, state: { sales: [], platforms: [], clientData: {} } }) }),
    alert() {}, confirm: () => true, prompt: () => "x",
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.fetch = sandbox.fetch;
  sandbox.window.addEventListener = () => {};
  vm.createContext(sandbox);
  const code = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8")
    + "\n;globalThis.__test = { fullDoc, norm, siteCSS };";
  vm.runInContext(code, sandbox, { filename: "app.js" });
  return sandbox.__test;
}

test("unidade: seções ordenadas, ligar/desligar e mover", () => {
  const ordered = orderedSections([{ k: "gallery", on: true }, { k: "items", on: true }, { k: "gallery", on: false }, { k: "desconhecida", on: true }]);
  assert.equal(ordered[0].k, "gallery");
  assert.equal(ordered[1].k, "items");
  assert.equal(ordered.length, 9);
  assert.equal(ordered.find(s => s.k === "about").on, false, "seção ausente entra desligada no fim");
  const toggled = toggleSection(ordered, "gallery", false);
  assert.equal(toggled.find(s => s.k === "gallery").on, false);
  assert.deepEqual(moveItem(["a", "b", "c"], 1, "up"), ["b", "a", "c"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 0, "up"), ["a", "b", "c"]);
  assert.deepEqual(moveItem(["a", "b", "c"], 2, "down"), ["a", "b", "c"]);
});

test("unidade: galeria adicionar/remover/reordenar com limite", () => {
  assert.deepEqual(normalizeGallery(["a.jpg", "", "b.jpg", 42]), ["a.jpg", "b.jpg"]);
  assert.equal(normalizeGallery(Array.from({ length: 20 }, (_, i) => i + ".jpg")).length, 12);
  assert.deepEqual(moveGalleryImage(["a", "b", "c"], 2, "up"), ["a", "c", "b"]);
  assert.deepEqual(removeGalleryImage(["a", "b", "c"], 1), ["a", "c"]);
  assert.deepEqual(removeGalleryImage(["a"], 5), ["a"]);
});

test("unidade: histórico limitado e restaurar versão anterior", () => {
  let history = [];
  for (let i = 0; i < 15; i++) {
    history = pushHistory(history, makeHistorySnapshot({ id: "s1", name: "Loja", title: "Versão " + i, history: [{ lixo: true }] }, "Alteração " + i, new Date(1700000000000 + i * 1000)));
  }
  assert.equal(history.length, 10, "no máximo 10 snapshots");
  assert.equal(history[0].project.title, "Versão 5", "mais antigos descartados");
  assert.equal(history[0].project.history, undefined, "snapshot não carrega o próprio histórico");
  const restored = restoreHistorySnapshot(history, history[3].id);
  assert.equal(restored.title, "Versão 8");
  assert.equal(restoreHistorySnapshot(history, "inexistente"), null);
  // Limite de tamanho: snapshots grandes descartam os antigos.
  let big = [];
  for (let i = 0; i < 5; i++) big = pushHistory(big, makeHistorySnapshot({ id: "s1", blob: "x".repeat(400000), n: i }, "Grande " + i), { limit: 10, maxBytes: 1000000 });
  assert.ok(JSON.stringify(big).length <= 1000000 || big.length === 1);
  assert.equal(big[big.length - 1].project.n, 4);
});

test("unidade: patch da IA só aceita allowlist validada", () => {
  const patch = sanitizeAiPatch({
    title: "Novo título", c1: "#112233", backgroundColor: "azul", font: "Georgia",
    headingFont: "Impact", titleColor: "#ffffff", heroTextAlign: "center",
    headingSize: 999, bannerPositionX: 20,
    sections: [{ k: "gallery", on: true }, { k: "items", on: false }, { k: "hack", on: true }],
    html: "<script>alert(1)</script>", apiKey: "segredo", onclick: "x()",
    items: [{ cat: "Pratos", name: "Massa", price: "999,00", desc: "Nova desc" }],
  }, [{ name: "Massa", price: "49,90", img: "foto.jpg" }]);
  assert.equal(patch.title, "Novo título");
  assert.equal(patch.c1, "#112233");
  assert.equal(patch.backgroundColor, undefined, "cor inválida descartada");
  assert.equal(patch.headingFont, "Impact");
  assert.equal(patch.headingSize, undefined, "tamanho fora da faixa descartado");
  assert.equal(patch.bannerPositionX, 20);
  assert.equal(patch.sections[0].k, "gallery");
  assert.equal(patch.sections.find(s => s.k === "items").on, false);
  assert.equal(patch.html, undefined);
  assert.equal(patch.apiKey, undefined);
  assert.equal(patch.onclick, undefined);
  assert.equal(patch.items[0].img, "foto.jpg", "imagem atual preservada");
  assert.deepEqual(sanitizeAiPatch(null), {});
  assert.deepEqual(sanitizeAiPatch({ font: "Fonte; background:url(x)" }), {});
});

test("site gerado: cores, fonte de títulos, ordem e presença das seções", async () => {
  const { fullDoc, norm, siteCSS } = loadApp();
  await new Promise(r => setTimeout(r, 30));
  const project = norm({
    id: "rest1", name: "Cantina Teste", type: "restaurant", level: "complete",
    whatsapp: "48999999999", phone: "48999999999",
    title: "Cantina Teste", description: "Massas artesanais", aboutText: "Desde 2010",
    c1: "#aa1122", c2: "#223344", backgroundColor: "#101820", textColor: "#f5f5f5",
    font: "Verdana", headingFont: "Georgia", titleColor: "#ffee00",
    gallery: ["https://exemplo.test/1.jpg", "https://exemplo.test/2.jpg"],
    items: [{ cat: "Pratos", name: "Massa", price: "49,90", desc: "", img: "", active: true, trackStock: true, stock: 5 }],
  });
  // Como no editor: cores/fontes escolhidas depois da proposta inicial.
  project.c1 = "#aa1122"; project.c2 = "#223344"; project.font = "Verdana";
  project.sections = [
    { k: "gallery", on: true }, { k: "items", on: true }, { k: "about", on: false },
    { k: "reviews", on: false }, { k: "faq", on: true }, { k: "contact", on: true },
    { k: "offers", on: false }, { k: "team", on: false }, { k: "location", on: true },
  ];
  const html = fullDoc(project);
  const css = siteCSS(project);
  assert.match(css, /--c1:#aa1122/);
  assert.match(css, /background:#101820/);
  assert.match(css, /\.hero h1\{font-family:Georgia/);
  assert.match(css, /\.site h2\{font-family:Georgia/);
  assert.match(css, /font-family:Verdana/);
  assert.ok(html.indexOf('id="galeria"') > 0, "galeria presente");
  assert.ok(html.indexOf('id="galeria"') < html.indexOf('id="cardapio"'), "galeria antes do cardápio, na ordem escolhida");
  assert.equal(html.includes('id="sobre"'), false, "seção desligada não aparece");
  assert.equal(html.includes('id="avaliacoes"'), false, "avaliações desligadas não aparecem");
  assert.ok(html.includes("R$ 49,90"), "preço brasileiro preservado");
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  for (const s of scripts) new vm.Script(s);
});

test("editor: autosave, histórico, prévia e galeria no app/painel (estrutural)", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const index = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(index, /id="autosaveStatus"/);
  assert.match(app, /function scheduleAutosave\(\)/);
  assert.match(app, /function autosaveEditor\(\)/);
  assert.match(app, /Salvo automaticamente/);
  assert.match(app, /function tabHistorico\(\)/);
  assert.match(app, /restore-history/);
  assert.match(app, /Antes da edição com IA/);
  assert.match(app, /data-section-toggle/);
  assert.match(app, /headingFont/);
  assert.match(app, /Celular \(390px\)/);
  assert.match(app, /Computador \(largura total\)/);
  assert.match(server, /sanitizeAiPatch\(parsed,safeProject\.items\)/);
  // Rolagem do editor no celular continua garantida (V21.14.1).
  const css = fs.readFileSync(new URL("../style.css", import.meta.url), "utf8");
  const fix = css.indexOf("V21.14.1 — rolagem do editor");
  assert.ok(fix > 0 && /#edBody\{[^}]*overflow-y:auto/.test(css.slice(fix)));
});

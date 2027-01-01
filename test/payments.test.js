import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { parseCredentialsKey, encryptSecret, decryptSecret, verifyWebhookSignature, signWebhookForTest, mapMercadoPagoStatus, buildExternalReference, parseExternalReference } from "../lib/payments.js";

// V21.15.0 — Pagamentos Mercado Pago por restaurante, com mock local da API
// do MP (sem rede nem credenciais reais). O dinheiro cai na conta do
// restaurante: cada site usa o próprio token.
const SECRET = "segredo-teste-151";
const MP_TOKEN = "TEST-token-do-restaurante-1234567890";
const WEBHOOK_SECRET = "segredo-webhook-do-restaurante";
const CREDENTIALS_KEY = "0123456789abcdef".repeat(4);
let server, base, dataDir, mpMock, mpBase;
const mpPayments = new Map();
const mpRequests = [];
let mpNextId = 9000;

function platform(id, stock) {
  return {
    id, name: "Pizzaria Teste", type: "pizza", level: "professional",
    whatsapp: "48999999999", phone: "48999999999",
    items: [{ cat: "Pizzas", name: "Pizza Calabresa", price: "49,90", desc: "", img: "", active: true, trackStock: true, stock }],
  };
}
async function startRadar(envExtra, state) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-151-"));
  fs.writeFileSync(path.join(dir, "radar-state.json"), JSON.stringify(state));
  const port = 19100 + Math.floor(Math.random() * 300);
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development", ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", PUBLIC_BASE_URL: "http://radar.test", ...envExtra },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${url}/api/health`); if (r.ok) return { proc, url, dir }; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
}

test.before(async () => {
  mpMock = http.createServer((req, res) => {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => {
      const json = body ? JSON.parse(body) : {};
      mpRequests.push({ method: req.method, url: req.url, auth: req.headers.authorization || "", idempotency: req.headers["x-idempotency-key"] || null, body: json });
      const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
      if (req.headers.authorization !== `Bearer ${MP_TOKEN}`) return send(401, { message: "invalid token" });
      if (req.method === "GET" && req.url === "/users/me") return send(200, { id: 777, nickname: "PIZZARIA", email: "dono@pizzaria.test" });
      if (req.method === "POST" && req.url === "/v1/payments") {
        const id = String(++mpNextId);
        const payment = { id, status: "pending", status_detail: "pending_waiting_payment", transaction_amount: json.transaction_amount, external_reference: json.external_reference, payment_method_id: json.payment_method_id, date_of_expiration: json.date_of_expiration };
        mpPayments.set(id, payment);
        return send(201, { ...payment, point_of_interaction: { transaction_data: { qr_code: "000201pixcopiaecola", qr_code_base64: "aGVsbG8=", ticket_url: "https://mp.test/ticket/" + id } } });
      }
      if (req.method === "POST" && req.url === "/checkout/preferences") {
        return send(201, { id: "pref-" + (++mpNextId), init_point: "https://mp.test/checkout/" + mpNextId, sandbox_init_point: "https://mp.test/sandbox/" + mpNextId });
      }
      const get = /^\/v1\/payments\/(.+)$/.exec(req.url);
      if (req.method === "GET" && get) {
        const payment = mpPayments.get(decodeURIComponent(get[1]));
        return payment ? send(200, payment) : send(404, { message: "not found" });
      }
      return send(404, { message: "mock sem rota" });
    });
  });
  await new Promise(r => mpMock.listen(0, "127.0.0.1", r));
  mpBase = `http://127.0.0.1:${mpMock.address().port}`;
  const state = {
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform("site1", 5), platform("site2", 5)],
    publishedSites: [
      { id: "site1", platform: platform("site1", 5), html: "<!doctype html><html></html>" },
      { id: "site2", platform: platform("site2", 5), html: "<!doctype html><html></html>" },
    ],
  };
  const started = await startRadar({ PAYMENT_CREDENTIALS_KEY: CREDENTIALS_KEY, MP_API_BASE_URL: mpBase }, state);
  server = started.proc; base = started.url; dataDir = started.dir;
});
test.after(() => {
  server?.kill(); mpMock?.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

const admin = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function order(siteId, quantity, requestId) {
  const r = await fetch(`${base}/api/intake/orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ siteId, clientRequestId: requestId, name: "Cliente", contact: "48988887777", fulfillment: "Retirada no local", items: [{ name: "Pizza Calabresa", cat: "Pizzas", quantity }] }) });
  return { status: r.status, data: await r.json() };
}
async function createPayment(orderId, siteId, method, extra = {}) {
  const r = await fetch(`${base}/api/public/orders/${orderId}/payment`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ siteId, method, payerEmail: "cliente@email.test", ...extra }) });
  return { status: r.status, data: await r.json() };
}
async function webhook(siteId, paymentId, secret = WEBHOOK_SECRET) {
  const ts = "1704908010", requestId = "req-webhook-1";
  const signature = signWebhookForTest({ dataId: paymentId, requestId, ts, secret });
  const r = await fetch(`${base}/api/payment/webhook?siteId=${siteId}&data.id=${paymentId}&type=payment`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-signature": signature, "x-request-id": requestId },
    body: JSON.stringify({ type: "payment", action: "payment.updated", data: { id: paymentId } }),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function inbox(siteId) {
  const r = await fetch(`${base}/api/admin/inbox?siteId=${siteId}`, { headers: admin });
  assert.equal(r.status, 200);
  return r.json();
}
const findOrder = async (siteId, id) => (await inbox(siteId)).orders.find(x => x.id === id);

test("unidade: criptografia, assinatura, status e referência externa", () => {
  const key = parseCredentialsKey(CREDENTIALS_KEY);
  assert.equal(key.length, 32);
  assert.equal(parseCredentialsKey("curta"), null);
  assert.equal(parseCredentialsKey(""), null);
  const enc = encryptSecret(MP_TOKEN, key, "site1:accessToken");
  assert.ok(!enc.includes(MP_TOKEN));
  assert.equal(decryptSecret(enc, key, "site1:accessToken"), MP_TOKEN);
  assert.throws(() => decryptSecret(enc, key, "outro-site:accessToken"));
  const sig = signWebhookForTest({ dataId: "123", requestId: "r1", ts: "999", secret: WEBHOOK_SECRET });
  assert.equal(verifyWebhookSignature({ signatureHeader: sig, requestId: "r1", dataId: "123", secret: WEBHOOK_SECRET }), true);
  assert.equal(verifyWebhookSignature({ signatureHeader: sig, requestId: "r1", dataId: "124", secret: WEBHOOK_SECRET }), false);
  assert.equal(mapMercadoPagoStatus("approved"), "approved");
  assert.equal(mapMercadoPagoStatus("charged_back"), "refunded");
  assert.equal(mapMercadoPagoStatus("pending", "", new Date(Date.now() - 1000).toISOString()), "expired");
  assert.deepEqual(parseExternalReference(buildExternalReference("site1", "pedido-1")), { siteId: "site1", orderId: "pedido-1" });
});

test("health V21.20.6, site sem MP mantém fluxo manual e não cria pagamento", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.6");
  assert.equal(health.payments.enabled, true);
  assert.equal(health.integrations.payment, "mercadopago-per-site");
  const options = await (await fetch(`${base}/api/public/payment-options?siteId=site2`)).json();
  assert.equal(options.payment.available, false);
  const manual = await order("site2", 1, "req-manual-1");
  assert.equal(manual.status, 201);
  assert.equal(manual.data.total, 49.9);
  assert.equal(manual.data.payment.available, false);
  const pay = await createPayment(manual.data.id, "site2", "pix");
  assert.equal(pay.status, 503);
  globalThis.__manualOrder = manual.data.id;
});

test("conectar conta do restaurante: token validado, criptografado e nunca exposto", async () => {
  const r = await fetch(`${base}/api/admin/payment-config`, { method: "PUT", headers: admin, body: JSON.stringify({ siteId: "site1", accessToken: MP_TOKEN, webhookSecret: WEBHOOK_SECRET }) });
  const data = await r.json();
  assert.equal(r.status, 200);
  assert.equal(data.config.connected, true);
  assert.equal(data.config.environment, "test");
  assert.equal(data.config.collectorId, "777");
  assert.ok(!JSON.stringify(data).includes(MP_TOKEN));
  assert.ok(!JSON.stringify(data).includes(WEBHOOK_SECRET));
  assert.match(data.webhookUrl, /\/api\/payment\/webhook\?siteId=site1$/);
  const onDisk = fs.readFileSync(path.join(dataDir, "radar-state.json"), "utf8");
  assert.ok(!onDisk.includes(MP_TOKEN), "token não pode ficar em texto puro no estado");
  assert.ok(!onDisk.includes(WEBHOOK_SECRET), "segredo não pode ficar em texto puro no estado");
  const state = await (await fetch(`${base}/api/state`, { headers: admin })).json();
  assert.ok(!JSON.stringify(state).includes("accessTokenEnc"), "estado administrativo não expõe nem o texto cifrado");
  const site = await (await fetch(`${base}/api/site/site1`)).json();
  assert.ok(!JSON.stringify(site).toLowerCase().includes("accesstoken"));
  const options = await (await fetch(`${base}/api/public/payment-options?siteId=site1`)).json();
  assert.deepEqual(options.payment.methods, ["pix", "card"]);
});

test("Pix: total do servidor (preço adulterado ignorado), token do site e idempotência", async () => {
  const created = await order("site1", 2, "req-pix-1");
  assert.equal(created.status, 201);
  assert.equal(created.data.total, 99.8, "2 x 49,90 sem NaN");
  globalThis.__pixOrder = created.data.id;
  const before = mpRequests.filter(x => x.url === "/v1/payments").length;
  const pay = await createPayment(created.data.id, "site1", "pix", { amount: 0.01, total: 0.01 });
  assert.equal(pay.status, 201);
  assert.equal(pay.data.amount, 99.8);
  assert.ok(pay.data.qrCode);
  assert.ok(pay.data.qrCodeBase64);
  const sent = mpRequests.filter(x => x.url === "/v1/payments").at(-1);
  assert.equal(sent.auth, `Bearer ${MP_TOKEN}`, "usa o token do restaurante");
  assert.equal(sent.body.transaction_amount, 99.8);
  assert.equal(sent.body.payment_method_id, "pix");
  assert.ok(sent.idempotency, "X-Idempotency-Key presente");
  assert.equal(parseExternalReference(sent.body.external_reference).orderId, created.data.id);
  const again = await createPayment(created.data.id, "site1", "pix");
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.transactionId, pay.data.transactionId);
  assert.equal(mpRequests.filter(x => x.url === "/v1/payments").length, before + 1, "não cria cobrança duplicada");
  globalThis.__pixPaymentId = [...mpPayments.keys()].at(-1);
  const box = await inbox("site1");
  assert.equal(box.stock[0].stock, 3, "reserva de estoque ao receber (5 -> 3)");
});

test("webhook com assinatura adulterada é rejeitado e nada muda", async () => {
  const bad = await webhook("site1", globalThis.__pixPaymentId, "segredo-errado");
  assert.equal(bad.status, 401);
  const orderNow = await findOrder("site1", globalThis.__pixOrder);
  assert.equal(orderNow.status, "received");
  assert.equal(orderNow.paymentStatus, "pending");
});

test("webhook válido aprova, aceita o pedido e baixa o estoque uma única vez", async () => {
  const pending = await webhook("site1", globalThis.__pixPaymentId);
  assert.equal(pending.status, 200);
  assert.equal(pending.data.paymentStatus, "pending");
  mpPayments.get(globalThis.__pixPaymentId).status = "approved";
  const approved = await webhook("site1", globalThis.__pixPaymentId);
  assert.equal(approved.status, 200);
  assert.equal(approved.data.paymentStatus, "approved");
  const orderNow = await findOrder("site1", globalThis.__pixOrder);
  assert.equal(orderNow.status, "accepted");
  assert.equal(orderNow.paymentStatus, "approved");
  const box = await inbox("site1");
  assert.equal(box.stock[0].stock, 3, "baixa consolidada sem baixar de novo");
  assert.equal(box.inventoryMovements.filter(m => m.type === "confirm" && m.orderId === orderNow.id).length, 1);
  const duplicate = await webhook("site1", globalThis.__pixPaymentId);
  assert.equal(duplicate.status, 200);
  const box2 = await inbox("site1");
  assert.equal(box2.stock[0].stock, 3);
  assert.equal(box2.inventoryMovements.filter(m => m.type === "confirm" && m.orderId === orderNow.id).length, 1, "webhook duplicado não baixa de novo");
  assert.equal(box2.paymentTransactions.filter(x => x.orderId === orderNow.id).length, 1, "transação não duplica");
});

test("cartão via Checkout Pro confirma pelo mesmo webhook", async () => {
  const created = await order("site1", 1, "req-card-1");
  assert.equal(created.status, 201);
  const pay = await createPayment(created.data.id, "site1", "card");
  assert.equal(pay.status, 201);
  assert.match(pay.data.checkoutUrl, /^https:\/\/mp\.test\/sandbox\//, 'conta de teste vai ao sandbox (V21.20.5)');
  const preference = mpRequests.filter(x => x.url === "/checkout/preferences").at(-1);
  assert.equal(preference.body.items[0].unit_price, 49.9);
  const paymentId = String(++mpNextId);
  mpPayments.set(paymentId, { id: paymentId, status: "approved", status_detail: "accredited", transaction_amount: 49.9, external_reference: preference.body.external_reference, payment_method_id: "visa" });
  const hook = await webhook("site1", paymentId);
  assert.equal(hook.data.paymentStatus, "approved");
  const orderNow = await findOrder("site1", created.data.id);
  assert.equal(orderNow.status, "accepted");
  assert.equal(orderNow.paymentMethod, "card");
});

test("pagamento rejeitado cancela o pedido e devolve a reserva uma única vez", async () => {
  const stockBefore = (await inbox("site1")).stock[0].stock;
  const created = await order("site1", 1, "req-rejected-1");
  assert.equal((await inbox("site1")).stock[0].stock, stockBefore - 1);
  const pay = await createPayment(created.data.id, "site1", "pix");
  assert.equal(pay.status, 201);
  const paymentId = [...mpPayments.keys()].at(-1);
  mpPayments.get(paymentId).status = "rejected";
  const hook = await webhook("site1", paymentId);
  assert.equal(hook.data.paymentStatus, "rejected");
  const orderNow = await findOrder("site1", created.data.id);
  assert.equal(orderNow.status, "cancelled");
  assert.equal((await inbox("site1")).stock[0].stock, stockBefore, "reserva devolvida");
  await webhook("site1", paymentId);
  assert.equal((await inbox("site1")).stock[0].stock, stockBefore, "duplicado não devolve de novo");
});

test("Pix expirado libera a reserva e o histórico fica registrado sem segredos", async () => {
  const stockBefore = (await inbox("site1")).stock[0].stock;
  const created = await order("site1", 1, "req-expired-1");
  const pay = await createPayment(created.data.id, "site1", "pix");
  assert.equal(pay.status, 201);
  const paymentId = [...mpPayments.keys()].at(-1);
  mpPayments.get(paymentId).date_of_expiration = new Date(Date.now() - 60000).toISOString();
  const hook = await webhook("site1", paymentId);
  assert.equal(hook.data.paymentStatus, "expired");
  assert.equal((await findOrder("site1", created.data.id)).status, "cancelled");
  assert.equal((await inbox("site1")).stock[0].stock, stockBefore);
  const tx = await (await fetch(`${base}/api/admin/payment-transactions?siteId=site1`, { headers: admin })).json();
  assert.ok(tx.paymentTransactions.length >= 4);
  assert.ok(tx.paymentTransactions.every(x => x.siteId === "site1" && x.amount > 0 && x.status));
  assert.ok(!JSON.stringify(tx).includes(MP_TOKEN));
  assert.ok(!JSON.stringify(tx).includes(WEBHOOK_SECRET));
});

test("sem PAYMENT_CREDENTIALS_KEY nenhum token é salvo", async () => {
  const state = { sales: [], events: [], reservations: [], orders: [], clientData: {}, platforms: [platform("site9", 5)], publishedSites: [{ id: "site9", platform: platform("site9", 5), html: "<!doctype html>" }] };
  const started = await startRadar({ PAYMENT_CREDENTIALS_KEY: "", MP_API_BASE_URL: mpBase }, state);
  try {
    const health = await (await fetch(`${started.url}/api/health`)).json();
    assert.equal(health.payments.enabled, false);
    const r = await fetch(`${started.url}/api/admin/payment-config`, { method: "PUT", headers: admin, body: JSON.stringify({ siteId: "site9", accessToken: MP_TOKEN, webhookSecret: WEBHOOK_SECRET }) });
    assert.equal(r.status, 503);
    const onDisk = fs.readFileSync(path.join(started.dir, "radar-state.json"), "utf8");
    assert.ok(!onDisk.includes(MP_TOKEN));
  } finally {
    started.proc.kill();
    fs.rmSync(started.dir, { recursive: true, force: true });
  }
});

test("site gerado tem Pix/cartão no carrinho e scripts válidos", () => {
  const makeEl = () => {
    const el = { style: {}, dataset: {}, children: [], classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, querySelector: () => makeEl(), querySelectorAll: () => [], closest: () => null, appendChild() {}, remove() {}, setAttribute() {}, getAttribute: () => null, click() {}, close() {}, showModal() {}, innerHTML: "", textContent: "", value: "", hidden: false, disabled: false };
    return new Proxy(el, { get: (t, k) => (k in t ? t[k] : () => makeEl()), set: (t, k, v) => { t[k] = v; return true; } });
  };
  const store = new Map();
  const sandbox = {
    console, setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, Headers, Request, Blob, FormData,
    crypto: globalThis.crypto,
    localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k), key: i => [...store.keys()][i] ?? null, get length() { return store.size; } },
    Storage: class { setItem() {} },
    location: { search: "", pathname: "/", origin: "http://localhost", href: "http://localhost/" },
    navigator: { geolocation: { getCurrentPosition() {} } },
    document: { getElementById: () => makeEl(), querySelector: () => makeEl(), querySelectorAll: () => [], createElement: () => makeEl(), addEventListener() {}, body: makeEl(), documentElement: makeEl() },
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, state: { sales: [], platforms: [], clientData: {} } }) }),
    alert() {}, confirm: () => true, prompt: () => "x",
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox; sandbox.window.fetch = sandbox.fetch; sandbox.window.addEventListener = () => {};
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(new URL("../app.js", import.meta.url), "utf8") + "\n;globalThis.__test = { fullDoc, norm };", sandbox, { filename: "app.js" });
  const html = sandbox.__test.fullDoc(sandbox.__test.norm({ ...platform("site1", 5), title: "Pizzaria Teste", description: "Pizza boa", sections: [{ k: "items", on: true }], gallery: [], reviews: [], designImages: [] }));
  assert.match(html, /id="cartPayOptions"/);
  assert.match(html, /Pix \(QR Code na hora\)/);
  assert.match(html, /Cartão \(Mercado Pago\)/);
  assert.match(html, /payment-options/);
  assert.match(html, /cartPixCopy/);
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  assert.ok(scripts.length >= 2);
  for (const code of scripts) new vm.Script(code);
});

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

// V21.14.0 — integração HTTP local: idempotência, compras simultâneas,
// confirmação, cancelamento/devolução única, histórico e payload antigo.
const SECRET = "segredo-teste-141";
let server, base, dataDir;

function platform(id, stock) {
  return {
    id, name: "Pizzaria Teste", type: "pizza", level: "professional",
    whatsapp: "48999999999", phone: "48999999999",
    items: [{ cat: "Pizzas", name: "Pizza Calabresa", price: "49,90", desc: "", img: "", active: true, trackStock: true, stock }],
  };
}

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-141-"));
  const state = {
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform("site1", 5), platform("site2", 2)],
    publishedSites: [
      { id: "site1", platform: platform("site1", 5), html: "<!doctype html><html></html>" },
      { id: "site2", platform: platform("site2", 2), html: "<!doctype html><html></html>" },
    ],
  };
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify(state));
  const port = 18700 + Math.floor(Math.random() * 200);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development", ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});

test.after(() => {
  server?.kill();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

async function order(body) {
  const r = await fetch(`${base}/api/intake/orders`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, data: await r.json() };
}
async function movements(siteId) {
  const r = await fetch(`${base}/api/admin/inventory-movements?siteId=${siteId}`, { headers: { Authorization: `Bearer ${SECRET}` } });
  assert.equal(r.status, 200);
  return r.json();
}
async function patchOrder(id, siteId, status) {
  const r = await fetch(`${base}/api/admin/orders/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` }, body: JSON.stringify({ siteId, status }) });
  return { status: r.status, data: await r.json() };
}
const item = quantity => [{ name: "Pizza Calabresa", cat: "Pizzas", quantity }];

test("pedido duplicado (mesmo clientRequestId) não cria outro nem baixa 2x", async () => {
  const body = { siteId: "site1", clientRequestId: "req-duplicado-1", name: "Cliente", contact: "48988887777", fulfillment: "Retirada no local", items: item(2) };
  const first = await order(body);
  assert.equal(first.status, 201);
  assert.equal(first.data.total, 99.8);
  const again = await order(body);
  assert.equal(again.status, 200);
  assert.equal(again.data.duplicate, true);
  assert.equal(again.data.id, first.data.id);
  const inv = await movements("site1");
  assert.equal(inv.stock[0].stock, 3, "estoque baixou uma vez só (5 -> 3)");
  assert.equal(inv.inventoryMovements.filter(m => m.type === "reserve").length, 1);
  globalThis.__order1 = first.data.id;
});

test("payload antigo sem clientRequestId continua funcionando", async () => {
  const r = await order({ siteId: "site1", name: "Cliente Antigo", contact: "48977776666", fulfillment: "Retirada no local", items: item(1) });
  assert.equal(r.status, 201);
  const inv = await movements("site1");
  assert.equal(inv.stock[0].stock, 2);
  globalThis.__order2 = r.data.id;
});

test("compras simultâneas não vendem além do estoque", async () => {
  const attempts = await Promise.all([0, 1, 2, 3, 4].map(i =>
    order({ siteId: "site2", clientRequestId: `req-simultaneo-${i}`, name: `Cliente ${i}`, contact: "48966665555", fulfillment: "Retirada no local", items: item(1) })));
  assert.equal(attempts.filter(x => x.status === 201).length, 2, "só os 2 que cabem no estoque passam");
  assert.equal(attempts.filter(x => x.status === 409).length, 3);
  const inv = await movements("site2");
  assert.equal(inv.stock[0].stock, 0);
  assert.equal(inv.inventoryMovements.filter(m => m.type === "reserve").length, 2);
});

test("confirmação consolida a baixa e cancelamento devolve uma única vez", async () => {
  const accepted = await patchOrder(globalThis.__order2, "site1", "accepted");
  assert.equal(accepted.status, 200);
  assert.equal(accepted.data.order.stockState, "confirmed");
  let inv = await movements("site1");
  assert.equal(inv.stock[0].stock, 2, "confirmar não baixa de novo");
  assert.equal(inv.inventoryMovements.filter(m => m.type === "confirm").length, 1);

  const cancelled = await patchOrder(globalThis.__order1, "site1", "cancelled");
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.data.order.stockState, "returned");
  inv = await movements("site1");
  assert.equal(inv.stock[0].stock, 4, "cancelar devolveu as 2 unidades (2 -> 4)");
  assert.equal(inv.inventoryMovements.filter(m => m.type === "return").length, 1);

  const cancelledAgain = await patchOrder(globalThis.__order1, "site1", "cancelled");
  assert.equal(cancelledAgain.status, 200);
  inv = await movements("site1");
  assert.equal(inv.stock[0].stock, 4, "segundo cancelamento não devolve de novo");
  assert.equal(inv.inventoryMovements.filter(m => m.type === "return").length, 1);

  const reopen = await patchOrder(globalThis.__order1, "site1", "accepted");
  assert.equal(reopen.status, 409, "pedido cancelado não reabre");
});

test("histórico registra reserva, confirmação e devolução com antes/depois", async () => {
  const inv = await movements("site1");
  const types = inv.inventoryMovements.map(m => m.type);
  assert.ok(types.includes("reserve") && types.includes("confirm") && types.includes("return"));
  const reserve = inv.inventoryMovements.find(m => m.type === "reserve" && m.orderId === globalThis.__order1);
  assert.equal(reserve.delta, -2);
  assert.equal(reserve.before, 5);
  assert.equal(reserve.after, 3);
  const ret = inv.inventoryMovements.find(m => m.type === "return");
  assert.equal(ret.delta, 2);
  assert.equal(ret.after - ret.before, 2);
});

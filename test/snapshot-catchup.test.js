import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { snapshotHealth, RADAR_VERSION } from "../lib/backup.js";
import { validateMenuOrder } from "../lib/order-utils.js";
import { todayLocal } from "../lib/reports.js";

// V21.20.5 — Snapshot catch-up ao acordar, health honesto e backoff.
// Sem rede externa: servidor local, snapshots em arquivos locais.
const SECRET = "segredo-teste-204";

test("snapshotHealth: idade, atraso >24h, nunca feito e export >7 dias", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  assert.equal(RADAR_VERSION, "V21.20.7");
  const fresh = snapshotHealth({ lastSnapshotAt: "2027-01-01T06:00:00.000Z", lastExportAt: "2026-12-30T12:00:00.000Z" }, now);
  assert.equal(fresh.snapshotAgeHours, 6);
  assert.equal(fresh.snapshotStale, false);
  assert.equal(fresh.exportAgeDays, 2);
  assert.equal(fresh.exportStale, false);
  const stale = snapshotHealth({ lastSnapshotAt: "2026-12-29T00:44:00.000Z", lastExportAt: null }, now);
  assert.ok(stale.snapshotAgeHours > 24);
  assert.equal(stale.snapshotStale, true);
  assert.equal(stale.exportAgeDays, null);
  assert.equal(stale.exportStale, true);
  const never = snapshotHealth({}, now);
  assert.equal(never.snapshotAgeHours, null);
  assert.equal(never.snapshotStale, true);
  assert.equal(snapshotHealth({ lastSnapshotAt: "lixo" }, now).snapshotStale, true);
});

test("preço brasileiro 49,90 continua válido e estoque insuficiente é recusado", () => {
  const menu = [{ cat: "Pratos", name: "Massa", price: "49,90", active: true, trackStock: true, stock: 5 }];
  const ok = validateMenuOrder(menu, [{ name: "Massa", cat: "Pratos", quantity: 2 }]);
  assert.equal(ok.ok, true);
  assert.equal(ok.items[0].record.unitPrice, 49.9);
  assert.equal(ok.items[0].record.unitPrice * ok.items[0].record.quantity, 99.8);
  const noStock = validateMenuOrder(menu, [{ name: "Massa", cat: "Pratos", quantity: 6 }]);
  assert.equal(noStock.ok, false);
  assert.match(noStock.error, /Estoque insuficiente/);
});

const seedState = (backupMeta) => {
  const platform = { id: "site1", name: "Cantina Teste", type: "restaurant", whatsapp: "48999999999", items: [
    { cat: "Pratos", name: "Massa", price: "49,90", active: true, trackStock: true, stock: 5 },
  ] };
  return {
    sales: [], platforms: [platform], publishedSites: [], events: [], reservations: [],
    clientData: {}, leads: [], orders: [], inventoryMovements: [], paymentConfigs: {},
    paymentTransactions: [], bookingSettings: {}, publishing: {}, users: [], sessions: [],
    auditLog: [], siteVisits: {}, authSettings: { legacySecretEnabled: true }, backupMeta,
  };
};

const servers = [];
async function startServer(seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-204-"));
  fs.writeFileSync(path.join(dir, "radar-state.json"), JSON.stringify(seed));
  const port = 22100 + Math.floor(Math.random() * 800); // faixa sem sobreposição com backup-security (20100+)
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    // V21.20.5: nunca vazar Supabase do shell para o servidor de teste.
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development",
      SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "",
      ADMIN_PANEL_SECRET: SECRET, OPENROUTER_API_KEY: "",
      RADAR_BACKUP_DAILY_DELAY_MS: "0", RADAR_SNAPSHOT_REQUEST_CHECK_MS: "0" },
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
async function snapshots(base) {
  const r = await fetch(`${base}/api/admin/backup/snapshots`, { headers: { Authorization: `Bearer ${SECRET}` } });
  const data = await r.json();
  assert.equal(r.status, 200, JSON.stringify(data));
  return data.snapshots;
}
async function waitFor(fn, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise(r => setTimeout(r, 200));
  }
  return null;
}

test("HTTP: catch-up dispara 1x ao acordar, sem duplicar em requisições simultâneas", async () => {
  const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
  // lastDailySnapshotDay = hoje: o diário por calendário NÃO está devido;
  // só a idade (>24h) pode disparar — é o catch-up.
  const srv = await startServer(seedState({
    lastSnapshotAt: threeDaysAgo, lastSnapshotKind: "daily", lastSnapshotStatus: "ok",
    lastDailySnapshotDay: todayLocal(), lastExportAt: null,
  }));
  const healths = await Promise.all(Array.from({ length: 10 }, () => fetch(`${srv.url}/api/health`).then(r => r.json())));
  for (const health of healths) {
    assert.equal(health.version, "V21.20.7");
    assert.equal(typeof health.backup.snapshotStale, "boolean");
    assert.equal(health.backup.exportStale, true);
    assert.equal(JSON.stringify(health).includes("supabase.co"), false, "health sem host do banco");
  }
  const created = await waitFor(async () => {
    const list = await snapshots(srv.url);
    return list.length ? list : null;
  });
  assert.ok(created, "catch-up criou snapshot");
  assert.equal(created.filter(s => s.kind === "catch-up").length, 1, "exatamente um catch-up");
  assert.equal(created.length, 1, "sem duplicar em requisições simultâneas");
  const after = await fetch(`${srv.url}/api/health`).then(r => r.json());
  assert.equal(after.backup.snapshotStale, false);
  assert.ok(after.backup.snapshotAgeHours < 1);
  // Novas requisições não criam outro snapshot (já está em dia).
  await Promise.all(Array.from({ length: 5 }, () => fetch(`${srv.url}/api/health`)));
  await new Promise(r => setTimeout(r, 500));
  assert.equal((await snapshots(srv.url)).length, 1);
});

test("HTTP: erro recente entra em backoff e não tenta em loop a cada requisição", async () => {
  const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
  const attemptAt = new Date().toISOString();
  const srv = await startServer(seedState({
    lastSnapshotAt: threeDaysAgo, lastSnapshotKind: "daily", lastSnapshotStatus: "erro",
    lastSnapshotError: "falha simulada", lastSnapshotAttemptAt: attemptAt,
    lastDailySnapshotDay: todayLocal(), lastExportAt: null,
  }));
  for (let i = 0; i < 5; i++) {
    const health = await fetch(`${srv.url}/api/health`).then(r => r.json());
    assert.equal(health.backup.snapshotStale, true, "health marca o atraso honestamente");
    assert.ok(health.backup.snapshotAgeHours > 24);
  }
  await new Promise(r => setTimeout(r, 700));
  assert.equal((await snapshots(srv.url)).length, 0, "backoff: nenhuma nova tentativa em rajada");
  const status = await fetch(`${srv.url}/api/admin/backup/status`, { headers: { Authorization: `Bearer ${SECRET}` } }).then(r => r.json());
  assert.equal(status.health.snapshotStale, true);
  assert.equal(status.meta.lastSnapshotAttemptAt, attemptAt, "tentativa não se repetiu");
});

test("HTTP: Central mostra alerta de snapshot atrasado (app.js)", async () => {
  const srv = await startServer(seedState({ lastExportAt: null }));
  const appJs = await fetch(`${srv.url}/app.js`).then(r => r.text());
  assert.match(appJs, /Snapshot automático atrasado/);
  assert.match(appJs, /centralBackupAlert/);
});

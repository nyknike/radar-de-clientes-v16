import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import {
  buildBackupPayload, encryptBackupPayload, parseBackup, normalizeRelational,
  relationalChecksum, relationalWarnings, RADAR_VERSION,
} from "../lib/backup.js";

// V21.20.6 — Backup v2 com agenda relacional. Sem rede externa: Supabase
// simulado por mock local (estado, snapshots e as 4 tabelas relacionais).
const SECRET = "segredo-teste-206";
const BACKUP_PASSWORD = "senha-backup-206";
const RES_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "22222222-2222-4222-8222-222222222222";
const MOV_ID = "33333333-3333-4333-8333-333333333333";

const seedState = () => ({
  sales: [], platforms: [{ id: "site1", name: "Cantina Teste", items: [] }],
  publishedSites: [], events: [], reservations: [], clientData: {},
  leads: [{ id: "lead1", name: "Empresa Um", status: "novo" }],
  orders: [], inventoryMovements: [], paymentConfigs: {}, paymentTransactions: [],
  bookingSettings: {}, publishing: {}, users: [], sessions: [], auditLog: [],
  siteVisits: {}, authSettings: { legacySecretEnabled: true }, backupMeta: {},
});
const seedRelational = () => ({
  radar_booking_tables: [{ id: "mesa1", site_id: "site1", label: "Mesa 1", seats: 4, active: true, created_at: "2027-01-01T10:00:00.000Z" }],
  radar_booking_slots: [{ id: 7, site_id: "site1", slot_date: "2027-01-10", slot_time: "19:00:00", mode: "tables", capacity: 0, active: true }],
  radar_reservations: [{ id: RES_ID, site_id: "site1", customer_name: "Ana", contact: "48999999999", email: null, slot_date: "2027-01-10", slot_time: "19:00:00", people: 2, mode: "tables", table_id: "mesa1", notes: null, dietary_restrictions: null, status: "confirmed", cancellation_token: TOKEN, created_at: "2027-01-01T11:00:00.000Z" }],
  radar_inventory_movements: [{ id: MOV_ID, site_id: "site1", item_name: "Massa", cat: "Pratos", movement_type: "reserve", delta: -2, stock_before: 5, stock_after: 3, order_id: "o1", reason: "", created_at: "2027-01-01T11:05:00.000Z" }],
});

test("unidade v2: pacote relacional, checksum, parcial honesto e v1 compatível", () => {
  assert.equal(RADAR_VERSION, "V21.20.6");
  const payload = buildBackupPayload(seedState(), { relational: { status: "complete", capturedAt: "2027-01-01T12:00:00.000Z", tables: seedRelational(), errors: {} } });
  assert.equal(payload.formatVersion, 2);
  assert.equal(payload.counts.relational.radar_reservations, 1);
  const encrypted = encryptBackupPayload(payload, BACKUP_PASSWORD);
  assert.equal(JSON.stringify(encrypted).includes("Ana"), false, "agenda não vaza no arquivo criptografado");
  const opened = parseBackup(JSON.stringify(encrypted), { password: BACKUP_PASSWORD });
  assert.equal(opened.payload.relational.tables.radar_reservations[0].cancellation_token, TOKEN);
  assert.throws(() => parseBackup(encrypted, { password: "senha-errada-206" }), /senha incorreta/);
  const tamperedMeta = { ...encrypted, relational: { ...encrypted.relational, status: "partial" } };
  assert.throws(() => parseBackup(tamperedMeta, { password: BACKUP_PASSWORD }), /senha incorreta ou arquivo corrompido/, "metadado relacional adulterado quebra o GCM");
  const tampered = JSON.parse(JSON.stringify(payload));
  tampered.relational.tables.radar_reservations[0].people = 9;
  assert.throws(() => parseBackup(tampered), /Checksum relacional/);
  const unknown = JSON.parse(JSON.stringify(payload));
  unknown.relational.tables.tabela_inventada = [];
  unknown.relationalChecksum = relationalChecksum(normalizeRelational({ status: "complete", tables: seedRelational(), errors: {} }));
  assert.throws(() => parseBackup(unknown), /tabela desconhecida/);
  const partial = normalizeRelational({ status: "complete", tables: { radar_reservations: [] }, errors: { radar_booking_slots: "HTTP 500" } });
  assert.equal(partial.status, "partial", "complete com erro vira partial");
  assert.match(relationalWarnings({ relational: partial })[0], /PARCIAL/);
  const v1 = buildBackupPayload(seedState());
  assert.equal(v1.formatVersion, 1);
  assert.equal(parseBackup(v1).payload.relational, undefined, "backup v1 continua restaurável");
  assert.match(relationalWarnings(v1)[0], /formato antigo v1/);
});

// --- Mock PostgREST ---------------------------------------------------------
function startMock({ relationalColumn = true, rpcEnabled = false } = {}) {
  const store = {
    stateRow: null, backups: [], tables: seedRelational(),
    failRead: null, failInsert: null, slotSerial: 100,
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://mock");
    let body = "";
    req.on("data", c => { body += c; });
    req.on("end", () => {
      const json = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
      const table = url.pathname.replace("/rest/v1/", "");
      const parsed = body ? JSON.parse(body) : null;
      if (table === "radar_state") {
        if (req.method === "POST") { store.stateRow = parsed; return json(201, []); }
        return json(200, store.stateRow ? [{ state: store.stateRow.state }] : []);
      }
      if (table === "rpc/radar_restore_relational_backup") {
        if (!rpcEnabled) return json(404, { code: "PGRST202", message: "Could not find the function public.radar_restore_relational_backup" });
        const next = {};
        for (const t of Object.keys(store.tables)) next[t] = (parsed.p_payload[t] || []).map(r => ({ ...r }));
        next.radar_booking_slots = next.radar_booking_slots.map(r => ({ ...r, id: store.slotSerial++ }));
        store.tables = next; // transação simulada: troca tudo de uma vez
        return json(200, { ok: true });
      }
      if (table === "radar_state_backups") {
        if (req.method === "POST") {
          if (!relationalColumn && "relational" in parsed) return json(400, { code: "PGRST204", message: "Could not find the 'relational' column" });
          store.backups.push(parsed); return json(201, []);
        }
        if (req.method === "GET") {
          const select = url.searchParams.get("select") || "";
          if (!relationalColumn && select.includes("relational")) return json(400, { code: "PGRST204", message: "Could not find the 'relational' column" });
          const idEq = url.searchParams.get("id");
          const rows = idEq ? store.backups.filter(r => `eq.${r.id}` === idEq)
            : [...store.backups].sort((a, b) => b.created_at.localeCompare(a.created_at));
          return json(200, rows);
        }
        if (req.method === "DELETE") {
          const idEq = url.searchParams.get("id") || "";
          const i = store.backups.findIndex(r => `eq.${r.id}` === idEq);
          return json(200, i < 0 ? [] : [store.backups.splice(i, 1)[0]]);
        }
      }
      if (store.tables[table]) {
        if (req.method === "GET") {
          if (store.failRead === table) return json(500, { message: "falha simulada de leitura" });
          const limit = Number(url.searchParams.get("limit") || 1000);
          const offset = Number(url.searchParams.get("offset") || 0);
          return json(200, store.tables[table].slice(offset, offset + limit));
        }
        if (req.method === "DELETE") { store.tables[table] = []; return json(200, []); }
        if (req.method === "POST") {
          if (store.failInsert === table) { store.failInsert = null; return json(500, { message: "falha simulada de inserção" }); }
          for (const row of parsed) {
            store.tables[table].push(table === "radar_booking_slots" ? { ...row, id: store.slotSerial++ } : row);
          }
          return json(201, []);
        }
      }
      return json(404, { message: "not found: " + table });
    });
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () =>
    resolve({ server, store, url: `http://127.0.0.1:${server.address().port}` })));
}

const servers = [];
async function startServer(mockUrl) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-206-"));
  fs.writeFileSync(path.join(dir, "radar-state.json"), JSON.stringify(seedState()));
  const port = 20600 + Math.floor(Math.random() * 800);
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development",
      ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: mockUrl, SUPABASE_SERVICE_ROLE_KEY: "chave-mock",
      RADAR_BACKUP_DAILY_DELAY_MS: "600000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) {
    try { const r = await fetch(`${url}/api/health`); if (r.ok) { servers.push({ proc, dir }); return { url }; } } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  proc.kill(); throw new Error("servidor de teste não subiu");
}
test.after(() => { for (const { proc, dir } of servers) { proc.kill(); fs.rmSync(dir, { recursive: true, force: true }); } });
const legacy = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(base, method, url, body) {
  const r = await fetch(base + url, { method, headers: legacy, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text(); let data = {};
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, headers: r.headers };
}

test("HTTP: exportar v2 completo, apagar agenda/estado e restaurar de volta", async () => {
  const mock = await startMock();
  try {
    const srv = await startServer(mock.url);
    const exported = await call(srv.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD });
    assert.equal(exported.status, 200, exported.text);
    assert.equal(exported.headers.get("x-radar-backup-relational"), "complete");
    const parsed = parseBackup(exported.text, { password: BACKUP_PASSWORD });
    assert.equal(parsed.payload.formatVersion, 2);
    assert.equal(parsed.payload.relational.counts.radar_reservations, 1);
    const preview = await call(srv.url, "POST", "/api/admin/backup/preview", { backup: exported.text, password: BACKUP_PASSWORD });
    assert.equal(preview.data.backup.relational.status, "complete");
    assert.match(preview.data.warnings.join(" "), /agenda relacional completa/);
    const wrong = await call(srv.url, "POST", "/api/admin/backup/preview", { backup: exported.text, password: "senha-errada-206" });
    assert.equal(wrong.status, 400, "senha errada negada");
    // Desastre simulado: agenda apagada.
    for (const t of Object.keys(mock.store.tables)) mock.store.tables[t] = [];
    const restored = await call(srv.url, "POST", "/api/admin/backup/restore",
      { backup: exported.text, password: BACKUP_PASSWORD, confirm: "RESTAURAR" });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.equal(restored.data.relational.applied, true);
    assert.equal(restored.data.relational.mode, "rest-com-rollback", "sem RPC, fallback REST");
    assert.ok(restored.data.preRestoreSnapshot?.id, "snapshot pré-restauração criado");
    assert.equal(mock.store.tables.radar_reservations[0].id, RES_ID);
    assert.equal(mock.store.tables.radar_reservations[0].cancellation_token, TOKEN);
    assert.equal(mock.store.tables.radar_booking_tables[0].label, "Mesa 1");
    assert.equal(mock.store.tables.radar_booking_slots[0].slot_time, "19:00:00");
    assert.equal(mock.store.tables.radar_inventory_movements[0].delta, -2);
    const status = await call(srv.url, "GET", "/api/admin/backup/status");
    assert.equal(status.data.meta.lastExportRelationalStatus, "complete");
    assert.equal(status.data.meta.lastRestoreRelationalStatus, "complete");
    const health = await (await fetch(`${srv.url}/api/health`)).json();
    assert.equal(health.version, "V21.20.6");
    assert.equal(health.backup.lastExportRelationalStatus, "complete");
  } finally { mock.server.close(); }
});

test("HTTP: leitura parcial marca o arquivo e restaurar não apaga a agenda", async () => {
  const mock = await startMock();
  try {
    const srv = await startServer(mock.url);
    mock.store.failRead = "radar_booking_slots";
    const exported = await call(srv.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD });
    assert.equal(exported.status, 200);
    assert.equal(exported.headers.get("x-radar-backup-relational"), "partial");
    const parsed = parseBackup(exported.text, { password: BACKUP_PASSWORD });
    assert.equal(parsed.payload.relational.status, "partial");
    assert.match(parsed.payload.relational.errors.radar_booking_slots, /não foi possível ler/);
    mock.store.failRead = null;
    const preview = await call(srv.url, "POST", "/api/admin/backup/preview", { backup: exported.text, password: BACKUP_PASSWORD });
    assert.match(preview.data.warnings.join(" "), /PARCIAL/);
    const restored = await call(srv.url, "POST", "/api/admin/backup/restore",
      { backup: exported.text, password: BACKUP_PASSWORD, confirm: "RESTAURAR" });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.equal(restored.data.relational.applied, false);
    assert.equal(mock.store.tables.radar_booking_slots.length, 1, "agenda atual preservada");
    assert.equal(mock.store.tables.radar_reservations.length, 1);
  } finally { mock.server.close(); }
});

test("HTTP: falha no meio da restauração relacional faz rollback da agenda", async () => {
  const mock = await startMock();
  try {
    const srv = await startServer(mock.url);
    const exported = await call(srv.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD });
    // Agenda atual muda depois do backup; a restauração falha ao inserir reservas.
    mock.store.tables.radar_reservations[0].customer_name = "Beatriz (atual)";
    mock.store.failInsert = "radar_reservations";
    const restored = await call(srv.url, "POST", "/api/admin/backup/restore",
      { backup: exported.text, password: BACKUP_PASSWORD, confirm: "RESTAURAR" });
    assert.equal(restored.status, 500, JSON.stringify(restored.data));
    assert.match(restored.data.error, /rollback/);
    assert.equal(mock.store.tables.radar_reservations.length, 1, "agenda anterior reaplicada");
    assert.equal(mock.store.tables.radar_reservations[0].customer_name, "Beatriz (atual)");
    assert.equal(mock.store.tables.radar_booking_tables.length, 1);
  } finally { mock.server.close(); }
});

test("HTTP: com RPC, restauração relacional é transacional; snapshot leva a agenda", async () => {
  const mock = await startMock({ rpcEnabled: true });
  try {
    const srv = await startServer(mock.url);
    const snap = await call(srv.url, "POST", "/api/admin/backup/snapshots", {});
    assert.equal(snap.status, 201, JSON.stringify(snap.data));
    assert.equal(snap.data.snapshot.relational.status, "complete");
    for (const t of Object.keys(mock.store.tables)) mock.store.tables[t] = [];
    const restored = await call(srv.url, "POST", `/api/admin/backup/snapshots/${snap.data.snapshot.id}/restore`, { confirm: "RESTAURAR" });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.equal(restored.data.relational.mode, "rpc-transacional");
    assert.equal(mock.store.tables.radar_reservations[0].id, RES_ID);
    const download = await call(srv.url, "POST", `/api/admin/backup/snapshots/${snap.data.snapshot.id}/download`, { password: BACKUP_PASSWORD });
    assert.equal(download.headers.get("x-radar-backup-relational"), "complete");
    assert.equal(parseBackup(download.text, { password: BACKUP_PASSWORD }).payload.formatVersion, 2);
  } finally { mock.server.close(); }
});

test("HTTP: sem coluna relacional, snapshot degrada visível; v1 e lockout preservados", async () => {
  const mock = await startMock({ relationalColumn: false });
  try {
    const srv = await startServer(mock.url);
    const snap = await call(srv.url, "POST", "/api/admin/backup/snapshots", {});
    assert.equal(snap.status, 201, JSON.stringify(snap.data));
    assert.equal(snap.data.snapshot.relational.status, "unavailable", "sem fingir cobertura");
    const status = await call(srv.url, "GET", "/api/admin/backup/status");
    assert.equal(status.data.meta.lastSnapshotRelationalStatus, "unavailable");
    // Backup v1 antigo: restaura estado, preserva agenda.
    const v1 = buildBackupPayload(seedState());
    const restored = await call(srv.url, "POST", "/api/admin/backup/restore",
      { backup: JSON.stringify(v1), confirm: "RESTAURAR" });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
    assert.equal(restored.data.relational.applied, false);
    assert.equal(mock.store.tables.radar_reservations.length, 1);
    // Lockout: backup sem dono ativo e legado desligado é recusado (V21.20.5).
    const lockedState = { ...seedState(), users: [], authSettings: { legacySecretEnabled: false } };
    const locked = buildBackupPayload(lockedState, { relational: { status: "complete", tables: seedRelational(), errors: {} } });
    const refused = await call(srv.url, "POST", "/api/admin/backup/restore",
      { backup: JSON.stringify(locked), confirm: "RESTAURAR" });
    assert.equal(refused.status, 400, JSON.stringify(refused.data));
    assert.match(refused.data.error, /trancaria você para fora/);
    assert.equal(mock.store.tables.radar_reservations[0].customer_name, "Ana", "agenda intacta na recusa");
  } finally { mock.server.close(); }
});

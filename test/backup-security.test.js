import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import {
  buildBackupPayload, encryptBackupPayload, parseBackup, stateCounts,
  stateChecksum, BackupError, RADAR_VERSION,
} from "../lib/backup.js";
import { CONTENT_SECURITY_POLICY, securityHeaders, shouldSendHsts } from "../lib/security.js";
import {
  hashPassword, generateRecoveryCodes, recoveryCodeHash, recoveryCodeMatches,
  normalizeRecoveryCode, PERMISSIONS, can,
} from "../lib/auth.js";

// V21.20.1 — Backup e segurança. Sem rede externa: HTTP local, Supabase
// simulado por um mock local (tabela radar_state_backups) e arquivos locais.
const SECRET = "segredo-teste-201";
const PASSWORD = "SenhaForte123";
const BACKUP_PASSWORD = "senha-do-backup-123";

const seedState = () => {
  const platform = { id: "site1", name: "Cantina Teste", type: "restaurant", whatsapp: "48999999999", items: [
    { cat: "Pratos", name: "Massa", price: "49,90", active: true, trackStock: true, stock: 3 },
  ] };
  return {
    sales: [{ id: "sale1", platformId: "site1", businessId: "site1", name: "Cantina Teste" }],
    platforms: [platform],
    publishedSites: [{ id: "site1", platform, html: "<!doctype html><html></html>", lastPublishedAt: "2026-12-09T15:00:00.000Z" }],
    events: [], reservations: [], clientData: {}, leads: [
      { id: "lead1", name: "Empresa Um", status: "novo", createdAt: "2026-12-10T15:00:00.000Z" },
    ],
    orders: [{ id: "o1", siteId: "site1", name: "Ana", status: "completed", total: 49.90, createdAt: "2026-12-10T15:00:00.000Z", items: [{ name: "Massa", quantity: 1, unitPrice: 49.90 }] }],
    inventoryMovements: [], paymentConfigs: {}, paymentTransactions: [],
    bookingSettings: {}, publishing: {}, users: [], sessions: [], auditLog: [], siteVisits: {},
    authSettings: { legacySecretEnabled: true },
  };
};

// --- Unidade: arquivo de backup --------------------------------------------
test("backup criptografado: ida e volta, senha errada e adulteração recusados", () => {
  const payload = buildBackupPayload(seedState(), { createdAt: "2026-12-15T12:00:00.000Z" });
  const encrypted = encryptBackupPayload(payload, BACKUP_PASSWORD);
  assert.equal(encrypted.encrypted, true);
  assert.equal(JSON.stringify(encrypted).includes("Cantina Teste"), false, "estado não vaza no arquivo criptografado");
  const opened = parseBackup(JSON.stringify(encrypted), { password: BACKUP_PASSWORD });
  assert.equal(opened.encrypted, true);
  assert.equal(opened.payload.state.platforms[0].name, "Cantina Teste");
  assert.equal(opened.counts.orders, 1);
  assert.throws(() => parseBackup(encrypted, { password: "senha-errada-123" }), /senha incorreta ou arquivo corrompido/);
  assert.throws(() => parseBackup(encrypted), /informe a senha/);
  const tamperedData = { ...encrypted, data: Buffer.from("x".repeat(64)).toString("base64") };
  assert.throws(() => parseBackup(tamperedData, { password: BACKUP_PASSWORD }), BackupError);
  const tamperedMeta = { ...encrypted, counts: { ...encrypted.counts, orders: 999 } };
  assert.throws(() => parseBackup(tamperedMeta, { password: BACKUP_PASSWORD }), BackupError, "metadado adulterado quebra o GCM (AAD)");
  assert.throws(() => encryptBackupPayload(payload, "curta"), /pelo menos 10 caracteres/);
  const again = encryptBackupPayload(payload, BACKUP_PASSWORD);
  assert.notEqual(again.kdf.salt, encrypted.kdf.salt, "salt único por arquivo");
  assert.notEqual(again.cipher.iv, encrypted.cipher.iv, "IV único por arquivo");
});

test("backup sem senha: checksum, versão incompatível e estrutura recusados", () => {
  const payload = buildBackupPayload(seedState());
  assert.equal(parseBackup(payload).encrypted, false);
  const tampered = JSON.parse(JSON.stringify(payload));
  tampered.state.orders[0].total = 9999;
  assert.throws(() => parseBackup(tampered), /Checksum/);
  assert.throws(() => parseBackup({ ...payload, formatVersion: 99 }), /incompatível/);
  assert.throws(() => parseBackup({ ...payload, radarVersion: "V21.99.0" }), /mais novo/);
  assert.throws(() => parseBackup({ ...payload, radarVersion: "outro" }), /versão desconhecida/);
  assert.throws(() => parseBackup({ format: "qualquer" }), /não é um backup válido/);
  assert.throws(() => parseBackup("não é json"), /JSON inválido/);
  const unknown = JSON.parse(JSON.stringify(payload));
  unknown.state.secaoInventada = [];
  unknown.checksum = stateChecksum(unknown.state);
  assert.throws(() => parseBackup(unknown), /seção desconhecida/);
  const proto = JSON.parse(JSON.stringify(payload));
  proto.state.clientData = JSON.parse('{"__proto__":{"polluted":true}}');
  proto.checksum = stateChecksum(proto.state);
  assert.throws(() => parseBackup(proto), /chave proibida/);
  assert.equal({}.polluted, undefined);
  const badUser = JSON.parse(JSON.stringify(payload));
  badUser.state.users = [{ id: "u1", username: "x", role: "dono", passwordHash: "texto-puro" }];
  badUser.checksum = stateCounts(badUser.state) && stateChecksum(badUser.state);
  assert.throws(() => parseBackup(badUser), /usuário inválido/);
  // Backup da V21.20.0 (sem backupMeta) continua compatível.
  const old = buildBackupPayload(seedState());
  old.radarVersion = "V21.20.0";
  assert.equal(parseBackup(old).payload.radarVersion, "V21.20.0");
  assert.equal(RADAR_VERSION, "V21.20.7");
});

// --- Unidade: headers e códigos de recuperação ------------------------------
test("headers de segurança: CSP compatível, sem unsafe-eval, HSTS só com HTTPS confiável", () => {
  const headers = securityHeaders({});
  assert.equal(headers["X-Content-Type-Options"], "nosniff");
  assert.equal(headers["X-Frame-Options"], "SAMEORIGIN");
  assert.match(headers["Referrer-Policy"], /strict-origin/);
  assert.match(headers["Permissions-Policy"], /camera=\(\)/);
  assert.equal(headers["Strict-Transport-Security"], undefined, "sem HSTS em HTTP local");
  const csp = headers["Content-Security-Policy"];
  assert.equal(csp, CONTENT_SECURITY_POLICY);
  for (const directive of ["default-src 'self'", "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob: http: https:",
    "connect-src 'self' https:", "frame-ancestors 'self'", "object-src 'none'",
    "https://wa.me", "mercadopago"]) {
    assert.ok(csp.includes(directive), `CSP sem ${directive}`);
  }
  assert.equal(csp.includes("unsafe-eval"), false);
  assert.equal(shouldSendHsts({ secure: true }), true);
  assert.equal(shouldSendHsts({ forwardedProto: "https", isProduction: true }), true);
  assert.equal(shouldSendHsts({ forwardedProto: "https" }), false, "header forjado em dev não liga HSTS");
  assert.equal(shouldSendHsts({ forwardedProto: "http", isProduction: true }), false);
  // A CSP embutida no site gerado (app.js) é a mesma dos headers.
  const appJs = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  const match = /const RADAR_CSP="([^"]+)"/.exec(appJs);
  assert.ok(match, "RADAR_CSP presente no app.js");
  assert.equal(match[1], CONTENT_SECURITY_POLICY);
  assert.match(appJs, /http-equiv="Content-Security-Policy" content="'\s*\+\s*RADAR_CSP/);
});

test("códigos de recuperação: formato, hash e permissão só do dono", () => {
  const codes = generateRecoveryCodes(10);
  assert.equal(codes.length, 10);
  for (const code of codes) assert.match(code, /^RADAR-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(new Set(codes).size, 10);
  const hash = recoveryCodeHash(codes[0]);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(hash.includes(codes[0]), false);
  assert.equal(recoveryCodeMatches(codes[0].toLowerCase().replaceAll("-", " "), hash), true, "aceita sem hífen/caixa");
  assert.equal(recoveryCodeMatches(codes[1], hash), false);
  assert.equal(normalizeRecoveryCode(" radar-abcd-2345 "), "RADARABCD2345");
  assert.ok(PERMISSIONS.dono.includes("backup.manage"));
  for (const role of ["gerente", "atendente", "visualizador"]) {
    assert.equal(can({ role, siteIds: null }, "backup.manage"), false, `${role} não gerencia backup`);
  }
});

// --- HTTP local --------------------------------------------------------------
const servers = [];
async function startServer(extraEnv = {}, seed = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-201-"));
  if (seed) fs.writeFileSync(path.join(dir, "radar-state.json"), JSON.stringify(seed));
  const port = 20100 + Math.floor(Math.random() * 800);
  const proc = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dir, NODE_ENV: "development",
      ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "",
      OPENROUTER_API_KEY: "", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "",
      RADAR_BACKUP_DAILY_DELAY_MS: "600000", ...extraEnv },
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
const legacy = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(base, method, url, body, headers = legacy) {
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data = {};
  try { data = JSON.parse(text); } catch {}
  return { status: r.status, data, text, headers: r.headers };
}
async function login(base, username, password = PASSWORD) {
  const r = await call(base, "POST", "/api/auth/login", { username, password }, { "Content-Type": "application/json" });
  const cookie = (r.headers.get("set-cookie") || "").split(";")[0];
  return { ...r, cookie, auth: { "Content-Type": "application/json", Cookie: cookie } };
}
async function waitFor(fn, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await fn();
    if (value) return value;
    await new Promise(r => setTimeout(r, 250));
  }
  return null;
}

let main, exportedEncrypted;
const users = {};
test.before(async () => {
  main = await startServer({}, seedState());
  for (const [username, role] of [["dono1", "dono"], ["gerente1", "gerente"], ["atendente1", "atendente"], ["visual1", "visualizador"]]) {
    const r = await call(main.url, "POST", "/api/admin/users", { username, name: username, role, siteAccess: "all", siteIds: null, password: PASSWORD });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    users[username] = await login(main.url, username);
    assert.equal(users[username].status, 200);
  }
});

test("HTTP: health V21.20.7 e headers em painel, API e site gerado", async () => {
  const healthRes = await fetch(`${main.url}/api/health`);
  const health = await healthRes.json();
  assert.equal(health.version, "V21.20.7");
  assert.equal(health.backup.snapshotsMode, "local");
  for (const url of ["/api/health", "/", "/site/site1", "/style.css", "/api/admin/central"]) {
    const r = await fetch(main.url + url);
    assert.match(r.headers.get("content-security-policy") || "", /frame-ancestors 'self'/, url);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff", url);
    assert.equal(r.headers.get("x-frame-options"), "SAMEORIGIN", url);
    assert.ok(r.headers.get("referrer-policy"), url);
    assert.ok(r.headers.get("permissions-policy"), url);
    assert.equal(r.headers.get("strict-transport-security"), null, `sem HSTS em HTTP: ${url}`);
    await r.text();
  }
  const forged = await fetch(`${main.url}/api/health`, { headers: { "x-forwarded-proto": "https" } });
  assert.equal(forged.headers.get("strict-transport-security"), null, "dev sem proxy confiável não liga HSTS");
  await forged.text();
});

test("HTTP: backup só do dono — gerente/atendente/visualizador/sem login negados", async () => {
  const anon = await call(main.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD }, { "Content-Type": "application/json" });
  assert.equal(anon.status, 401);
  for (const username of ["gerente1", "atendente1", "visual1"]) {
    for (const [method, url, body] of [
      ["GET", "/api/admin/backup/status", undefined],
      ["POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD }],
      ["POST", "/api/admin/backup/preview", { backup: "{}" }],
      ["POST", "/api/admin/backup/restore", { backup: "{}", confirm: "RESTAURAR" }],
      ["GET", "/api/admin/backup/snapshots", undefined],
      ["POST", "/api/admin/backup/snapshots", {}],
    ]) {
      const r = await call(main.url, method, url, body, users[username].auth);
      assert.equal(r.status, 403, `${username} ${method} ${url} -> ${r.status}`);
    }
  }
  const status = await call(main.url, "GET", "/api/admin/backup/status", undefined, users.dono1.auth);
  assert.equal(status.status, 200);
  assert.equal(status.data.counts.platforms, 1);
  assert.match(status.data.warning, /nunca compartilhe/);
});

test("HTTP: exportar criptografado, sem senha exige confirmação, prévia valida", async () => {
  const weak = await call(main.url, "POST", "/api/admin/backup/export", { password: "curta" });
  assert.equal(weak.status, 400);
  const plainNoConfirm = await call(main.url, "POST", "/api/admin/backup/export", {});
  assert.equal(plainNoConfirm.status, 400);
  assert.match(plainNoConfirm.data.error, /SEM SENHA/);
  const exported = await call(main.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get("content-disposition") || "", /attachment; filename="radar-backup-/);
  exportedEncrypted = exported.text;
  const parsed = parseBackup(exportedEncrypted, { password: BACKUP_PASSWORD });
  assert.equal(parsed.payload.state.users.length, 4);
  assert.equal(exportedEncrypted.includes("Cantina Teste"), false);
  const preview = await call(main.url, "POST", "/api/admin/backup/preview", { backup: exportedEncrypted, password: BACKUP_PASSWORD });
  assert.equal(preview.status, 200, JSON.stringify(preview.data));
  assert.equal(preview.data.backup.encrypted, true);
  assert.equal(preview.data.backup.counts.orders, 1);
  assert.equal(preview.data.current.counts.platforms, 1);
  const wrong = await call(main.url, "POST", "/api/admin/backup/preview", { backup: exportedEncrypted, password: "senha-errada-123" });
  assert.equal(wrong.status, 400);
  const plain = await call(main.url, "POST", "/api/admin/backup/export", { confirmUnencrypted: "SEM SENHA" });
  assert.equal(plain.status, 200);
  assert.equal(JSON.parse(plain.text).encrypted, false);
  const audit = await call(main.url, "GET", "/api/admin/audit?limit=100");
  assert.ok(audit.data.entries.some(e => e.action === "backup.export"));
  assert.equal(JSON.stringify(audit.data).includes(BACKUP_PASSWORD), false, "senha do backup fora da auditoria");
});

test("HTTP: snapshot manual, baixar, restaurar e desfazer pelo pré-restauração", async () => {
  const created = await call(main.url, "POST", "/api/admin/backup/snapshots", {});
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const snapshotId = created.data.snapshot.id;
  assert.equal(created.data.snapshot.kind, "manual");
  const download = await call(main.url, "POST", `/api/admin/backup/snapshots/${snapshotId}/download`, { password: BACKUP_PASSWORD });
  assert.equal(download.status, 200);
  assert.equal(parseBackup(download.text, { password: BACKUP_PASSWORD }).counts.platforms, 1);
  // Muda o estado depois do snapshot: novo lead.
  const lead = await call(main.url, "POST", "/api/admin/leads", { name: "Empresa Depois do Snapshot" });
  assert.equal(lead.status, 200, JSON.stringify(lead.data));
  const noConfirm = await call(main.url, "POST", `/api/admin/backup/snapshots/${snapshotId}/restore`, {});
  assert.equal(noConfirm.status, 400);
  const donoCookie = users.dono1.cookie;
  const restored = await call(main.url, "POST", `/api/admin/backup/snapshots/${snapshotId}/restore`, { confirm: "RESTAURAR" });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  assert.ok(restored.data.preRestoreSnapshot?.id, "snapshot pré-restauração criado");
  const leadsAfter = await call(main.url, "GET", "/api/admin/leads");
  assert.equal(leadsAfter.data.leads.some(l => l.name === "Empresa Depois do Snapshot"), false, "estado voltou ao snapshot");
  const sessionAfter = await call(main.url, "GET", "/api/auth/me", undefined, { "Content-Type": "application/json", Cookie: donoCookie });
  assert.equal(sessionAfter.status, 401, "sessões revogadas após restaurar");
  // Desfazer: restaurar o snapshot pré-restauração traz o lead de volta.
  const undo = await call(main.url, "POST", `/api/admin/backup/snapshots/${restored.data.preRestoreSnapshot.id}/restore`, { confirm: "RESTAURAR" });
  assert.equal(undo.status, 200, JSON.stringify(undo.data));
  const leadsUndo = await call(main.url, "GET", "/api/admin/leads");
  assert.equal(leadsUndo.data.leads.some(l => l.name === "Empresa Depois do Snapshot"), true, "desfazer pelo snapshot pré-restauração");
  const list = await call(main.url, "GET", "/api/admin/backup/snapshots");
  assert.ok(list.data.snapshots.some(s => s.kind === "pre-restore"));
  const del = await call(main.url, "DELETE", `/api/admin/backup/snapshots/${snapshotId}`);
  assert.equal(del.status, 200);
});

test("HTTP: restaurar backup numa cópia local e recusar corrompido/incompatível", async () => {
  const copy = await startServer({}, seedState());
  // Estado da cópia é outro: apaga o lead via restauração do backup do main.
  const noConfirm = await call(copy.url, "POST", "/api/admin/backup/restore", { backup: exportedEncrypted, password: BACKUP_PASSWORD });
  assert.equal(noConfirm.status, 400);
  const corrupted = JSON.parse(exportedEncrypted);
  corrupted.data = Buffer.from("adulterado".repeat(20)).toString("base64");
  const badRestore = await call(copy.url, "POST", "/api/admin/backup/restore", { backup: JSON.stringify(corrupted), password: BACKUP_PASSWORD, confirm: "RESTAURAR" });
  assert.equal(badRestore.status, 400);
  const incompatible = { ...buildBackupPayload(seedState()), radarVersion: "V21.99.0" };
  const future = await call(copy.url, "POST", "/api/admin/backup/restore", { backup: JSON.stringify(incompatible), confirm: "RESTAURAR" });
  assert.equal(future.status, 400);
  assert.match(future.data.error, /mais novo/);
  const restored = await call(copy.url, "POST", "/api/admin/backup/restore", { backup: exportedEncrypted, password: BACKUP_PASSWORD, confirm: "RESTAURAR" });
  assert.equal(restored.status, 200, JSON.stringify(restored.data));
  assert.equal(restored.data.restored.counts.users, 4);
  const state = await call(copy.url, "GET", "/api/state");
  assert.equal(state.data.state.platforms[0].name, "Cantina Teste");
  assert.equal(state.data.state.orders[0].total, 49.90, "preço 49,90 preservado, sem NaN");
  const donoLogin = await login(copy.url, "dono1");
  assert.equal(donoLogin.status, 200, "usuário dono restaurado entra com a senha dele");
});

test("HTTP: snapshot antes de importação em lote de leads", async () => {
  const imported = await call(main.url, "POST", "/api/admin/leads/import", { text: "nome;segmento\nEmpresa Importada Snapshot;Restaurante" });
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  const found = await waitFor(async () => {
    const list = await call(main.url, "GET", "/api/admin/backup/snapshots");
    return list.data.snapshots?.find(s => s.kind === "pre-import");
  });
  assert.ok(found, "snapshot pre-import criado");
});

test("HTTP: códigos de recuperação do dono — gerar, usar, consumir, regenerar invalida", async () => {
  const legacyGen = await call(main.url, "POST", "/api/auth/recovery-codes", {});
  assert.equal(legacyGen.status, 400, "segredo administrativo não gera código de usuário");
  const gerente = await login(main.url, "gerente1");
  const gerenteGen = await call(main.url, "POST", "/api/auth/recovery-codes", {}, gerente.auth);
  assert.equal(gerenteGen.status, 403);
  const dono = await login(main.url, "dono1");
  const generated = await call(main.url, "POST", "/api/auth/recovery-codes", {}, dono.auth);
  assert.equal(generated.status, 200, JSON.stringify(generated.data));
  assert.equal(generated.data.codes.length, 10);
  const status = await call(main.url, "GET", "/api/auth/recovery-codes/status", undefined, dono.auth);
  assert.equal(status.data.remaining, 10);
  const wrong = await call(main.url, "POST", "/api/auth/recover",
    { username: "dono1", code: "RADAR-AAAA-AAAA-AAAA", newPassword: "NovaSenha456" }, { "Content-Type": "application/json" });
  assert.equal(wrong.status, 401);
  const gerenteRecover = await call(main.url, "POST", "/api/auth/recover",
    { username: "gerente1", code: generated.data.codes[0], newPassword: "NovaSenha456" }, { "Content-Type": "application/json" });
  assert.equal(gerenteRecover.status, 401, "código do dono não redefine senha de outro usuário");
  const recovered = await call(main.url, "POST", "/api/auth/recover",
    { username: "dono1", code: generated.data.codes[0], newPassword: "NovaSenha456" }, { "Content-Type": "application/json" });
  assert.equal(recovered.status, 200, JSON.stringify(recovered.data));
  assert.equal((await login(main.url, "dono1", PASSWORD)).status, 401, "senha antiga não vale mais");
  const donoNew = await login(main.url, "dono1", "NovaSenha456");
  assert.equal(donoNew.status, 200);
  const reused = await call(main.url, "POST", "/api/auth/recover",
    { username: "dono1", code: generated.data.codes[0], newPassword: "OutraSenha789" }, { "Content-Type": "application/json" });
  assert.equal(reused.status, 401, "código consumido não reutiliza");
  const regenerated = await call(main.url, "POST", "/api/auth/recovery-codes", {}, donoNew.auth);
  assert.equal(regenerated.status, 200);
  const oldCode = await call(main.url, "POST", "/api/auth/recover",
    { username: "dono1", code: generated.data.codes[1], newPassword: "OutraSenha789" }, { "Content-Type": "application/json" });
  assert.equal(oldCode.status, 401, "regenerar invalida os códigos antigos");
  const audit = await call(main.url, "GET", "/api/admin/audit?limit=200");
  const auditText = JSON.stringify(audit.data);
  assert.equal(auditText.includes(generated.data.codes[0]), false, "código fora da auditoria");
  assert.equal(auditText.includes("NovaSenha456"), false, "senha fora da auditoria");
  assert.ok(audit.data.entries.some(e => e.action === "auth.recovery.used"));
});

test("HTTP: snapshot automático em ambiente local (primeiro vira catch-up)", async () => {
  const daily = await startServer({ RADAR_BACKUP_DAILY_DELAY_MS: "100" }, seedState());
  const found = await waitFor(async () => {
    const list = await call(daily.url, "GET", "/api/admin/backup/snapshots");
    // V21.20.5: sem snapshot anterior (ou >24h), o automático é catch-up.
    return list.data.snapshots?.find(s => s.kind === "daily" || s.kind === "catch-up");
  });
  assert.ok(found, "snapshot automático criado sem intervenção");
  const status = await call(daily.url, "GET", "/api/admin/backup/status");
  assert.equal(status.data.meta.lastSnapshotStatus, "ok");
});

// Mock do Supabase (PostgREST) para a tabela radar_state_backups.
function startSupabaseMock({ tableExists = true } = {}) {
  const rows = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://mock");
    let body = "";
    req.on("data", chunk => { body += chunk; });
    req.on("end", () => {
      const json = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
      if (url.pathname === "/rest/v1/radar_state") return json(201, []);
      if (url.pathname !== "/rest/v1/radar_state_backups") return json(404, { message: "not found" });
      if (!tableExists) return json(404, { code: "PGRST205", message: "Could not find the table 'public.radar_state_backups' in the schema cache" });
      if (req.method === "POST") { rows.push(JSON.parse(body)); return json(201, []); }
      if (req.method === "GET") {
        const idEq = url.searchParams.get("id");
        const selected = idEq ? rows.filter(r => `eq.${r.id}` === idEq) : [...rows].sort((a, b) => b.created_at.localeCompare(a.created_at));
        return json(200, selected);
      }
      if (req.method === "DELETE") {
        const idEq = url.searchParams.get("id") || "";
        const index = rows.findIndex(r => `eq.${r.id}` === idEq);
        if (index < 0) return json(200, []);
        return json(200, [rows.splice(index, 1)[0]]);
      }
      return json(405, {});
    });
  });
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve({ server, rows, url: `http://127.0.0.1:${server.address().port}` })));
}

test("HTTP: snapshots na tabela do Supabase (mock) com retenção limitada", async () => {
  const mock = await startSupabaseMock();
  try {
    const srv = await startServer({ SUPABASE_URL: mock.url, SUPABASE_SERVICE_ROLE_KEY: "chave-mock" }, seedState());
    const status = await call(srv.url, "GET", "/api/admin/backup/status");
    assert.equal(status.data.snapshots.mode, "supabase");
    assert.equal(status.data.snapshots.available, true);
    for (let i = 0; i < 16; i++) {
      const created = await call(srv.url, "POST", "/api/admin/backup/snapshots", {});
      assert.equal(created.status, 201, JSON.stringify(created.data));
    }
    const pruned = await waitFor(async () => mock.rows.length <= 14 ? mock.rows.length : null);
    assert.equal(pruned, 14, "retenção mantém os 14 snapshots mais recentes");
    const list = await call(srv.url, "GET", "/api/admin/backup/snapshots");
    assert.equal(list.data.snapshots.length, 14);
    const restored = await call(srv.url, "POST", `/api/admin/backup/snapshots/${list.data.snapshots[0].id}/restore`, { confirm: "RESTAURAR" });
    assert.equal(restored.status, 200, JSON.stringify(restored.data));
  } finally { mock.server.close(); }
});

test("HTTP: tabela de snapshots ausente degrada com aviso e não derruba pedido/backup", async () => {
  const mock = await startSupabaseMock({ tableExists: false });
  try {
    const srv = await startServer({ SUPABASE_URL: mock.url, SUPABASE_SERVICE_ROLE_KEY: "chave-mock" }, seedState());
    const status = await call(srv.url, "GET", "/api/admin/backup/status");
    assert.equal(status.data.snapshots.available, false);
    assert.match(status.data.snapshots.reason, /supabase-v21\.20\.1\.sql/);
    const manual = await call(srv.url, "POST", "/api/admin/backup/snapshots", {});
    assert.equal(manual.status, 503);
    const exported = await call(srv.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD });
    assert.equal(exported.status, 200, "backup manual funciona sem a tabela");
    const order = await call(srv.url, "POST", "/api/intake/orders",
      { siteId: "site1", name: "Cliente", contact: "48999999999", fulfillment: "Retirada no local", items: [{ name: "Massa", cat: "Pratos", quantity: 1 }] },
      { "Content-Type": "application/json" });
    assert.equal(order.status, 201, JSON.stringify(order.data));
    assert.equal(order.data.total, 49.90);
    const blocked = await call(srv.url, "POST", "/api/admin/backup/restore",
      { backup: exported.text, password: BACKUP_PASSWORD, confirm: "RESTAURAR" });
    assert.equal(blocked.status, 409, "sem snapshot de segurança, restauração pede confirmação extra");
    assert.equal(blocked.data.canConfirmWithoutSnapshot, true);
    const forced = await call(srv.url, "POST", "/api/admin/backup/restore",
      { backup: exported.text, password: BACKUP_PASSWORD, confirm: "RESTAURAR", confirmWithoutSnapshot: true });
    assert.equal(forced.status, 200, JSON.stringify(forced.data));
    assert.equal(forced.data.preRestoreSnapshot, null);
  } finally { mock.server.close(); }
});

test("HTTP: rate limit nas rotas de backup e na recuperação", async () => {
  const seed = seedState();
  seed.users = [{ id: "u-dono", username: "dono1", name: "Dono", role: "dono", siteIds: null, active: true,
    passwordHash: hashPassword(PASSWORD), recoveryCodes: [{ hash: recoveryCodeHash("RADAR-ABCD-2345-EFGH"), createdAt: "2026-12-15T00:00:00.000Z", usedAt: null }] }];
  const srv = await startServer({ RADAR_BACKUP_RATE_MAX: "3", RADAR_RECOVERY_MAX_ATTEMPTS: "3" }, seed);
  for (let i = 0; i < 3; i++) {
    assert.equal((await call(srv.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD })).status, 200);
  }
  assert.equal((await call(srv.url, "POST", "/api/admin/backup/export", { password: BACKUP_PASSWORD })).status, 429);
  for (let i = 0; i < 3; i++) {
    const r = await call(srv.url, "POST", "/api/auth/recover",
      { username: "dono1", code: "RADAR-AAAA-AAAA-AAAA", newPassword: "NovaSenha456" }, { "Content-Type": "application/json" });
    assert.equal(r.status, 401);
  }
  const blocked = await call(srv.url, "POST", "/api/auth/recover",
    { username: "dono1", code: "RADAR-ABCD-2345-EFGH", newPassword: "NovaSenha456" }, { "Content-Type": "application/json" });
  assert.equal(blocked.status, 429, "tentativas de recuperação limitadas com bloqueio");
});

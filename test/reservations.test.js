import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { spawn } from "node:child_process";
import { normalizeBookingSettings, bookingWindowCheck, validateReservationPeople, buildDayCalendar } from "../lib/bookings.js";

// V21.17.0 — Sistema de reservas: remarcação (cliente com token e painel),
// calendário administrativo, limites e prevenção de conflitos. Mock local
// do Supabase (PostgREST + RPC) com a mesma semântica das funções SQL de
// supabase-v21.16.0.sql; nenhum banco real é acessado.
const SECRET = "segredo-teste-160";
const day = (offset) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
const D = day(7), D2 = day(8);
let server, base, dataDir, supaMock;

// --- Mock do Supabase -------------------------------------------------------
const db = { radar_booking_slots: [], radar_booking_tables: [], radar_reservations: [] };
let nextId = 0;
function matches(row, params) {
  for (const [key, value] of params.entries()) {
    if (["select", "order", "on_conflict"].includes(key)) continue;
    if (value.startsWith("eq.")) {
      const expected = value.slice(3);
      if (String(row[key] ?? "") !== expected) return false;
    }
  }
  return true;
}
function publicRes(r) {
  return { id: r.id, siteId: r.site_id, name: r.customer_name, contact: r.contact, email: r.email, date: r.slot_date, time: r.slot_time, people: r.people, mode: r.mode, tableId: r.table_id, notes: r.notes, dietaryRestrictions: r.dietary_restrictions, status: r.status, cancellationToken: r.cancellation_token, createdAt: r.created_at };
}
function conflictCheck({ siteId, date, time, people, mode, tableId, excludeId, maxPerSlot, maxPeople }) {
  if (maxPeople && people > maxPeople) return `Este estabelecimento aceita no máximo ${maxPeople} pessoa(s) por reserva.`;
  const slot = db.radar_booking_slots.find(s => s.site_id === siteId && s.slot_date === date && s.slot_time === time && s.active);
  if (!slot) return "Este horário não está disponível. Escolha outro horário.";
  if (slot.mode !== mode) return "O modo de reserva não corresponde à configuração do estabelecimento.";
  const booked = db.radar_reservations.filter(r => r.site_id === siteId && r.slot_date === date && r.slot_time === time && r.status === "confirmed" && r.id !== excludeId);
  if (maxPerSlot && booked.length >= maxPerSlot) return "Este horário atingiu o limite de reservas. Escolha outro horário.";
  if (mode === "capacity") {
    if (booked.reduce((n, r) => n + r.people, 0) + people > slot.capacity) return "Não há capacidade suficiente neste horário.";
  } else {
    if (!tableId) return "Escolha uma mesa.";
    const table = db.radar_booking_tables.find(t => t.id === tableId && t.site_id === siteId && t.active);
    if (!table || table.seats < people) return "A mesa selecionada não está disponível para essa quantidade de pessoas.";
    if (booked.some(r => r.table_id === tableId)) return "Essa mesa acabou de ser reservada. Escolha outra.";
  }
  return null;
}
function rpcCreate(a) {
  const error = conflictCheck({ siteId: a.p_site_id, date: a.p_slot_date, time: a.p_slot_time, people: a.p_people, mode: a.p_mode, tableId: a.p_table_id, excludeId: null, maxPerSlot: a.p_max_reservations_per_slot, maxPeople: a.p_max_people_per_reservation });
  if (error) return { ok: false, error };
  const row = { id: `res-${++nextId}`, site_id: a.p_site_id, customer_name: a.p_customer_name, contact: a.p_contact, email: a.p_email || null, slot_date: a.p_slot_date, slot_time: a.p_slot_time, people: a.p_people, mode: a.p_mode, table_id: a.p_table_id || null, notes: a.p_notes || null, dietary_restrictions: a.p_dietary_restrictions || null, status: "confirmed", cancellation_token: `tok-${nextId}`, created_at: new Date().toISOString() };
  db.radar_reservations.push(row);
  return { ok: true, reservation: publicRes(row) };
}
function rpcReschedule(a) {
  const row = db.radar_reservations.find(r => r.id === a.p_reservation_id);
  if (!row || row.status !== "confirmed" || (a.p_site_id && row.site_id !== a.p_site_id) || (a.p_cancellation_token && row.cancellation_token !== a.p_cancellation_token)) {
    return { ok: false, error: "Reserva não encontrada, já cancelada ou código inválido." };
  }
  const sameSlot = row.slot_date === a.p_slot_date && row.slot_time === a.p_slot_time;
  const error = conflictCheck({ siteId: row.site_id, date: a.p_slot_date, time: a.p_slot_time, people: a.p_people, mode: row.mode, tableId: a.p_table_id, excludeId: row.id, maxPerSlot: sameSlot ? null : a.p_max_reservations_per_slot, maxPeople: a.p_max_people_per_reservation });
  if (error) return { ok: false, error: error + " Sua reserva original continua valendo." };
  row.slot_date = a.p_slot_date; row.slot_time = a.p_slot_time; row.people = a.p_people;
  row.table_id = row.mode === "tables" ? a.p_table_id : null;
  if (a.p_customer_name) row.customer_name = a.p_customer_name;
  if (a.p_contact) row.contact = a.p_contact;
  if (a.p_email) row.email = a.p_email;
  if (a.p_notes !== null && a.p_notes !== undefined) row.notes = a.p_notes;
  if (a.p_dietary_restrictions !== null && a.p_dietary_restrictions !== undefined) row.dietary_restrictions = a.p_dietary_restrictions;
  return { ok: true, reservation: publicRes(row) };
}

test.before(async () => {
  supaMock = http.createServer((req, res) => {
    let body = "";
    req.on("data", c => body += c);
    req.on("end", () => {
      const send = (status, data) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(data)); };
      const url = new URL(req.url, "http://mock");
      const json = body ? JSON.parse(body) : null;
      if (url.pathname === "/rest/v1/rpc/radar_create_reservation") return send(200, rpcCreate(json));
      if (url.pathname === "/rest/v1/rpc/radar_reschedule_reservation") return send(200, rpcReschedule(json));
      const table = url.pathname.replace("/rest/v1/", "");
      if (table === "radar_state") return send(201, []);
      if (!db[table]) return send(404, { message: "tabela desconhecida no mock: " + table });
      if (req.method === "GET") return send(200, db[table].filter(r => matches(r, url.searchParams)));
      if (req.method === "POST") {
        const rows = Array.isArray(json) ? json : [json];
        const out = rows.map(row => {
          if (table === "radar_booking_slots") {
            const existing = db[table].find(r => r.site_id === row.site_id && r.slot_date === row.slot_date && r.slot_time === row.slot_time);
            if (existing) { Object.assign(existing, row); return existing; }
            const created = { id: ++nextId, ...row }; db[table].push(created); return created;
          }
          db[table].push(row); return row;
        });
        return send(201, out);
      }
      if (req.method === "PATCH") {
        const patch = Array.isArray(json) ? json[0] : json;
        const rows = db[table].filter(r => matches(r, url.searchParams));
        rows.forEach(r => Object.assign(r, patch));
        return send(200, rows);
      }
      return send(404, { message: "mock sem rota" });
    });
  });
  await new Promise(r => supaMock.listen(0, "127.0.0.1", r));

  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-160-"));
  const platform = { id: "site1", name: "Cantina Teste", type: "restaurant", level: "professional", whatsapp: "48999999999", phone: "48999999999", items: [{ cat: "Pratos", name: "Massa", price: "49,90", desc: "", img: "", active: true, trackStock: true, stock: 5 }] };
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify({
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform], publishedSites: [{ id: "site1", platform, html: "<!doctype html><html></html>" }],
  }));
  const port = 19300 + Math.floor(Math.random() * 300);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development", ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: `http://127.0.0.1:${supaMock.address().port}`, SUPABASE_SERVICE_ROLE_KEY: "chave-teste", PUBLIC_BASE_URL: "http://radar.test" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});
test.after(() => { server?.kill(); supaMock?.close(); if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); });

const admin = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(method, url, body, headers = { "Content-Type": "application/json" }) {
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
const reserve = (extra) => call("POST", "/api/intake/reservations", { siteId: "site1", name: "Maria", contact: "48988887777", mode: "capacity", ...extra });
let resA, resB, resTable;

test("unidade: limites, janela e calendário do dia", () => {
  assert.deepEqual(normalizeBookingSettings({ maxPeoplePerReservation: 99, maxReservationsPerSlot: -1 }), { maxPeoplePerReservation: 30, maxReservationsPerSlot: 0, minAdvanceMinutes: 0, maxAdvanceDays: 0 });
  const now = new Date("2026-12-15T15:00:00Z"); // 12:00 em America/Sao_Paulo (V21.20.5)
  assert.equal(bookingWindowCheck({}, "2026-12-15", "11:00", now).ok, false);
  assert.equal(bookingWindowCheck({ minAdvanceMinutes: 120 }, "2026-12-15", "13:00", now).ok, false);
  assert.equal(bookingWindowCheck({ maxAdvanceDays: 7 }, "2026-12-30", "19:00", now).ok, false);
  assert.equal(bookingWindowCheck({ maxAdvanceDays: 7 }, "2026-12-20", "19:00", now).ok, true);
  assert.equal(validateReservationPeople({ maxPeoplePerReservation: 4 }, 5).ok, false);
  const cal = buildDayCalendar({
    date: "2026-12-20",
    slots: [{ slot_date: "2026-12-20", slot_time: "19:00:00", mode: "capacity", capacity: 10, active: true }, { slot_date: "2026-12-20", slot_time: "20:00:00", mode: "tables", capacity: 0, active: false }],
    tables: [{ id: "m1", label: "Mesa 1", seats: 4, active: true }],
    reservations: [{ id: "r1", date: "2026-12-20", time: "19:00", people: 6, status: "confirmed" }, { id: "r2", date: "2026-12-20", time: "19:00", people: 2, status: "cancelled" }],
    settings: {},
  });
  assert.equal(cal.slots[0].remaining, 4);
  assert.equal(cal.slots[0].reservationCount, 1);
  assert.equal(cal.slots[1].blocked, true);
  assert.equal(cal.summary.people, 6);
});

test("health V21.20.5 e configuração de horários/mesas", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.5");
  for (const slot of [
    { date: D, time: "19:00", mode: "capacity", capacity: 4 },
    { date: D, time: "20:00", mode: "capacity", capacity: 4 },
    { date: D2, time: "19:00", mode: "tables", capacity: 0 },
  ]) {
    const r = await call("POST", "/api/admin/booking-slots", { siteId: "site1", ...slot }, admin);
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  for (const table of [{ label: "Mesa 1", seats: 4 }, { label: "Mesa 2", seats: 2 }]) {
    const r = await call("POST", "/api/admin/booking-tables", { siteId: "site1", ...table }, admin);
    assert.equal(r.status, 201, JSON.stringify(r.data));
  }
  const avail = await call("GET", `/api/public/booking-availability?siteId=site1&date=${D}&people=2`);
  assert.equal(avail.data.slots.length, 2);
  assert.equal(avail.data.slots[0].remaining, 4);
});

test("capacidade: reserva, estouro recusado e remarcação liberando o antigo uma vez", async () => {
  const a = await reserve({ date: D, time: "19:00", people: 3 });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  resA = a.data.reservation;
  assert.ok(resA.cancellationToken);
  const over = await reserve({ date: D, time: "19:00", people: 2 });
  assert.equal(over.status, 409);
  const b = await reserve({ date: D, time: "19:00", people: 1, name: "João" });
  assert.equal(b.status, 201);
  resB = b.data.reservation;
  // Remarca A para 20:00: 19:00 volta a ter 3 lugares (só B, 1 pessoa).
  const moved = await call("POST", "/api/public/reservations/reschedule", { id: resA.id, cancellationToken: resA.cancellationToken, date: D, time: "20:00", people: 3 });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.reservation.time, "20:00");
  assert.equal(moved.data.reservation.cancellationToken, resA.cancellationToken, "mesmo token após remarcar");
  const avail = await call("GET", `/api/public/booking-availability?siteId=site1&date=${D}&people=1`);
  assert.equal(avail.data.slots.find(s => s.time === "19:00").remaining, 3);
  assert.equal(avail.data.slots.find(s => s.time === "20:00").remaining, 1);
});

test("remarcação para horário sem capacidade é recusada e mantém a original", async () => {
  const clash = await call("POST", "/api/public/reservations/reschedule", { id: resB.id, cancellationToken: resB.cancellationToken, date: D, time: "20:00", people: 2 });
  assert.equal(clash.status, 409);
  const cal = await call("GET", `/api/admin/booking-calendar?siteId=site1&date=${D}`, undefined, admin);
  const at19 = cal.data.slots.find(s => s.time === "19:00");
  assert.ok(at19.reservations.some(r => r.id === resB.id && r.people === 1), "reserva original intacta");
  const wrongToken = await call("POST", "/api/public/reservations/reschedule", { id: resB.id, cancellationToken: "token-errado", date: D, time: "20:00", people: 1 });
  assert.equal(wrongToken.status, 404);
});

test("cancelamento após remarcação libera o novo horário uma única vez", async () => {
  const cancel = await call("POST", "/api/public/reservations/cancel", { id: resA.id, cancellationToken: resA.cancellationToken });
  assert.equal(cancel.status, 200);
  const again = await call("POST", "/api/public/reservations/cancel", { id: resA.id, cancellationToken: resA.cancellationToken });
  assert.equal(again.status, 404);
  const avail = await call("GET", `/api/public/booking-availability?siteId=site1&date=${D}&people=4`);
  assert.ok(avail.data.slots.some(s => s.time === "20:00" && s.remaining === 4));
});

test("mesas: duplicada recusada, remarcação troca de mesa e respeita lugares", async () => {
  const tables = db.radar_booking_tables;
  const [m1, m2] = tables;
  const a = await reserve({ date: D2, time: "19:00", people: 2, mode: "tables", tableId: m1.id });
  assert.equal(a.status, 201, JSON.stringify(a.data));
  resTable = a.data.reservation;
  const dup = await reserve({ date: D2, time: "19:00", people: 2, mode: "tables", tableId: m1.id, name: "Outra" });
  assert.equal(dup.status, 409, "mesma mesa/horário recusada");
  const moved = await call("POST", "/api/public/reservations/reschedule", { id: resTable.id, cancellationToken: resTable.cancellationToken, date: D2, time: "19:00", people: 2, tableId: m2.id });
  assert.equal(moved.status, 200, JSON.stringify(moved.data));
  assert.equal(moved.data.reservation.tableId, m2.id);
  const dup2 = await reserve({ date: D2, time: "19:00", people: 1, mode: "tables", tableId: m2.id, name: "Outra" });
  assert.equal(dup2.status, 409);
  const tooBig = await call("POST", "/api/public/reservations/reschedule", { id: resTable.id, cancellationToken: resTable.cancellationToken, date: D2, time: "19:00", people: 3, tableId: m2.id });
  assert.equal(tooBig.status, 409, "mesa de 2 lugares não aceita 3 pessoas");
  const back = await call("POST", "/api/public/reservations/reschedule", { id: resTable.id, cancellationToken: resTable.cancellationToken, date: D2, time: "19:00", people: 3, tableId: m1.id });
  assert.equal(back.status, 200);
});

test("limites configuráveis: pessoas, reservas por horário, antecedência", async () => {
  const put = await call("PUT", "/api/admin/booking-settings", { siteId: "site1", settings: { maxPeoplePerReservation: 2, maxReservationsPerSlot: 0, minAdvanceMinutes: 0, maxAdvanceDays: 0 } }, admin);
  assert.equal(put.status, 200, JSON.stringify(put.data));
  const tooMany = await reserve({ date: D, time: "20:00", people: 3 });
  assert.equal(tooMany.status, 400);
  const avail = await call("GET", `/api/public/booking-availability?siteId=site1&date=${D}&people=3`);
  assert.equal(avail.data.slots.length, 0);
  await call("PUT", "/api/admin/booking-settings", { siteId: "site1", settings: { maxPeoplePerReservation: 30, maxReservationsPerSlot: 1, minAdvanceMinutes: 0, maxAdvanceDays: 0 } }, admin);
  const first = await reserve({ date: D, time: "20:00", people: 1, name: "Limite 1" });
  assert.equal(first.status, 201);
  const second = await reserve({ date: D, time: "20:00", people: 1, name: "Limite 2" });
  assert.equal(second.status, 409, "limite de 1 reserva por horário");
  await call("PUT", "/api/admin/booking-settings", { siteId: "site1", settings: { maxPeoplePerReservation: 30, maxReservationsPerSlot: 0, minAdvanceMinutes: 60 * 24 * 30, maxAdvanceDays: 0 } }, admin);
  const tooSoon = await reserve({ date: D, time: "19:00", people: 1 });
  assert.equal(tooSoon.status, 400);
  await call("PUT", "/api/admin/booking-settings", { siteId: "site1", settings: { maxPeoplePerReservation: 30, maxReservationsPerSlot: 0, minAdvanceMinutes: 0, maxAdvanceDays: 1 } }, admin);
  const tooFar = await reserve({ date: D, time: "19:00", people: 1 });
  assert.equal(tooFar.status, 400);
  await call("PUT", "/api/admin/booking-settings", { siteId: "site1", settings: { maxPeoplePerReservation: 30, maxReservationsPerSlot: 0, minAdvanceMinutes: 0, maxAdvanceDays: 0 } }, admin);
});

test("calendário administrativo, bloqueio de horário/dia e edição no painel", async () => {
  const cal = await call("GET", `/api/admin/booking-calendar?siteId=site1&date=${D}`, undefined, admin);
  assert.equal(cal.status, 200, JSON.stringify(cal.data));
  assert.equal(cal.data.slots.length, 2);
  assert.equal(cal.data.summary.reservations, 2); // B (19:00) + Limite 1 (20:00)
  const block = await call("PATCH", "/api/admin/booking-slots/block", { siteId: "site1", date: D, time: "20:00", active: false }, admin);
  assert.equal(block.status, 200);
  const avail = await call("GET", `/api/public/booking-availability?siteId=site1&date=${D}&people=1`);
  assert.equal(avail.data.slots.some(s => s.time === "20:00"), false, "horário bloqueado some da disponibilidade");
  const blockDay = await call("PATCH", "/api/admin/booking-slots/block", { siteId: "site1", date: D, active: false }, admin);
  assert.equal(blockDay.data.updated, 2);
  const unblockDay = await call("PATCH", "/api/admin/booking-slots/block", { siteId: "site1", date: D, active: true }, admin);
  assert.equal(unblockDay.data.updated, 2);
  // Edição no painel: corrige nome/pessoas e move B para 20:00.
  const edit = await call("PATCH", `/api/admin/reservations/${resB.id}`, { siteId: "site1", name: "João Corrigido", people: 2, date: D, time: "20:00" }, admin);
  assert.equal(edit.status, 200, JSON.stringify(edit.data));
  assert.equal(edit.data.reservation.name, "João Corrigido");
  assert.equal(edit.data.reservation.time, "20:00");
  // Conflito na edição: 20:00 já tem Limite 1 (1) + B (2) = 3/4; subir B p/ 4 estoura.
  const clash = await call("PATCH", `/api/admin/reservations/${resB.id}`, { siteId: "site1", people: 4 }, admin);
  assert.equal(clash.status, 409);
  // Status continua funcionando como antes.
  const status = await call("PATCH", `/api/admin/reservations/${resB.id}`, { siteId: "site1", status: "completed" }, admin);
  assert.equal(status.status, 200);
  assert.equal(status.data.reservation.status, "completed");
});

test("site gerado: aba de reserva com disponibilidade, remarcar e cancelar", () => {
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(app, /rescheduleReservationForm/);
  assert.match(app, /\/api\/public\/reservations\/reschedule/);
  assert.match(app, /booking-availability/);
  const adminHtml = fs.readFileSync(new URL("../admin.html", import.meta.url), "utf8");
  assert.match(adminHtml, /Calendário do dia/);
  assert.match(adminHtml, /Limites de reserva/);
  const sql = fs.readFileSync(new URL("../supabase-v21.16.0.sql", import.meta.url), "utf8");
  assert.match(sql, /radar_reschedule_reservation/);
});

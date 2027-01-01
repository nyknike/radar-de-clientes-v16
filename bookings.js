// V21.16.0 — Sistema de reservas (Fase 3): regras puras de limites e
// calendário administrativo. Sem rede e sem banco: o servidor usa estas
// funções para validar e montar a visão do dia; a proteção transacional
// contra conflito continua na função SQL do Supabase
// (radar_create_reservation / radar_reschedule_reservation).

export const DEFAULT_BOOKING_SETTINGS = {
  // Máximo de pessoas em uma única reserva (1..30).
  maxPeoplePerReservation: 30,
  // Máximo de reservas confirmadas por horário (0 = sem limite extra,
  // vale só a capacidade/mesas do horário).
  maxReservationsPerSlot: 0,
  // Antecedência mínima para reservar/remarcar, em minutos (0 = sem mínimo).
  minAdvanceMinutes: 0,
  // Quantos dias à frente aceita reserva (0 = sem limite).
  maxAdvanceDays: 0,
};

function clampInt(value, min, max, fallback) {
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function normalizeBookingSettings(input = {}) {
  const src = input && typeof input === "object" && !Array.isArray(input) ? input : {};
  return {
    maxPeoplePerReservation: clampInt(src.maxPeoplePerReservation, 1, 30, DEFAULT_BOOKING_SETTINGS.maxPeoplePerReservation),
    maxReservationsPerSlot: clampInt(src.maxReservationsPerSlot, 0, 500, DEFAULT_BOOKING_SETTINGS.maxReservationsPerSlot),
    minAdvanceMinutes: clampInt(src.minAdvanceMinutes, 0, 60 * 24 * 30, DEFAULT_BOOKING_SETTINGS.minAdvanceMinutes),
    maxAdvanceDays: clampInt(src.maxAdvanceDays, 0, 365, DEFAULT_BOOKING_SETTINGS.maxAdvanceDays),
  };
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isValidBookingDateTime(date, time) {
  if (!DATE_RE.test(String(date || "")) || !TIME_RE.test(String(time || ""))) return false;
  // V21.20.5: data inexistente (ex.: 2027-02-31) é recusada — o Date do JS
  // rolaria para março em silêncio.
  const [y, m, d] = String(date).split("-").map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  return check.getUTCFullYear() === y && check.getUTCMonth() === m - 1 && check.getUTCDate() === d;
}

// V21.20.5: o horário do slot é o horário de parede do estabelecimento
// (America/Sao_Paulo por padrão; RADAR_TIMEZONE troca), nunca o fuso do
// processo — servidor em UTC não pode cortar a reserva do mesmo dia.
export function radarTimezone(env = process.env) {
  const tz = String(env?.RADAR_TIMEZONE || "").trim() || "America/Sao_Paulo";
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; }
  catch { return "America/Sao_Paulo"; }
}
function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(date);
  const get = type => Number(parts.find(x => x.type === type)?.value);
  return { y: get("year"), m: get("month"), d: get("day"), h: get("hour") % 24, min: get("minute"), s: get("second") };
}
// Instante UTC correspondente a date+time no fuso dado (duas passadas p/ DST).
export function zonedDateTimeToUtc(date, time, timeZone = radarTimezone()) {
  const [y, m, d] = String(date).split("-").map(Number);
  const [h, min] = String(time).split(":").map(Number);
  let guess = Date.UTC(y, m - 1, d, h, min);
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(new Date(guess), timeZone);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s);
    guess += Date.UTC(y, m - 1, d, h, min) - asUtc;
  }
  return new Date(guess);
}
export function todayInTimezone(now = new Date(), timeZone = radarTimezone()) {
  const p = zonedParts(now, timeZone);
  return `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
}

// Janela de reserva: passado, antecedência mínima e limite de dias à frente.
// `now` é injetável para teste determinístico.
export function bookingWindowCheck(settings, date, time, now = new Date(), timeZone = radarTimezone()) {
  const limits = normalizeBookingSettings(settings);
  if (!isValidBookingDateTime(date, time)) return { ok: false, error: "Data ou horário inválido." };
  const when = zonedDateTimeToUtc(date, time, timeZone);
  const diffMs = when.getTime() - now.getTime();
  if (diffMs < 0) return { ok: false, error: "Este horário já passou. Escolha uma data e horário futuros." };
  if (limits.minAdvanceMinutes > 0 && diffMs < limits.minAdvanceMinutes * 60000) {
    return { ok: false, error: `Reservas precisam de pelo menos ${limits.minAdvanceMinutes} minutos de antecedência.` };
  }
  if (limits.maxAdvanceDays > 0 && diffMs > limits.maxAdvanceDays * 86400000) {
    return { ok: false, error: `Reservas só são aceitas com até ${limits.maxAdvanceDays} dia(s) de antecedência.` };
  }
  return { ok: true };
}

export function validateReservationPeople(settings, people) {
  const limits = normalizeBookingSettings(settings);
  const n = Math.floor(Number(people));
  if (!Number.isFinite(n) || n < 1 || n > 30) return { ok: false, error: "Quantidade de pessoas inválida." };
  if (n > limits.maxPeoplePerReservation) {
    return { ok: false, error: `Este estabelecimento aceita no máximo ${limits.maxPeoplePerReservation} pessoa(s) por reserva.` };
  }
  return { ok: true, people: n };
}

function slotTimeOf(row) {
  return String(row?.slot_time ?? row?.time ?? "").slice(0, 5);
}
function slotDateOf(row) {
  return String(row?.slot_date ?? row?.date ?? "").slice(0, 10);
}

// Visão administrativa de um dia: cada horário com suas reservas
// confirmadas, lugares usados/restantes (modo capacidade) ou mesas
// livres/ocupadas (modo mesas), bloqueio e lotação.
export function buildDayCalendar({ date, slots = [], tables = [], reservations = [], settings = {} } = {}) {
  const limits = normalizeBookingSettings(settings);
  const day = String(date || "").slice(0, 10);
  const activeTables = (Array.isArray(tables) ? tables : []).filter(t => t && t.active !== false);
  const confirmed = (Array.isArray(reservations) ? reservations : [])
    .filter(r => r && slotDateOf(r) === day && (r.status || "confirmed") === "confirmed");
  const daySlots = (Array.isArray(slots) ? slots : [])
    .filter(s => s && slotDateOf(s) === day)
    .sort((a, b) => slotTimeOf(a).localeCompare(slotTimeOf(b)))
    .map(slot => {
      const time = slotTimeOf(slot);
      const mode = slot.mode === "tables" ? "tables" : "capacity";
      const booked = confirmed.filter(r => slotTimeOf(r) === time);
      const blocked = slot.active === false;
      const capacity = Math.max(0, Number(slot.capacity) || 0);
      const used = booked.reduce((n, r) => n + (Number(r.people) || 0), 0);
      const remaining = mode === "capacity" ? Math.max(0, capacity - used) : null;
      const tableRows = mode === "tables"
        ? activeTables.map(t => {
            const reservation = booked.find(r => String(r.table_id ?? r.tableId ?? "") === String(t.id)) || null;
            return { id: t.id, label: t.label, seats: Number(t.seats) || 0, occupied: !!reservation, reservationId: reservation ? reservation.id : null };
          })
        : [];
      const freeTables = tableRows.filter(t => !t.occupied).length;
      const limitReached = limits.maxReservationsPerSlot > 0 && booked.length >= limits.maxReservationsPerSlot;
      const full = blocked || limitReached || (mode === "capacity" ? remaining <= 0 : freeTables <= 0);
      return {
        date: day, time, mode, capacity, active: !blocked, blocked,
        reservations: booked, reservationCount: booked.length,
        used, remaining, tables: tableRows, freeTables, limitReached, full,
      };
    });
  return {
    date: day,
    settings: limits,
    slots: daySlots,
    summary: {
      slots: daySlots.length,
      blockedSlots: daySlots.filter(s => s.blocked).length,
      reservations: confirmed.length,
      people: confirmed.reduce((n, r) => n + (Number(r.people) || 0), 0),
      fullSlots: daySlots.filter(s => s.full && !s.blocked).length,
    },
  };
}

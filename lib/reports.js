// V21.20.0 — Central de gerenciamento: relatórios e indicadores.
//
// Tudo é calculado dos dados reais já guardados pelo Radar (pedidos,
// reservas espelhadas, transações de pagamento, estoque, publicações e
// visitas agregadas). Nada é estimado ou inventado.
//
// Período e fuso: datas no formato AAAA-MM-DD, inclusivas nas duas pontas,
// interpretadas no fuso America/Sao_Paulo. Um pedido entra no período pelo
// dia local em que foi criado (createdAt); uma transação, pelo dia local da
// última atualização (updatedAt, quando o status foi confirmado); uma
// reserva, pela data da reserva (date); visita, pelo dia local contado.
export const REPORT_TIMEZONE = "America/Sao_Paulo";

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
  timeZone: REPORT_TIMEZONE, year: "numeric", month: "2-digit", day: "2-digit",
});
const hourFormatter = new Intl.DateTimeFormat("en-GB", {
  timeZone: REPORT_TIMEZONE, hour: "2-digit", hourCycle: "h23",
});

export function localDay(value) {
  if (!value) return null;
  const text = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const date = new Date(text);
  if (Number.isNaN(+date)) return null;
  return dayFormatter.format(date); // en-CA => AAAA-MM-DD
}
export function localHour(value) {
  const date = new Date(value || "");
  if (Number.isNaN(+date)) return null;
  const hour = Number(hourFormatter.format(date));
  return Number.isInteger(hour) ? hour % 24 : null;
}
export function todayLocal(now = new Date()) {
  return dayFormatter.format(now);
}
function shiftDay(day, delta) {
  const [y, m, d] = day.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + delta));
  return date.toISOString().slice(0, 10);
}
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export function parsePeriod({ from, to, days, now = new Date() } = {}) {
  const today = todayLocal(now);
  let start = DAY_RE.test(String(from || "")) ? String(from) : null;
  let end = DAY_RE.test(String(to || "")) ? String(to) : null;
  if (!start && !end) {
    const span = [1, 7, 30, 90, 365].includes(Number(days)) ? Number(days) : 30;
    end = today;
    start = shiftDay(today, -(span - 1));
  }
  if (!start) start = shiftDay(end, -29);
  if (!end) end = today;
  if (start > end) [start, end] = [end, start];
  // Teto de sanidade: no máximo ~5 anos por consulta.
  if (shiftDay(start, 1826) < end) start = shiftDay(end, -1826);
  return { from: start, to: end, timezone: REPORT_TIMEZONE };
}
const inPeriod = (day, period) => Boolean(day && day >= period.from && day <= period.to);
const money = value => Math.round((Number(value) || 0) * 100) / 100;

export function siteCatalog(state) {
  const ids = new Set([
    ...(state.platforms || []).map(x => String(x.id)),
    ...(state.publishedSites || []).map(x => String(x.id)),
  ]);
  return [...ids].map(id => {
    const record = (state.publishedSites || []).find(x => String(x.id) === id) || null;
    const platform = (state.platforms || []).find(x => String(x.id) === id) || record?.platform || null;
    return { id, name: platform?.name || record?.platform?.name || id, type: platform?.type || null, platform, record };
  });
}

function criticalStock(platform, defaultThreshold = 5) {
  return (Array.isArray(platform?.items) ? platform.items : [])
    .filter(item => item?.trackStock && item.active !== false)
    .map(item => ({
      name: String(item.name || ""), cat: String(item.cat || ""),
      stock: Math.max(0, Number(item.stock) || 0),
      threshold: Number.isFinite(Number(item.lowStockThreshold)) && Number(item.lowStockThreshold) >= 0
        ? Number(item.lowStockThreshold) : defaultThreshold,
    }))
    .filter(item => item.stock <= item.threshold)
    .sort((a, b) => a.stock - b.stock);
}

function emptyOrderStats() {
  return {
    orders: 0, cancelledOrders: 0, cancellationRate: 0,
    revenue: 0, averageTicket: 0, byStatus: {}, peakHours: [],
  };
}

function orderStats(orders) {
  const stats = emptyOrderStats();
  const hours = new Array(24).fill(0);
  let validOrders = 0;
  for (const order of orders) {
    stats.orders++;
    const status = String(order.status || "received");
    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    const hour = localHour(order.createdAt);
    if (hour !== null) hours[hour]++;
    if (status === "cancelled") { stats.cancelledOrders++; continue; }
    validOrders++;
    stats.revenue = money(stats.revenue + (Number(order.total) || 0));
  }
  stats.cancellationRate = stats.orders ? Math.round((stats.cancelledOrders / stats.orders) * 1000) / 10 : 0;
  stats.averageTicket = validOrders ? money(stats.revenue / validOrders) : 0;
  stats.peakHours = hours
    .map((count, hour) => ({ hour, orders: count }))
    .filter(x => x.orders > 0)
    .sort((a, b) => b.orders - a.orders || a.hour - b.hour)
    .slice(0, 5);
  return stats;
}

function paymentStats(transactions) {
  const stats = { transactions: 0, approved: 0, approvedAmount: 0, pending: 0, pendingAmount: 0, byStatus: {} };
  for (const tx of transactions) {
    stats.transactions++;
    const status = String(tx.status || "pending");
    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    if (status === "approved") { stats.approved++; stats.approvedAmount = money(stats.approvedAmount + (Number(tx.amount) || 0)); }
    if (status === "pending") { stats.pending++; stats.pendingAmount = money(stats.pendingAmount + (Number(tx.amount) || 0)); }
  }
  return stats;
}

function reservationStats(reservations) {
  const stats = { reservations: 0, confirmed: 0, cancelled: 0, completed: 0, people: 0, byStatus: {} };
  for (const reservation of reservations) {
    stats.reservations++;
    const status = String(reservation.status || "confirmed");
    stats.byStatus[status] = (stats.byStatus[status] || 0) + 1;
    if (status === "confirmed") stats.confirmed++;
    if (status === "cancelled") stats.cancelled++;
    if (status === "completed") stats.completed++;
    if (status !== "cancelled") stats.people += Math.max(0, Number(reservation.people) || 0);
  }
  return stats;
}

function visitsInPeriod(state, siteId, period) {
  const byDay = state.siteVisits?.[String(siteId)] || {};
  let total = 0;
  const days = [];
  for (const [day, count] of Object.entries(byDay)) {
    if (!inPeriod(day, period)) continue;
    const value = Math.max(0, Math.floor(Number(count) || 0));
    total += value;
    if (value) days.push({ day, visits: value });
  }
  days.sort((a, b) => a.day.localeCompare(b.day));
  return { total, days };
}

// Visão central: um bloco por site + totais, só dos sites permitidos.
export function buildCentral(state, { period, siteIds = null } = {}) {
  const catalog = siteCatalog(state).filter(site => siteIds === null || siteIds.map(String).includes(site.id));
  const sites = catalog.map(site => {
    const orders = (state.orders || []).filter(o => String(o.siteId) === site.id && inPeriod(localDay(o.createdAt), period));
    const transactions = (state.paymentTransactions || []).filter(tx => String(tx.siteId) === site.id && inPeriod(localDay(tx.updatedAt || tx.createdAt), period));
    const reservations = (state.reservations || []).filter(r => String(r.siteId ?? r.site_id) === site.id && inPeriod(localDay(r.date ?? r.slot_date ?? r.createdAt ?? r.created_at), period));
    const visits = visitsInPeriod(state, site.id, period);
    const critical = criticalStock(site.platform);
    return {
      id: site.id,
      name: site.name,
      type: site.type,
      published: Boolean(site.record?.platform),
      lastPublishedAt: site.record?.lastPublishedAt || null,
      publishCount: Number(site.record?.publishCount) || 0,
      generatorVersion: site.record?.generatorVersion || null,
      customDomain: state.publishing?.[site.id]?.customDomain || null,
      domainStatus: state.publishing?.[site.id]?.domainStatus || null,
      paymentConnected: Boolean(state.paymentConfigs?.[site.id]?.accessTokenEnc),
      orders: orderStats(orders),
      payments: paymentStats(transactions),
      reservations: reservationStats(reservations),
      visits: visits.total,
      criticalStock: critical,
      criticalStockCount: critical.length,
    };
  });
  const totals = {
    sites: sites.length,
    publishedSites: sites.filter(s => s.published).length,
    orders: sites.reduce((n, s) => n + s.orders.orders, 0),
    cancelledOrders: sites.reduce((n, s) => n + s.orders.cancelledOrders, 0),
    revenue: money(sites.reduce((n, s) => n + s.orders.revenue, 0)),
    approvedPayments: sites.reduce((n, s) => n + s.payments.approved, 0),
    approvedAmount: money(sites.reduce((n, s) => n + s.payments.approvedAmount, 0)),
    pendingPayments: sites.reduce((n, s) => n + s.payments.pending, 0),
    reservations: sites.reduce((n, s) => n + s.reservations.reservations, 0),
    visits: sites.reduce((n, s) => n + s.visits, 0),
    criticalStockItems: sites.reduce((n, s) => n + s.criticalStockCount, 0),
  };
  const validOrders = totals.orders - totals.cancelledOrders;
  totals.cancellationRate = totals.orders ? Math.round((totals.cancelledOrders / totals.orders) * 1000) / 10 : 0;
  totals.averageTicket = validOrders ? money(totals.revenue / validOrders) : 0;
  // Horários de pico do conjunto (todos os sites permitidos).
  const allowed = new Set(sites.map(s => s.id));
  totals.peakHours = orderStats((state.orders || []).filter(o => allowed.has(String(o.siteId)) && inPeriod(localDay(o.createdAt), period))).peakHours;
  return { period, sites, totals };
}

// Relatório de vendas: linhas por pedido (não cancelado entra na receita;
// cancelado aparece marcado e fora do total) + resumo por site.
export function buildSalesReport(state, { period, siteIds = null, siteId = null } = {}) {
  const catalog = new Map(siteCatalog(state).map(site => [site.id, site]));
  const rows = (state.orders || [])
    .filter(order => {
      const id = String(order.siteId);
      if (siteId && id !== String(siteId)) return false;
      if (siteIds !== null && !siteIds.map(String).includes(id)) return false;
      return inPeriod(localDay(order.createdAt), period);
    })
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")))
    .map(order => ({
      orderId: String(order.id || ""),
      siteId: String(order.siteId),
      siteName: catalog.get(String(order.siteId))?.name || String(order.siteId),
      day: localDay(order.createdAt),
      hour: localHour(order.createdAt),
      createdAt: order.createdAt || null,
      customer: String(order.name || ""),
      status: String(order.status || "received"),
      paymentStatus: String(order.paymentStatus || "unpaid"),
      paymentMethod: order.paymentMethod || null,
      fulfillment: String(order.fulfillment || ""),
      items: (Array.isArray(order.items) ? order.items : []).map(item => ({
        name: String(item.name || ""), quantity: Math.max(0, Number(item.quantity) || 0),
        unitPrice: money(item.unitPrice), subtotal: money((Number(item.quantity) || 0) * (Number(item.unitPrice) || 0)),
      })),
      total: money(order.total),
      countedInRevenue: String(order.status || "received") !== "cancelled",
    }));
  const bySite = new Map();
  for (const row of rows) {
    const entry = bySite.get(row.siteId) || { siteId: row.siteId, siteName: row.siteName, orders: 0, cancelledOrders: 0, revenue: 0, averageTicket: 0 };
    entry.orders++;
    if (!row.countedInRevenue) entry.cancelledOrders++;
    else entry.revenue = money(entry.revenue + row.total);
    bySite.set(row.siteId, entry);
  }
  for (const entry of bySite.values()) {
    const valid = entry.orders - entry.cancelledOrders;
    entry.averageTicket = valid ? money(entry.revenue / valid) : 0;
  }
  const totals = {
    orders: rows.length,
    cancelledOrders: rows.filter(r => !r.countedInRevenue).length,
    revenue: money(rows.filter(r => r.countedInRevenue).reduce((n, r) => n + r.total, 0)),
  };
  const valid = totals.orders - totals.cancelledOrders;
  totals.averageTicket = valid ? money(totals.revenue / valid) : 0;
  totals.cancellationRate = totals.orders ? Math.round((totals.cancelledOrders / totals.orders) * 1000) / 10 : 0;
  return { period, rows, bySite: [...bySite.values()].sort((a, b) => b.revenue - a.revenue), totals };
}

// --- CSV ------------------------------------------------------------------
// Separador ";" e decimal com vírgula (Excel brasileiro). Escape: aspas
// duplicadas e campo entre aspas quando contém ; " ou quebra de linha.
// Proteção contra fórmula: célula começando com = + - @ ganha apóstrofo.
export function csvCell(value) {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
  if (/[";\n\r]/.test(text)) text = '"' + text.replace(/"/g, '""') + '"';
  return text;
}
export function csvMoney(value) {
  return money(value).toFixed(2).replace(".", ",");
}
export function salesReportCsv(report) {
  const lines = [[
    "data", "hora", "site", "pedido", "cliente", "status", "pagamento",
    "metodo_pagamento", "recebimento", "itens", "total_rs", "entra_na_receita",
  ].join(";")];
  for (const row of report.rows) {
    lines.push([
      row.day || "",
      row.hour === null ? "" : `${String(row.hour).padStart(2, "0")}:00`,
      row.siteName,
      row.orderId,
      row.customer,
      row.status,
      row.paymentStatus,
      row.paymentMethod || "",
      row.fulfillment,
      row.items.map(item => `${item.quantity}x ${item.name}`).join(" | "),
      csvMoney(row.total),
      row.countedInRevenue ? "sim" : "nao",
    ].map(csvCell).join(";"));
  }
  lines.push(["TOTAL", "", "", "", "", "", "", "", "", `${report.totals.orders} pedido(s), ${report.totals.cancelledOrders} cancelado(s)`, csvMoney(report.totals.revenue), ""].map(csvCell).join(";"));
  // BOM para o Excel abrir acentos corretamente.
  return "﻿" + lines.join("\r\n") + "\r\n";
}
export function sitesReportCsv(central) {
  const lines = [[
    "site", "publicado", "ultima_publicacao", "visitas", "pedidos", "cancelados",
    "taxa_cancelamento_pct", "receita_pedidos_rs", "ticket_medio_rs",
    "pagamentos_aprovados", "valor_aprovado_rs", "reservas", "estoque_critico_itens",
  ].join(";")];
  for (const site of central.sites) {
    lines.push([
      site.name,
      site.published ? "sim" : "nao",
      site.lastPublishedAt ? localDay(site.lastPublishedAt) : "",
      site.visits,
      site.orders.orders,
      site.orders.cancelledOrders,
      String(site.orders.cancellationRate).replace(".", ","),
      csvMoney(site.orders.revenue),
      csvMoney(site.orders.averageTicket),
      site.payments.approved,
      csvMoney(site.payments.approvedAmount),
      site.reservations.reservations,
      site.criticalStockCount,
    ].map(csvCell).join(";"));
  }
  const t = central.totals;
  lines.push(["TOTAL", `${t.publishedSites}/${t.sites}`, "", t.visits, t.orders, t.cancelledOrders,
    String(t.cancellationRate).replace(".", ","), csvMoney(t.revenue), csvMoney(t.averageTicket),
    t.approvedPayments, csvMoney(t.approvedAmount), t.reservations, t.criticalStockItems].map(csvCell).join(";"));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

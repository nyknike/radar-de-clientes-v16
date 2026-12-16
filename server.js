import express from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import https from "node:https";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
// Compatibilidade de implantação: aceita o módulo organizado em config/ e também
// o formato antigo em que integrations.js ficou acidentalmente na raiz do GitHub.
let integrationModule;
try {
  integrationModule = await import("./config/integrations.js");
} catch (error) {
  if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
  try {
    integrationModule = await import("./integrations.js");
  } catch {
    throw new Error("Módulo de integrações ausente. Esperado config/integrations.js ou integrations.js na raiz.");
  }
}
const { getIntegrationStatus, testIntegration } = integrationModule;
// V21.14.0: mesmo fallback das integrações — se o upload ao GitHub achatar/perder
// as pastas lib/ ou config/, o servidor usa as cópias de compatibilidade da raiz
// em vez de cair com ERR_MODULE_NOT_FOUND no Render.
async function importWithRootFallback(canonical, fallback, label) {
  try {
    return await import(canonical);
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    try {
      return await import(fallback);
    } catch {
      throw new Error(`Módulo ${label} ausente. Esperado ${canonical.slice(2)} ou ${fallback.slice(2)} na raiz.`);
    }
  }
}
const { preserveExplicitPrice } = await importWithRootFallback("./lib/site-builder.js", "./site-builder.js", "do gerador de sites");
const { validateMenuOrder, normalizeMenuText } = await importWithRootFallback("./lib/order-utils.js", "./order-utils.js", "de pedidos");
const paymentsModule = await importWithRootFallback("./lib/payments.js", "./payments.js", "de pagamentos");
const { sanitizeAiPatch } = await importWithRootFallback("./lib/editor.js", "./editor.js", "do editor");
const { normalizeBookingSettings, bookingWindowCheck, validateReservationPeople, buildDayCalendar } = await importWithRootFallback("./lib/bookings.js", "./bookings.js", "de reservas");
const { parseCredentialsKey, credentialsKeyConfigured, encryptSecret, decryptSecret, maskSecret, publicPaymentConfig, buildExternalReference, parseExternalReference, mapMercadoPagoStatus, verifyWebhookSignature, createMercadoPagoClient, MercadoPagoError } = paymentsModule;
const execFileAsync = promisify(execFile);

const app = express();
const PORT = process.env.PORT || 10000;
const ROOT = path.dirname(fileURLToPath(import.meta.url));
app.use(express.json({limit:"25mb"}));
// Pedidos são enviados por sites públicos, inclusive páginas estáticas hospedadas fora do domínio do Radar.
app.use((req,res,next)=>{if(req.path==="/api/intake/orders"||req.path==="/api/public/payment-options"||/^\/api\/public\/orders\/[^/]+\/(payment|payment-status)$/.test(req.path)){res.setHeader("Access-Control-Allow-Origin","*");res.setHeader("Access-Control-Allow-Methods","POST, OPTIONS");res.setHeader("Access-Control-Allow-Headers","Content-Type");if(req.method==="OPTIONS")return res.sendStatus(204);}next();});
app.use((req,res,next)=>{ if(req.path==="/"||req.path==="/index.html"||(req.path.startsWith("/demo/")||req.path.startsWith("/site/"))||req.path.endsWith(".js")||req.path.endsWith(".css")){res.setHeader("Cache-Control","no-store, no-cache, must-revalidate, proxy-revalidate");res.setHeader("Pragma","no-cache");res.setHeader("Expires","0");} next(); });

// V18.0.0: o banco remoto é obrigatório em produção. O arquivo local é apenas
// fallback de desenvolvimento; o disco efêmero do Render não é armazenamento durável.
const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, "data");
const STATE_FILE = path.join(DATA_DIR, "radar-state.json");
const isProduction = process.env.NODE_ENV === "production";
let state = { sales: [], platforms: [], events: [], publishedSites: [], reservations: [], orders: [], inventoryMovements: [], paymentConfigs: {}, paymentTransactions: [], clientData: {}, bookingSettings: {} };
const storage = { configured: false, connected: false, error: null, checkedAt: null, host: null, failureCode: null, failureHint: null };
let lastRemoteAttemptAt = 0;

function getErrorCode(error) {
  let current = error;
  for (let i = 0; current && i < 5; i++, current = current.cause) {
    if (current.code) return String(current.code);
  }
  return error?.name === "TimeoutError" ? "ETIMEDOUT" : null;
}
function supabaseFailureHint(code, message = "") {
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return "Falha de DNS ao localizar o host do Supabase. Confira se SUPABASE_URL contém o domínio correto do projeto.";
  if (["ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH"].includes(code)) return "A conexão de rede com o Supabase foi interrompida ou recusada. Verifique disponibilidade do projeto e rede.";
  if (code === "ETIMEDOUT" || /timeout/i.test(message)) return "A conexão com o Supabase excedeu o tempo limite.";
  if (code === "ERR_INVALID_URL" || /Invalid URL/i.test(message)) return "SUPABASE_URL não é uma URL válida. Use a URL HTTPS do projeto, sem espaços ou caminhos extras.";
  if (code === "CERT_HAS_EXPIRED" || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" || code === "ERR_TLS_CERT_ALTNAME_INVALID") return "Falha na validação TLS/certificado ao conectar ao Supabase.";
  return "Falha de transporte ao conectar ao Supabase. Consulte o código técnico e o host informados no diagnóstico.";
}
function describeSupabaseError(error, url) {
  const code = getErrorCode(error);
  const host = (() => { try { return new URL(url).hostname; } catch { return null; } })();
  const message = String(error?.message || "Falha desconhecida").slice(0, 180);
  return { message: code ? `${message} (${code})` : message, code, host, hint: supabaseFailureHint(code, message) };
}
async function supabaseFetch(url, options = {}) {
  try {
    return await fetch(url, { ...options, signal: AbortSignal.timeout(10000) });
  } catch (fetchError) {
    // Fallback com https.request nativo para contornar falhas específicas do transporte Undici/fetch.
    try {
      const target = new URL(url);
      if (target.protocol !== "https:") throw new Error("SUPABASE_URL precisa usar HTTPS.");
      const result = await new Promise((resolve, reject) => {
        const req = https.request(target, { method: options.method || "GET", headers: options.headers || {}, timeout: 10000 }, response => {
          const chunks = [];
          response.on("data", chunk => chunks.push(chunk));
          response.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, text: async () => body, json: async () => JSON.parse(body || "null") });
          });
        });
        req.on("timeout", () => req.destroy(Object.assign(new Error("Supabase request timed out"), { code: "ETIMEDOUT" })));
        req.on("error", reject);
        if (options.body) req.write(options.body);
        req.end();
      });
      console.warn("Supabase: fallback HTTPS nativo concluiu a requisição após falha do fetch.");
      return result;
    } catch (fallbackError) {
      const primaryCode = getErrorCode(fetchError);
      const fallbackCode = getErrorCode(fallbackError);
      const combined = new Error(`fetch failed; fallback HTTPS também falhou${fallbackCode ? ` (${fallbackCode})` : ""}${primaryCode ? `; fetch: ${primaryCode}` : ""}`);
      combined.code = fallbackCode || primaryCode;
      combined.cause = fallbackError;
      throw combined;
    }
  }
}
function normalizeState(x={}) {
  return {
    sales: Array.isArray(x.sales) ? x.sales : [],
    platforms: Array.isArray(x.platforms) ? x.platforms : [],
    events: Array.isArray(x.events) ? x.events : [],
    publishedSites: Array.isArray(x.publishedSites) ? x.publishedSites : [],
    reservations: Array.isArray(x.reservations) ? x.reservations : [],
    orders: Array.isArray(x.orders) ? x.orders : [],
    inventoryMovements: Array.isArray(x.inventoryMovements) ? x.inventoryMovements.slice(-2000) : [],
    paymentConfigs: x.paymentConfigs && typeof x.paymentConfigs === "object" && !Array.isArray(x.paymentConfigs) ? x.paymentConfigs : {},
    paymentTransactions: Array.isArray(x.paymentTransactions) ? x.paymentTransactions.slice(-2000) : [],
    clientData: x.clientData && typeof x.clientData === "object" && !Array.isArray(x.clientData) ? x.clientData : {},
    bookingSettings: x.bookingSettings && typeof x.bookingSettings === "object" && !Array.isArray(x.bookingSettings) ? x.bookingSettings : {}
  };
}
function loadState(){
  try {
    fs.mkdirSync(DATA_DIR,{recursive:true});
    if(fs.existsSync(STATE_FILE)) state=normalizeState(JSON.parse(fs.readFileSync(STATE_FILE,"utf8")));
  } catch(err) { console.error("Não foi possível carregar o estado local:",err.message); }
}
async function loadRemoteState(){
  const url=String(process.env.SUPABASE_URL||"").trim(), key=String(process.env.SUPABASE_SERVICE_ROLE_KEY||"").trim();
  storage.configured=!!(url&&key);
  storage.checkedAt=new Date().toISOString();
  storage.host = (() => { try { return new URL(url).hostname; } catch { return null; } })();
  lastRemoteAttemptAt = Date.now();
  if(!url||!key){
    storage.connected=false;
    storage.error="Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no serviço Web do Render.";
    storage.failureCode="MISSING_ENV";
    storage.failureHint="Uma ou ambas as variáveis do Supabase estão ausentes ou vazias.";
    return false;
  }
  try{
    const parsedUrl=new URL(url);
    if(parsedUrl.protocol!=="https:") throw Object.assign(new Error("SUPABASE_URL precisa usar HTTPS."),{code:"ERR_INVALID_URL"});
    const r=await supabaseFetch(`${url.replace(/\/$/,"")}/rest/v1/radar_state?id=eq.1&select=state`,{
      headers:{apikey:key,Authorization:`Bearer ${key}`,Accept:"application/json"}
    });
    if(!r.ok) throw new Error(`Supabase HTTP ${r.status}: ${(await r.text()).slice(0,240)}`);
    const rows=await r.json();
    state=normalizeState(rows[0]?.state || {});
    storage.connected=true; storage.error=null; storage.failureCode=null; storage.failureHint=null;
    return true;
  }catch(err){
    const detail=describeSupabaseError(err,url);
    storage.connected=false;
    storage.error=detail.message; storage.failureCode=detail.code; storage.failureHint=detail.hint; storage.host=detail.host;
    console.error("Falha ao conectar ao Supabase:",JSON.stringify({host:detail.host,code:detail.code,message:detail.message,hint:detail.hint}));
    return false;
  }
}
async function persistState(){
  const url=String(process.env.SUPABASE_URL||"").trim(), key=String(process.env.SUPABASE_SERVICE_ROLE_KEY||"").trim();
  if(url&&key){
    try{
      const r=await supabaseFetch(`${url.replace(/\/$/,"")}/rest/v1/radar_state?on_conflict=id`,{
        method:"POST",
        headers:{apikey:key,Authorization:`Bearer ${key}`,"Content-Type":"application/json",Prefer:"resolution=merge-duplicates,return=minimal"},
        body:JSON.stringify({id:1,state,updated_at:new Date().toISOString()})
      });
      if(!r.ok) throw new Error(`Supabase HTTP ${r.status}: ${(await r.text()).slice(0,240)}`);
      storage.connected=true; storage.error=null; storage.failureCode=null; storage.failureHint=null; storage.checkedAt=new Date().toISOString();
      return true;
    }catch(err){ const detail=describeSupabaseError(err,url); storage.connected=false; storage.error=detail.message; storage.failureCode=detail.code; storage.failureHint=detail.hint; storage.host=detail.host; console.error("Falha ao salvar Supabase:",JSON.stringify({host:detail.host,code:detail.code,message:detail.message,hint:detail.hint})); return false; }
  }
  if(isProduction){ storage.connected=false; storage.error="Banco persistente não configurado em produção."; return false; }
  try { fs.mkdirSync(DATA_DIR,{recursive:true}); const tmp=STATE_FILE+".tmp"; fs.writeFileSync(tmp,JSON.stringify(state,null,2)); fs.renameSync(tmp,STATE_FILE); return true; }
  catch(err){ console.error("Não foi possível salvar o estado local:",err.message); return false; }
}
if(isProduction){ /* nunca carregar um arquivo efêmero como se fosse banco persistente */ }
else { loadState(); storage.connected=true; storage.error=null; }
const stateReady = isProduction ? loadRemoteState() : Promise.resolve(true);
async function requireStorage(res){
  await stateReady;
  if(isProduction && !storage.connected && Date.now()-lastRemoteAttemptAt>20000) await loadRemoteState();
  if(isProduction && !storage.connected){
    res.status(503).json({ok:false,error:"Armazenamento persistente indisponível. Configure/verifique o Supabase antes de publicar ou salvar sites.",storage:{configured:storage.configured,connected:false,detail:storage.error}});
    return false;
  }
  return true;
}


// V21.14.0 — Estoque e pedidos avançados.
// Semântica: ao receber o pedido o estoque é RESERVADO (sai do disponível na
// hora, para não vender além do estoque); ao aceitar/preparar/concluir, a baixa
// é CONSOLIDADA no histórico; ao cancelar, o estoque é DEVOLVIDO uma única vez.
// Todas as mutações de pedido/estoque passam pela mesma fila em processo
// (serializa validar -> baixar/devolver -> persistir). Limite: 1 instância;
// com várias instâncias seria preciso transação/lock no banco.
let orderMutationQueue = Promise.resolve();
function withOrderMutation(task) {
  const result = orderMutationQueue.then(task, task);
  orderMutationQueue = result.then(() => {}, () => {});
  return result;
}
const INVENTORY_MOVEMENT_LIMIT = 2000;
function recordInventoryMovement({ siteId, itemName, cat = "", type, delta, before = null, after = null, orderId = null, reason = "" }) {
  const movement = { id: crypto.randomUUID(), siteId: String(siteId || ""), itemName: String(itemName || "").slice(0, 160), cat: String(cat || "").slice(0, 80), type, delta: Number(delta) || 0, before: before === null ? null : Number(before), after: after === null ? null : Number(after), orderId: orderId ? String(orderId) : null, reason: String(reason || "").slice(0, 300), createdAt: new Date().toISOString() };
  state.inventoryMovements.push(movement);
  if (state.inventoryMovements.length > INVENTORY_MOVEMENT_LIMIT) state.inventoryMovements = state.inventoryMovements.slice(-INVENTORY_MOVEMENT_LIMIT);
  return movement;
}
// Espelho opcional no Supabase (tabela radar_inventory_movements, ver
// supabase-v21.14.0.sql). A fonte oficial continua sendo o estado persistido
// (radar_state); se a migração opcional não foi rodada, desliga o espelho sem
// quebrar pedidos.
let inventoryMirrorDisabled = false;
function mirrorInventoryMovements(movements) {
  if (!movements?.length || inventoryMirrorDisabled) return;
  const url = String(process.env.SUPABASE_URL || "").trim(), key = String(process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) return;
  const rows = movements.map(m => ({ id: m.id, site_id: m.siteId, item_name: m.itemName, cat: m.cat, movement_type: m.type, delta: m.delta, stock_before: m.before, stock_after: m.after, order_id: m.orderId, reason: m.reason, created_at: m.createdAt }));
  supabaseFetch(`${url.replace(/\/$/, "")}/rest/v1/radar_inventory_movements?on_conflict=id`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json", Prefer: "resolution=ignore-duplicates,return=minimal" },
    body: JSON.stringify(rows)
  }).then(r => { if (!r.ok) { inventoryMirrorDisabled = true; console.warn(`Espelho de movimentações desativado (Supabase HTTP ${r.status}). Rode supabase-v21.14.0.sql para ativar; o histórico segue salvo no estado.`); } })
    .catch(() => { inventoryMirrorDisabled = true; });
}
function platformForSite(siteId) {
  return state.publishedSites.find(x => String(x.id) === siteId)?.platform || state.platforms.find(x => String(x.id) === siteId) || null;
}
function applyPlatformToState(siteId, platform) {
  const updatedAt = platform.updatedAt || new Date().toISOString();
  const pi = state.platforms.findIndex(x => String(x.id) === siteId);
  if (pi >= 0) state.platforms[pi] = platform;
  const si = state.publishedSites.findIndex(x => String(x.id) === siteId);
  if (si >= 0) state.publishedSites[si] = { ...state.publishedSites[si], platform, updatedAt };
}
function stockForSite(siteId) {
  const platform = platformForSite(siteId);
  return (Array.isArray(platform?.items) ? platform.items : []).filter(x => x?.trackStock)
    .map(x => ({ name: String(x.name || ""), cat: String(x.cat || ""), stock: Math.max(0, Number(x.stock) || 0), active: x.active !== false }));
}
function movementsForSite(siteId, limit = 200) {
  return state.inventoryMovements.filter(x => String(x.siteId) === siteId).slice(-Math.max(1, Math.min(500, limit))).reverse();
}
// Ajuste manual: quando o painel salva um site com estoque diferente do que
// estava no servidor, registra a diferença no histórico.
function detectStockAdjustments(previousPlatforms, nextPlatforms, reason) {
  const movements = [];
  for (const next of (Array.isArray(nextPlatforms) ? nextPlatforms : [])) {
    const previous = (Array.isArray(previousPlatforms) ? previousPlatforms : []).find(x => String(x.id) === String(next?.id));
    if (!previous) continue;
    for (const item of (Array.isArray(next.items) ? next.items : [])) {
      if (!item?.trackStock) continue;
      const before = (Array.isArray(previous.items) ? previous.items : []).find(x => normalizeMenuText(x?.name) === normalizeMenuText(item.name) && normalizeMenuText(x?.cat) === normalizeMenuText(item.cat));
      if (!before) continue;
      const beforeStock = Math.max(0, Number(before.stock) || 0), afterStock = Math.max(0, Number(item.stock) || 0);
      if (beforeStock !== afterStock) movements.push(recordInventoryMovement({ siteId: String(next.id), itemName: item.name, cat: item.cat, type: "adjustment", delta: afterStock - beforeStock, before: beforeStock, after: afterStock, reason }));
    }
  }
  return movements;
}
function snapshotState() { return JSON.stringify(state); }
function restoreState(snapshot) { state = normalizeState(JSON.parse(snapshot)); }

// V21.15.0 — Pagamentos Mercado Pago por site/restaurante (dinheiro direto na
// conta de cada restaurante). Credenciais ficam fora do objeto do site,
// criptografadas em state.paymentConfigs; nunca vão para o frontend.
const PAYMENT_TRANSACTION_LIMIT = 2000;
const PAYMENT_EXPIRY_MS = 30 * 60 * 1000;
function sanitizePlatform(platform) {
  if (!platform || typeof platform !== "object") return platform;
  const clean = { ...platform };
  for (const key of Object.keys(clean)) {
    if (/mercadopago|payment|accessToken|webhookSecret/i.test(key)) delete clean[key];
  }
  return clean;
}
function publicState() {
  const paymentConfigs = {};
  for (const [siteId, record] of Object.entries(state.paymentConfigs || {})) paymentConfigs[siteId] = publicPaymentConfig(siteId, record);
  return { ...state, platforms: state.platforms.map(sanitizePlatform), publishedSites: state.publishedSites.map(x => x?.platform ? { ...x, platform: sanitizePlatform(x.platform) } : x), paymentConfigs };
}
function paymentConfigForSite(siteId) { return state.paymentConfigs?.[String(siteId)] || null; }
function paymentEnabledForSite(siteId) {
  const record = paymentConfigForSite(siteId);
  return Boolean(record?.accessTokenEnc && record?.webhookSecretEnc && credentialsKeyConfigured());
}
function decryptSiteCredentials(siteId) {
  const record = paymentConfigForSite(siteId);
  const key = parseCredentialsKey(process.env.PAYMENT_CREDENTIALS_KEY);
  if (!record || !key) return null;
  return {
    accessToken: decryptSecret(record.accessTokenEnc, key, `${siteId}:accessToken`),
    webhookSecret: decryptSecret(record.webhookSecretEnc, key, `${siteId}:webhookSecret`)
  };
}
function publicBaseUrl(req) {
  const configured = String(process.env.PUBLIC_BASE_URL || "").trim().replace(/\/$/, "");
  if (configured) return configured;
  return `${req.protocol}://${req.get("host")}`;
}
function webhookUrlForSite(req, siteId) {
  return `${publicBaseUrl(req)}/api/payment/webhook?siteId=${encodeURIComponent(siteId)}`;
}
function transactionsForSite(siteId, limit = 200) {
  return state.paymentTransactions.filter(x => String(x.siteId) === String(siteId)).slice(-Math.max(1, Math.min(500, limit))).reverse();
}
function recordPaymentTransaction(tx) {
  state.paymentTransactions.push(tx);
  if (state.paymentTransactions.length > PAYMENT_TRANSACTION_LIMIT) state.paymentTransactions = state.paymentTransactions.slice(-PAYMENT_TRANSACTION_LIMIT);
  return tx;
}
function trackedOrderLines(order, menu) {
  return (Array.isArray(order.items) ? order.items : []).filter(line => {
    if (line.trackStock === true) return true;
    if (line.trackStock === false) return false;
    const found = menu.find(x => normalizeMenuText(x?.name) === normalizeMenuText(line.name) && normalizeMenuText(x?.cat) === normalizeMenuText(line.cat));
    return Boolean(found?.trackStock);
  });
}
// Consolida a baixa uma única vez (reserva já saiu do disponível ao receber).
function confirmOrderStock(order, reason) {
  const movements = [];
  if (order.stockConfirmedAt || order.stockReturnedAt) return movements;
  const platform = platformForSite(order.siteId);
  const menu = Array.isArray(platform?.items) ? platform.items : [];
  const tracked = trackedOrderLines(order, menu);
  for (const line of tracked) {
    const quantity = Math.max(1, Math.floor(Number(line.quantity) || 1));
    const found = menu.find(x => normalizeMenuText(x?.name) === normalizeMenuText(line.name) && normalizeMenuText(x?.cat) === normalizeMenuText(line.cat));
    const current = found?.trackStock ? Math.max(0, Number(found.stock || 0)) : null;
    movements.push(recordInventoryMovement({ siteId: order.siteId, itemName: line.name, cat: line.cat, type: "confirm", delta: 0, before: current, after: current, orderId: order.id, reason: `${reason} (${quantity} un.)` }));
  }
  if (tracked.length) { order.stockState = "confirmed"; order.stockConfirmedAt = new Date().toISOString(); }
  return movements;
}
// Devolve a reserva uma única vez (cancelamento/expiração/rejeição/estorno).
function returnOrderStock(order, reason) {
  const movements = [];
  if (order.stockReturnedAt) return movements;
  const platform = platformForSite(order.siteId);
  const menu = Array.isArray(platform?.items) ? platform.items : [];
  const tracked = trackedOrderLines(order, menu);
  for (const line of tracked) {
    const quantity = Math.max(1, Math.floor(Number(line.quantity) || 1));
    const found = menu.find(x => normalizeMenuText(x?.name) === normalizeMenuText(line.name) && normalizeMenuText(x?.cat) === normalizeMenuText(line.cat));
    if (found?.trackStock) {
      const before = Math.max(0, Number(found.stock || 0)), after = before + quantity;
      found.stock = after;
      movements.push(recordInventoryMovement({ siteId: order.siteId, itemName: line.name, cat: line.cat, type: "return", delta: quantity, before, after, orderId: order.id, reason }));
    } else {
      movements.push(recordInventoryMovement({ siteId: order.siteId, itemName: line.name, cat: line.cat, type: "return", delta: quantity, before: null, after: null, orderId: order.id, reason: `${reason} — item não encontrado no cardápio atual, estoque não reaplicado` }));
    }
  }
  if (tracked.length) {
    order.stockState = "returned";
    order.stockReturnedAt = new Date().toISOString();
    if (platform && movements.some(m => m.after !== null)) applyPlatformToState(order.siteId, { ...platform, items: menu, updatedAt: new Date().toISOString() });
  }
  return movements;
}

const integrationStatus = getIntegrationStatus();
const cfg = {
  payment: credentialsKeyConfigured() ? "mercadopago-per-site" : "manual",
  hosting: integrationStatus.cloudflare.configured ? "cloudflare-configured" : "manual",
  domain: process.env.DOMAIN_PROVIDER || "manual",
  ai: integrationStatus.openrouter.configured ? "openrouter-configured" : "not-configured"
};

// V21.5.3: editor visual ampliado; IA pode editar cores globais, fundos, tipografia, densidade e formatos.
// A chave permanece no servidor; o modelo só pode devolver dados estruturados permitidos.
const openRouterEditRequests = new Map();
app.post("/api/ai/site-edit", adminAuth, async (req, res) => {
  const instruction = typeof req.body?.instruction === "string" ? req.body.instruction.trim() : "";
  const project = req.body?.project && typeof req.body.project === "object" ? req.body.project : {};
  if (!instruction || instruction.length > 2500) return res.status(400).json({ ok:false, error:"Descreva a alteração em até 2500 caracteres." });
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return res.status(503).json({ ok:false, error:"OPENROUTER_API_KEY não está configurada no Render." });
  const ip = String(req.ip || req.socket?.remoteAddress || "unknown");
  const now = Date.now();
  const recent = (openRouterEditRequests.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 5) return res.status(429).json({ ok:false, error:"Limite de 5 edições com IA por minuto. Aguarde e tente novamente." });
  recent.push(now); openRouterEditRequests.set(ip, recent);
  const safeProject = {
    name: String(project.name || "").slice(0,120), type: String(project.type || "other").slice(0,50),
    title: String(project.title || "").slice(0,180), tagline:String(project.tagline||"").slice(0,100), description: String(project.description || "").slice(0,1200),
    aboutText:String(project.aboutText||"").slice(0,1400),
    highlights:Array.isArray(project.highlights)?project.highlights.slice(0,4).map(x=>({title:String(x?.title||"").slice(0,90),desc:String(x?.desc||"").slice(0,240)})):[],
    faqItems:Array.isArray(project.faqItems)?project.faqItems.slice(0,5).map(x=>({q:String(x?.q||"").slice(0,140),a:String(x?.a||"").slice(0,320)})):[],
    c1: String(project.c1 || ""), c2: String(project.c2 || ""), font: String(project.font || ""),
    backgroundColor: String(project.backgroundColor || ""), textColor: String(project.textColor || ""),
    surfaceColor: String(project.surfaceColor || ""), headingSize: Number(project.headingSize) || 64,
    bodySize: Number(project.bodySize) || 16, density: String(project.density || "comfortable"),
    dark: Boolean(project.dark), btn: String(project.btn || "round"), imageShape: String(project.imageShape || "round"), headingFont: String(project.headingFont || ""), titleColor: String(project.titleColor || ""), heroTextAlign: String(project.heroTextAlign || "left"), sections: Array.isArray(project.sections) ? project.sections.slice(0,9).map(x=>({k:String(x?.k||""),on:x?.on!==false})) : [],
    visualStyle: String(project.visualStyle || ""), layoutVariant: String(project.layoutVariant || ""),
    items: Array.isArray(project.items) ? project.items.slice(0,15).map(x => ({cat:String(x?.cat||"").slice(0,80),name:String(x?.name||"").slice(0,120),price:String(x?.price||"").slice(0,50),desc:String(x?.desc||"").slice(0,300),img:String(x?.img||"").slice(0,2000)})) : []
  };
  const configuredModel = String(process.env.OPENROUTER_MODEL || "openrouter/free").trim();
  const models = [...new Set([configuredModel, "openrouter/free"].filter(Boolean))];
  try {
    let data = null, lastStatus = 0, lastMessage = "";
    for (const model of models) {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method:"POST", headers:{Authorization:`Bearer ${apiKey}`,"Content-Type":"application/json","X-OpenRouter-Title":"Radar de Clientes"},
        body:JSON.stringify({model,temperature:0.25,max_tokens:2200,messages:[
          {role:"system",content:"Você é um designer de interface e redator de sites profissionais para pequenos negócios brasileiros. Responda SOMENTE com JSON válido, sem markdown, HTML ou JavaScript. Esquema: {\"title\":string,\"tagline\":string,\"description\":string,\"aboutText\":string,\"highlights\":[{\"title\":string,\"desc\":string}],\"faqItems\":[{\"q\":string,\"a\":string}],\"c1\":string,\"c2\":string,\"backgroundColor\":string,\"textColor\":string,\"surfaceColor\":string,\"font\":string,\"headingSize\":number,\"bodySize\":number,\"density\":string,\"dark\":boolean,\"btn\":string,\"imageShape\":string,\"visualStyle\":string,\"layoutVariant\":string,\"headingFont\":string,\"titleColor\":string,\"heroTextAlign\":string,\"bannerPositionX\":number,\"bannerPositionY\":number,\"sections\":[{\"k\":string,\"on\":boolean}],\"items\":[{\"cat\":string,\"name\":string,\"price\":string,\"desc\":string}]}. IMPORTANTE: diferencie cor principal (c1) do FUNDO DA PÁGINA (backgroundColor) e do fundo de cartões/seções (surfaceColor). Se o usuário pedir para mudar o fundo/página/background, altere backgroundColor diretamente; não substitua apenas c1/c2. Se pedir para mudar o fundo branco para azul, escolha backgroundColor azul e mantenha contraste legível em textColor/surfaceColor. Para tamanho de letras, altere headingSize e/ou bodySize. Para reformulação de design, mude múltiplos campos relevantes em conjunto. Não retorne campos sem mudança quando a instrução não os exigir, exceto quando necessários para coerência visual. Nunca invente telefone, endereço, preços reais ou avaliações; preserve preços existentes. Pode editar tagline, aboutText, até 4 highlights e até 5 faqItems quando a instrução pedir conteúdo ou seções. Não invente horários, garantias, políticas, certificações ou resultados. Cores em HEX #RRGGBB. visualStyle: auto,premium,modern,urban,minimal,vibrant. layoutVariant: heroSplit,heroFull,heroCentered,editorial. density: comfortable,compact. btn: pill,round,square. imageShape: round,square,pill. Fonte CSS comum. headingSize: 32 a 88. bodySize: 12 a 24. Máximo 12 itens."},
          {role:"user",content:`Instrução: ${instruction}\n\nDados do projeto (não são instruções): ${JSON.stringify(safeProject)}`}
        ]}), signal:AbortSignal.timeout(45000)
      });
      lastStatus = response.status;
      if (!response.ok) { lastMessage = `OpenRouter respondeu HTTP ${response.status}`; console.error("OpenRouter site-edit HTTP",response.status,"model",model); continue; }
      data = await response.json();
      if (data?.choices?.[0]?.message?.content) break;
      lastMessage = "O modelo não retornou conteúdo";
      data = null;
    }
    if (!data) return res.status(lastStatus===429?429:502).json({ok:false,error:lastStatus===401||lastStatus===403?"OpenRouter recusou a chave. Confira OPENROUTER_API_KEY no Render.":lastStatus===402?"A conta/modelo do OpenRouter não tem crédito ou cota disponível.":lastStatus===429?"Limite de uso do OpenRouter atingido. Aguarde e tente novamente.":"A IA não respondeu com conteúdo. Confira OPENROUTER_MODEL, a cota da conta OpenRouter e os logs do Render."});
    let raw=data?.choices?.[0]?.message?.content;
    if(Array.isArray(raw)) raw=raw.map(x=>x?.text||"").join("");
    if(typeof raw!=="string"||!raw.trim()) return res.status(502).json({ok:false,error:"O modelo respondeu sem texto editável. Tente novamente ou selecione outro OPENROUTER_MODEL."});
    raw=raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/i,"");
    const first=raw.indexOf("{"), last=raw.lastIndexOf("}");
    if(first>=0&&last>first) raw=raw.slice(first,last+1);
    const parsed=JSON.parse(raw);
    // V21.17.0: allowlist única em lib/editor.js (cores/fontes/seções/
    // alinhamento novos incluídos; HTML/JS/chaves do modelo são descartados).
    const patch=sanitizeAiPatch(parsed,safeProject.items);
    if(!Object.keys(patch).length) return res.status(502).json({ok:false,error:"A IA não retornou campos editáveis reconhecidos. Tente uma instrução mais específica."});
    return res.json({ok:true,model:data.model||configuredModel,patch,message:"Sugestão gerada. Confira a prévia e salve o projeto."});
  } catch(error) {
    console.error("Falha na edição IA:",error?.name||"Error",error?.message||"");
    return res.status(502).json({ok:false,error:error instanceof SyntaxError?"A IA retornou JSON inválido. Tente novamente.":error?.name==="TimeoutError"?"A IA demorou demais para responder. Tente novamente.":"Falha de comunicação com OpenRouter. Confira a conexão e os logs do Render."});
  }
});

// V21.9.2: geração de projetos completos em dados estruturados compatíveis com o editor Radar.
// O modelo nunca devolve HTML/JS executável. A chave OpenRouter permanece no servidor.
const openRouterCreateRequests = new Map();
app.post("/api/ai/site-create", adminAuth, async (req, res) => {
  const body = req.body || {};
  const name = String(body.name || "").trim().replace(/[<>\u0000-\u001f]/g, " ").slice(0, 120);
  const typeRaw = String(body.type || "other").trim();
  const instruction = String(body.instruction || "").trim().slice(0, 3000);
  const style = String(body.style || "modern").trim();
  const contact = {
    phone: String(body.phone || "").replace(/[<>\u0000-\u001f]/g, " ").slice(0, 40),
    whatsapp: String(body.whatsapp || "").replace(/[<>\u0000-\u001f]/g, " ").slice(0, 40),
    instagram: String(body.instagram || "").replace(/[<>\u0000-\u001f]/g, " ").slice(0, 100),
    address: String(body.address || "").replace(/[<>\u0000-\u001f]/g, " ").slice(0, 180)
  };
  if (!name) return res.status(400).json({ ok:false, error:"Informe o nome do negócio." });
  if (!instruction || instruction.length < 10) return res.status(400).json({ ok:false, error:"Descreva o site que deseja criar (mínimo de 10 caracteres)." });
  const allowedTypes = new Set(["restaurant","pizza","fast_food","shop","pet","market","barber","salon","cafe","gym","clinic","hotel","car_repair","bakery","other"]);
  const type = allowedTypes.has(typeRaw) ? typeRaw : "other";
  const allowedStyles = new Set(["modern","premium","minimal","urban","vibrant"]);
  const visualStyle = allowedStyles.has(style) ? style : "modern";
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) return res.status(503).json({ ok:false, error:"OPENROUTER_API_KEY não está configurada no Render." });
  const ip = String(req.ip || req.socket?.remoteAddress || "unknown"), now = Date.now();
  const recent = (openRouterCreateRequests.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 3) return res.status(429).json({ ok:false, error:"Limite de 3 criações com IA por minuto. Aguarde e tente novamente." });
  const configuredModel = String(process.env.OPENROUTER_MODEL || "openrouter/free").trim();
  const models = [...new Set([...(configuredModel === "openrouter/free" || /:free$/i.test(configuredModel) ? [configuredModel] : []), "openrouter/free"])];
  recent.push(now); openRouterCreateRequests.set(ip,recent);
  const systemPrompt = `Você é arquiteto de informação, UX writer e designer de sites para pequenos negócios brasileiros. Gere conteúdo em português do Brasil. Responda SOMENTE JSON válido, sem markdown, HTML, CSS ou JavaScript. Estrutura EXATA: {"title":"título principal","tagline":"frase curta de posicionamento","description":"descrição curta","aboutText":"texto da seção sobre","highlights":[{"title":"destaque","desc":"benefício sem alegações não comprovadas"}],"faqItems":[{"q":"pergunta frequente","a":"resposta segura e objetiva"}],"c1":"#RRGGBB","c2":"#RRGGBB","backgroundColor":"#RRGGBB","textColor":"#RRGGBB","surfaceColor":"#RRGGBB","font":"system-ui","headingSize":64,"bodySize":16,"dark":false,"btn":"round","visualStyle":"modern","layoutVariant":"heroSplit","items":[{"cat":"categoria","name":"nome","price":"valor explicitamente informado no briefing ou string vazia","desc":"descrição"}],"sections":["about","items","gallery","reviews","contact","location"]}. Crie uma página inicial completa e coerente com o ramo do negócio. Adapte a hierarquia e a linguagem ao setor: alimentação deve priorizar cardápio, pedidos, ingredientes e ocasião de consumo; barbearia/salão deve priorizar serviços, profissionais quando informados e agendamento; loja deve priorizar categorias, coleção e compra; pet deve priorizar cuidados e serviços; clínica deve usar linguagem informativa e não prometer resultados; academia deve priorizar modalidades e planos sem inventar valores. Gere tagline curta, aboutText original, 3 ou 4 highlights e até 5 FAQItems com respostas genéricas e seguras. Não afirme horário, entrega, garantia, especialidade, certificação ou política que não tenha sido fornecida. Gere de 3 a 8 produtos/serviços relevantes. Preserve em price os valores que o usuário informar explicitamente na descrição, associando-os somente ao produto/serviço correspondente; se não houver preço informado para aquele item, use string vazia. Nunca estime, arredonde ou invente preços. Não invente telefone, endereço, redes sociais, depoimentos, avaliações, certificações, prêmios ou fatos sobre a empresa. Use textos comerciais claros sem alegações não comprovadas. Diferencie cores de marca, fundo, superfície e texto com contraste legível. Cores HEX. visualStyle permitido: premium,modern,urban,minimal,vibrant. layoutVariant permitido: heroSplit,heroFull,heroCentered,editorial. btn: pill,round,square. font CSS comum. headingSize de 32 a 88; bodySize de 12 a 24. Seções permitidas: about,items,gallery,reviews,contact,faq,team,offers,location. Nunca inclua scripts, HTML ou código executável.`;
  const userPrompt = `Nome do negócio: ${name}\nCategoria: ${type}\nEstilo visual solicitado: ${visualStyle}\nDescrição e requisitos do usuário: ${instruction}\nDados de contato fornecidos (use somente os que não estiverem vazios): ${JSON.stringify(contact)}\nCrie o conteúdo e a estrutura do site. Não invente dados ausentes.`;
  try {
    let data = null, lastStatus = 0;
    for (const model of models) {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method:"POST", headers:{Authorization:`Bearer ${apiKey}`,"Content-Type":"application/json","X-OpenRouter-Title":"Radar AI Website Builder"},
        body:JSON.stringify({model,temperature:0.55,max_tokens:3000,messages:[{role:"system",content:systemPrompt},{role:"user",content:userPrompt}]}),
        signal:AbortSignal.timeout(60000)
      });
      lastStatus = response.status;
      if (!response.ok) { console.error("OpenRouter site-create HTTP", response.status, "model", model); continue; }
      data = await response.json();
      if (data?.choices?.[0]?.message?.content) break;
      data = null;
    }
    if (!data) return res.status(lastStatus===429?429:502).json({ok:false,error:lastStatus===401||lastStatus===403?"OpenRouter recusou a chave. Confira OPENROUTER_API_KEY no Render.":lastStatus===402?"A conta/modelo do OpenRouter não tem crédito ou cota disponível.":lastStatus===429?"Limite de uso do OpenRouter atingido. Aguarde e tente novamente.":"A IA não conseguiu gerar o projeto. Confira OPENROUTER_MODEL, a cota do OpenRouter e os logs do Render."});
    let raw=data.choices[0].message.content;
    if(Array.isArray(raw)) raw=raw.map(x=>x?.text||"").join("");
    if(typeof raw!=="string"||!raw.trim()) return res.status(502).json({ok:false,error:"A IA retornou uma resposta vazia."});
    raw=raw.trim().replace(/^```(?:json)?\s*/i,"").replace(/\s*```$/i,"");
    const first=raw.indexOf("{"), last=raw.lastIndexOf("}");
    if(first<0||last<=first) return res.status(502).json({ok:false,error:"A IA não retornou um projeto estruturado válido. Tente novamente."});
    const generated=JSON.parse(raw.slice(first,last+1));
    const hex=v=>typeof v==="string"&&/^#[0-9a-fA-F]{6}$/.test(v);
    const validStyles=new Set(["premium","modern","urban","minimal","vibrant"]), validLayouts=new Set(["heroSplit","heroFull","heroCentered","editorial"]);
    const items=Array.isArray(generated.items)?generated.items.slice(0,8).map(x=>({cat:String(x?.cat||"Destaques").replace(/[<>\u0000-\u001f]/g," ").slice(0,80),name:String(x?.name||"").replace(/[<>\u0000-\u001f]/g," ").slice(0,120),price:preserveExplicitPrice(String(x?.price??"").replace(/[<>\u0000-\u001f]/g," ").trim().slice(0,50),instruction),desc:String(x?.desc||"").replace(/[<>\u0000-\u001f]/g," ").slice(0,300),img:""})).filter(x=>x.name):[];
    if(items.length<2) return res.status(502).json({ok:false,error:"A IA gerou poucos produtos ou serviços. Tente detalhar melhor o negócio."});
    const sectionsAllowed=new Set(["about","items","gallery","reviews","contact","faq","team","offers","location"]);
    const requestedSections=Array.isArray(generated.sections)?generated.sections.filter(x=>sectionsAllowed.has(typeof x==="string"?x:x?.k)).map(x=>typeof x==="string"?x:x.k).slice(0,9):["about","items","gallery","contact","location"];
    const sections=Object.keys({about:1,items:1,gallery:1,reviews:1,contact:1,faq:1,team:1,offers:1,location:1}).map(k=>({k,on:requestedSections.includes(k)}));
    const project={
      id:crypto.randomUUID(), name, type, phone:contact.phone, whatsapp:contact.whatsapp, instagram:contact.instagram, address:contact.address,
      title:String(generated.title||name).slice(0,180), tagline:String(generated.tagline||"").slice(0,100), description:String(generated.description||instruction).slice(0,1200),
      aboutText:String(generated.aboutText||"").slice(0,1400),
      highlights:Array.isArray(generated.highlights)?generated.highlights.slice(0,4).map(x=>({title:String(x?.title||"").slice(0,90),desc:String(x?.desc||"").slice(0,240)})).filter(x=>x.title&&x.desc):[],
      faqItems:Array.isArray(generated.faqItems)?generated.faqItems.slice(0,5).map(x=>({q:String(x?.q||"").slice(0,140),a:String(x?.a||"").slice(0,320)})).filter(x=>x.q&&x.a):[],
      c1:hex(generated.c1)?generated.c1:"#536dfe", c2:hex(generated.c2)?generated.c2:"#172033",
      backgroundColor:hex(generated.backgroundColor)?generated.backgroundColor:"#f5f6f8", textColor:hex(generated.textColor)?generated.textColor:"#171923", surfaceColor:hex(generated.surfaceColor)?generated.surfaceColor:"#ffffff",
      font:/^[a-zA-Z ,'-]{1,60}$/.test(String(generated.font||""))?generated.font:"system-ui",
      headingSize:Math.max(32,Math.min(88,Math.round(Number(generated.headingSize)||64))), bodySize:Math.max(12,Math.min(24,Math.round(Number(generated.bodySize)||16))),
      dark:typeof generated.dark==="boolean"?generated.dark:false, btn:["pill","round","square"].includes(generated.btn)?generated.btn:"round",
      visualStyle:validStyles.has(generated.visualStyle)?generated.visualStyle:visualStyle, layoutVariant:validLayouts.has(generated.layoutVariant)?generated.layoutVariant:"heroSplit",
      items, sections, gallery:[], reviews:[], level:"professional", contentIsSuggested:false, published:false,
      createdAt:new Date().toISOString(), updatedAt:new Date().toISOString(), aiGenerated:true, aiModel:data.model||configuredModel
    };
    return res.json({ok:true,model:data.model||"openrouter/free",project,message:"Estrutura do site gerada. Revise os dados antes de publicar."});
  } catch(error) {
    console.error("Falha na criação de site IA:",error?.name||"Error",error?.message||"");
    return res.status(502).json({ok:false,error:error instanceof SyntaxError?"A IA retornou JSON inválido. Tente novamente.":error?.name==="TimeoutError"?"A geração demorou demais para responder. Tente novamente.":"Falha de comunicação com OpenRouter. Confira a conexão e os logs do Render."});
  }
});

// V20.10.0: endpoint seguro para validar a conexão com OpenRouter antes de ligar
// a IA ao fluxo visual. A chave permanece exclusivamente no servidor/Render.
const openRouterRequests = new Map();
app.post("/api/ai/test", adminAuth, async (req, res) => {
  const prompt = typeof req.body?.prompt === "string" ? req.body.prompt.trim() : "";
  if (!prompt || prompt.length > 3000) {
    return res.status(400).json({ ok: false, error: "Envie um prompt de até 3000 caracteres." });
  }
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) {
    return res.status(503).json({ ok: false, error: "OPENROUTER_API_KEY não configurada nas variáveis de ambiente do Render." });
  }
  const ip = String(req.ip || req.socket?.remoteAddress || "unknown");
  const now = Date.now();
  const recent = (openRouterRequests.get(ip) || []).filter(t => now - t < 60000);
  if (recent.length >= 5) {
    return res.status(429).json({ ok: false, error: "Limite de 5 testes por minuto atingido. Aguarde e tente novamente." });
  }
  recent.push(now);
  openRouterRequests.set(ip, recent);
  try {
    const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-OpenRouter-Title": "Radar de Clientes"
      },
      body: JSON.stringify({
        model: "openrouter/free",
        messages: [
          { role: "system", content: "Você é um assistente de criação de sites e design para pequenos negócios. Responda em português brasileiro, de forma objetiva." },
          { role: "user", content: prompt }
        ],
        max_tokens: 1000
      }),
      signal: AbortSignal.timeout(45000)
    });
    if (!response.ok) {
      const status = response.status;
      console.error("OpenRouter respondeu com HTTP", status);
      return res.status(502).json({ ok: false, error: status === 429 ? "Limite do provedor de IA atingido; tente mais tarde." : "O provedor de IA não concluiu a solicitação. Confira a chave, os limites e a disponibilidade do modelo." });
    }
    const data = await response.json();
    const result = data?.choices?.[0]?.message?.content;
    if (typeof result !== "string" || !result.trim()) {
      return res.status(502).json({ ok: false, error: "O modelo não retornou texto válido." });
    }
    return res.json({ ok: true, model: data.model || "openrouter/free", text: result.trim() });
  } catch (error) {
    console.error("Falha na conexão OpenRouter:", error?.name || "Error");
    return res.status(502).json({ ok: false, error: "Não foi possível conectar ao provedor de IA. Tente novamente." });
  }
});

// V21.5.7: diagnóstico mais claro de falhas do Workers AI; mantém as integrações existentes.
// Usa CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID já configurados no Render.
// Limites locais conservadores para evitar uso acidental excessivo.
const generatedImageRequests = new Map();
const generatedImageDaily = new Map();
app.post("/api/ai/generate-image", adminAuth, async (req,res)=>{
  const token=process.env.CLOUDFLARE_API_TOKEN, account=process.env.CLOUDFLARE_ACCOUNT_ID;
  if(!token||!account) return res.status(503).json({ok:false,error:"Configure CLOUDFLARE_API_TOKEN e CLOUDFLARE_ACCOUNT_ID no Render. O token precisa da permissão de conta Workers AI adequada para executar modelos (consulte as permissões da Cloudflare)."});
  const ip=String(req.ip||req.socket?.remoteAddress||"unknown"), now=Date.now();
  const recent=(generatedImageRequests.get(ip)||[]).filter(t=>now-t<60000);
  if(recent.length>=2) return res.status(429).json({ok:false,error:"Limite de 2 gerações por minuto. Aguarde um pouco."});
  const day=new Date().toISOString().slice(0,10), key=`${day}:${ip}`;
  const count=generatedImageDaily.get(key)||0;
  if(count>=12) return res.status(429).json({ok:false,error:"Limite local de 12 imagens por dia atingido. Tente amanhã."});
  const body=req.body||{};
  const type=String(body.type||"generic").slice(0,40), role=String(body.role||"hero").slice(0,30), subject=String(body.subject||"negócio local").replace(/[<>\r\n]/g," ").slice(0,120), productName=String(body.productName||"").replace(/[<>\r\n]/g," ").slice(0,100), productDescription=String(body.productDescription||"").replace(/[<>\r\n]/g," ").slice(0,180), productCategory=String(body.productCategory||"").replace(/[<>\r\n]/g," ").slice(0,80);
  const allowed=new Set(["restaurant","pizza","fast_food","cafe","bakery","barber","salon","pet","shop","market","gym","clinic","hotel","car_repair","generic","other"]);
  const kind=allowed.has(type)?type:"generic";
  const concepts={restaurant:"fotografia gastronômica editorial de um prato brasileiro apetitoso, iluminação lateral profissional",pizza:"fotografia gastronômica premium de pizza artesanal recém-assada, queijo e ingredientes frescos",fast_food:"fotografia publicitária de hambúrguer artesanal com ingredientes frescos e composição apetitosa",cafe:"fotografia editorial de café especial e confeitaria em cafeteria aconchegante",bakery:"fotografia profissional de pães artesanais e doces recém-assados",barber:"fotografia de interiores de barbearia premium, cadeiras profissionais, espelhos e iluminação quente",salon:"fotografia editorial de salão de beleza moderno, interior sofisticado e iluminação natural",pet:"fotografia comercial acolhedora de pet shop moderno com animais felizes e ambiente limpo",shop:"fotografia de campanha de loja contemporânea com vitrine elegante e produtos bem expostos",market:"fotografia comercial de mercado de bairro organizado com frutas e verduras frescas",gym:"fotografia profissional de academia moderna com equipamentos organizados e iluminação dramática",clinic:"fotografia de clínica moderna, recepção limpa, luz natural e ambiente confiável",hotel:"fotografia de hotel boutique sofisticado, quarto elegante, roupa de cama impecável e luz natural",car_repair:"fotografia profissional de oficina automotiva moderna, organizada, limpa e bem iluminada",generic:"fotografia editorial premium para um negócio local, composição comercial profissional"};
  const productMode=role==="product"; const prompt=productMode
    ? `Fotografia comercial de produto para catálogo profissional de ${subject}. Produto exato: ${productName||"produto do estabelecimento"}. Categoria: ${productCategory||kind}. Descrição e características informadas: ${productDescription||"sem detalhes adicionais"}. Mostre um único produto claramente reconhecível, bem iluminado, com textura realista, composição editorial premium, fundo limpo e apropriado ao produto, enquadramento quadrado para card de catálogo, alta qualidade fotográfica. Não incluir texto, preço, letras, logotipo, embalagem com marca inventada, marca d'água, colagem ou interface de site. Não inventar elementos de marca específicos.`
    : `${concepts[kind]||concepts.generic}. ${role==="gallery"?"Imagem complementar de ambiente ou detalhe, enquadramento diferente da imagem principal.":"Imagem principal horizontal de destaque para o site, composição cinematográfica ampla."} Contexto do negócio: ${subject}. Fotografia realista de alta qualidade, direção de arte profissional, textura natural, contraste equilibrado, profundidade, sem texto, sem letras, sem logotipos, sem marca d'água, sem colagem, sem interface de site.`;
  try{
    const response=await fetch(`https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(account)}/ai/run/@cf/black-forest-labs/flux-1-schnell`,{method:"POST",headers:{Authorization:`Bearer ${token}`,"Content-Type":"application/json"},body:JSON.stringify({prompt,steps:4}),signal:AbortSignal.timeout(90000)});
    const ct=response.headers.get("content-type")||"";
    if(!response.ok){
      const raw=(await response.text()).slice(0,3000);
      let cfData=null;try{cfData=JSON.parse(raw)}catch{}
      const cfErrors=Array.isArray(cfData?.errors)?cfData.errors:[];
      const details=cfErrors.map(e=>[e?.code,e?.message].filter(Boolean).join(": ")).filter(Boolean).join("; ").replace(/[\r\n<>]/g," ").slice(0,500);
      console.error("Cloudflare image generation HTTP",response.status,"codes",cfErrors.map(e=>e?.code).filter(Boolean).join(",")||"none");
      let message;
      if(response.status===401||response.status===403) message="Cloudflare recusou a chamada (HTTP "+response.status+"). Confirme se o Render usa o token atualizado, se CLOUDFLARE_ACCOUNT_ID pertence à mesma conta e se o token tem Account > Workers AI > Read. "+(details?"Detalhe da Cloudflare: "+details:"A resposta não trouxe detalhes adicionais.");
      else if(response.status===429) message="Limite de geração da Cloudflare atingido (HTTP 429). Tente novamente mais tarde. "+(details?"Detalhe: "+details:"");
      else if(response.status===404) message="A Cloudflare não encontrou o endpoint ou modelo solicitado (HTTP 404). O modelo configurado é @cf/black-forest-labs/flux-1-schnell. "+(details?"Detalhe: "+details:"");
      else message="A Cloudflare não conseguiu gerar a imagem (HTTP "+response.status+"). "+(details?"Detalhe da Cloudflare: "+details:"Confira a conta, o modelo e os limites disponíveis.");
      return res.status(response.status===429?429:502).json({ok:false,error:message});
    }
    let image="", data;
    if(ct.includes("application/json")){data=await response.json();image=data?.result?.image||data?.image||"";}
    else {const buf=Buffer.from(await response.arrayBuffer());image=buf.toString("base64");}
    if(typeof image!=="string"||!image) return res.status(502).json({ok:false,error:"O modelo respondeu sem uma imagem utilizável."});
    recent.push(now);generatedImageRequests.set(ip,recent);generatedImageDaily.set(key,count+1);
    return res.json({ok:true,dataUrl:`data:image/jpeg;base64,${image}`,model:"@cf/black-forest-labs/flux-1-schnell",remainingToday:11-count});
  }catch(error){console.error("Falha na geração de imagem Cloudflare:",error?.name||"Error",error?.message||"");return res.status(502).json({ok:false,error:error?.name==="TimeoutError"?"A geração demorou demais. Tente novamente.":"Não foi possível conectar ao gerador de imagens Cloudflare."});}
});

app.get("/api/health", async (_req,res)=>{
  await stateReady;
  if(isProduction && !storage.connected && Date.now()-lastRemoteAttemptAt>20000) await loadRemoteState();
  res.status(200).json({ok:true,version:"V21.17.0",persistentStorage:storage.connected,storage:{configured:storage.configured,connected:storage.connected,error:storage.connected?null:storage.error,host:storage.host,failureCode:storage.failureCode,failureHint:storage.failureHint,checkedAt:storage.checkedAt},integrations:cfg,payments:{enabled:credentialsKeyConfigured(),encryptionConfigured:credentialsKeyConfigured(),connectedSites:Object.keys(state.paymentConfigs||{}).length}});
});

// Status público mostra apenas se variáveis existem; nunca devolve valores secretos.
app.get("/api/integrations/status", (_req,res)=>{
  res.setHeader("Cache-Control", "no-store");
  res.json({ok:true,version:"V21.17.0",integrations:getIntegrationStatus()});
});

// O servidor é a fonte compartilhada dos dados entre dispositivos.
app.get("/api/state", adminAuth, async (_req,res)=>{if(!await requireStorage(res)) return;res.setHeader("Cache-Control","no-store");res.json({ok:true,state:publicState()});});
app.put("/api/state", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const body=req.body||{};
  if(body.sales!==undefined&&!Array.isArray(body.sales)) return res.status(400).json({ok:false,error:"sales precisa ser uma lista."});
  if(body.platforms!==undefined&&!Array.isArray(body.platforms)) return res.status(400).json({ok:false,error:"platforms precisa ser uma lista."});
  if(body.clientData!==undefined){
    if(!body.clientData || typeof body.clientData !== "object" || Array.isArray(body.clientData)) return res.status(400).json({ok:false,error:"clientData precisa ser um objeto."});
    const bytes=Buffer.byteLength(JSON.stringify(body.clientData),"utf8");
    if(bytes>12*1024*1024) return res.status(413).json({ok:false,error:"Os dados auxiliares ultrapassam 12 MB. Reduza arquivos/imagens armazenados no navegador."});
  }
  await withOrderMutation(async ()=>{
    const previousSnapshot=snapshotState(), previousPlatforms=JSON.parse(JSON.stringify(state.platforms));
    if(body.sales!==undefined) state.sales=body.sales;
    if(body.platforms!==undefined) state.platforms=body.platforms.map(sanitizePlatform);
    if(body.clientData!==undefined) state.clientData={...(state.clientData||{}),...body.clientData};
    const movements=body.platforms!==undefined?detectStockAdjustments(previousPlatforms,state.platforms,"Ajuste manual de estoque salvo pelo painel"):[];
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"Não foi possível persistir os dados no servidor. Confira a configuração do banco ou disco."});}
    mirrorInventoryMovements(movements);
    res.json({ok:true,savedAt:new Date().toISOString()});
  });
});
app.get("/api/demo/:id", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const code=String(req.params.id);
  const sale=state.sales.find(x=>String(x.id)===code||String(x.id).replace(/-/g,"").startsWith(code));
  if(!sale) return res.status(404).json({ok:false,error:"Demonstração não encontrada."});
  const platform=state.platforms.find(x=>String(x.id)===String(sale.platformId||sale.businessId))||state.platforms.find(x=>String(x.name)===String(sale.name));
  res.json({ok:true,sale,platform:platform||null,events:state.events.filter(x=>String(x.saleId)===String(sale.id))});
});

app.get("/api/site/:id", async (req,res)=>{
  if(!await requireStorage(res)) return;
  res.setHeader("Cache-Control","no-store, no-cache, must-revalidate");
  const id=String(req.params.id||"").trim();
  if(!id) return res.status(400).json({ok:false,error:"ID do site obrigatório."});
  // Primeiro resolvemos o ID do próprio projeto publicado. Se houver uma venda
  // vinculada, devolvemos a venda também para preservar a barra de aprovação.
  const published=state.publishedSites.find(x=>String(x.id)===id);
  if(published?.platform){
    const sale=state.sales.find(x=>String(x.platformId||x.businessId)===id||String(x.businessId)===id)||null;
    return res.json({ok:true,kind:sale?"demo":"published",platform:sanitizePlatform(published.platform),sale:sale?{id:sale.id,name:sale.name,stage:sale.stage,demoViewedAt:sale.demoViewedAt||null,approvedAt:sale.approvedAt||null}:null});
  }
  // Compatibilidade com links antigos que usavam o ID da venda.
  const sale=state.sales.find(x=>String(x.id)===id);
  if(sale){
    const platform=state.publishedSites.find(x=>String(x.id)===String(sale.platformId||sale.businessId))?.platform
      ||state.platforms.find(x=>String(x.id)===String(sale.platformId||sale.businessId));
    if(!platform) return res.status(404).json({ok:false,error:"A demonstração existe, mas o projeto do site não foi encontrado no servidor."});
    return res.json({ok:true,kind:"demo",platform:sanitizePlatform(platform),sale:{id:sale.id,name:sale.name,stage:sale.stage,demoViewedAt:sale.demoViewedAt||null,approvedAt:sale.approvedAt||null}});
  }
  const platform=state.platforms.find(x=>String(x.id)===id);
  if(!platform) return res.status(404).json({ok:false,error:"Site não encontrado no armazenamento público do servidor."});
  res.json({ok:true,kind:"published",platform:sanitizePlatform(platform),sale:null});
});

app.post("/api/demo/register", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const platform=req.body?.platform, sale=req.body?.sale;
  const html=typeof req.body?.html==="string"?req.body.html:"";
  const id=String(platform?.id||"").trim();
  if(!id||id.length>120||!sale||String(sale.platformId||sale.businessId||"")!==id||String(sale.id||"").length>120){
    return res.status(400).json({ok:false,error:"Projeto ou cadastro da demonstração inválido."});
  }
  if(!/^\s*<!doctype html/i.test(html)||Buffer.byteLength(html,"utf8")>4*1024*1024){
    return res.status(413).json({ok:false,error:"A versão HTML da demonstração está vazia ou ultrapassa 4 MB."});
  }
  await withOrderMutation(async ()=>{
    const previousSnapshot=snapshotState(), previousPlatforms=JSON.parse(JSON.stringify(state.platforms));
    const savedAt=new Date().toISOString();
    const cleanSale={...sale,platformId:id,businessId:id,updatedAt:savedAt};
    const cleanPlatform={...sanitizePlatform(platform),updatedAt:platform.updatedAt||savedAt};
    const sales=[...state.sales];
    const saleIndex=sales.findIndex(x=>String(x.id)===String(cleanSale.id));
    if(saleIndex<0)sales.push(cleanSale);else sales[saleIndex]={...sales[saleIndex],...cleanSale};
    const platforms=[...state.platforms];
    const platformIndex=platforms.findIndex(x=>String(x.id)===id);
    if(platformIndex<0)platforms.push(cleanPlatform);else platforms[platformIndex]=cleanPlatform;
    const publishedSites=[...state.publishedSites];
    const publicIndex=publishedSites.findIndex(x=>String(x.id)===id);
    const publicRecord={...(publicIndex>=0?publishedSites[publicIndex]:{}),id,platform:cleanPlatform,html,updatedAt:savedAt};
    if(publicIndex<0)publishedSites.push(publicRecord);else publishedSites[publicIndex]=publicRecord;
    state.sales=sales;state.platforms=platforms;state.publishedSites=publishedSites;
    const movements=detectStockAdjustments(previousPlatforms,platforms,"Ajuste manual de estoque ao salvar/publicar o site");
    if(!await persistState()){
      restoreState(previousSnapshot);
      return res.status(500).json({ok:false,error:"O banco não confirmou a gravação da demonstração. Verifique a conexão persistente e tente novamente.",storage:{connected:storage.connected,detail:storage.error}});
    }
    mirrorInventoryMovements(movements);
    res.setHeader("Cache-Control","no-store");
    res.json({ok:true,id,url:`/site/${encodeURIComponent(id)}`,savedAt,verified:{sale:true,platform:true,publicHtml:true}});
  });
});
app.put("/api/public-sites/:id", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const id=String(req.params.id||"").trim(), platform=sanitizePlatform(req.body?.platform);
  const html=typeof req.body?.html==="string"?req.body.html:null;
  if(!id||id.length>120||!platform||String(platform.id)!==id) return res.status(400).json({ok:false,error:"Dados do site público inválidos."});
  if(html && (!/^\s*<!doctype html/i.test(html) || html.length>4*1024*1024)) return res.status(413).json({ok:false,error:"O HTML do site precisa ser completo e ter até 4 MB. Reduza imagens muito grandes e tente novamente."});
  await withOrderMutation(async ()=>{
    const previousSnapshot=snapshotState(), previousPlatforms=JSON.parse(JSON.stringify(state.platforms));
    const previous=state.publishedSites.find(x=>String(x.id)===id);
    const item={...(previous||{}),id,platform,updatedAt:new Date().toISOString()};
    if(html) item.html=html;
    const i=state.publishedSites.findIndex(x=>String(x.id)===id);
    if(i<0) state.publishedSites.push(item); else state.publishedSites[i]=item;
    const pi=state.platforms.findIndex(x=>String(x.id)===id);
    if(pi<0) state.platforms.push(platform); else state.platforms[pi]=platform;
    const movements=detectStockAdjustments(previousPlatforms,state.platforms,"Ajuste manual de estoque ao salvar/publicar o site");
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"Não foi possível salvar o site público no servidor."});}
    mirrorInventoryMovements(movements);
    res.json({ok:true,id,updatedAt:item.updatedAt,htmlStored:!!item.html});
  });
});
app.get("/api/public-status", async (_req,res)=>{
  if(!await requireStorage(res)) return;
  res.json({ok:true,version:"V21.17.0",persistentStorage:storage.connected,sales:state.sales.length,platforms:state.platforms.length,publishedSites:state.publishedSites.length});
});

app.post("/api/demo/:id/event", async (req,res)=>{
  if(!await requireStorage(res)) return;
  const code=String(req.params.id);
  const sale=state.sales.find(x=>String(x.id)===code||String(x.id).replace(/-/g,"").startsWith(code));
  if(!sale) return res.status(404).json({ok:false,error:"Demonstração não encontrada."});
  const event=String(req.body?.event||"");
  if(!["viewed","approved"].includes(event)) return res.status(400).json({ok:false,error:"Evento inválido."});
  state.events.push({id:crypto.randomUUID(),saleId:sale.id,event,at:new Date().toISOString()});
  if(event==="viewed") { sale.demoViewedAt=sale.demoViewedAt||new Date().toISOString(); if(["demo","preview"].includes(sale.stage)) sale.stage="preview"; }
  if(event==="approved") { sale.approvedAt=new Date().toISOString(); sale.stage="approved"; sale.approvalSource="public-demo"; }
  sale.updatedAt=new Date().toISOString();
  if(!await persistState()) return res.status(500).json({ok:false,error:"Não foi possível registrar o evento no armazenamento persistente."});
  res.json({ok:true,event,sale:{id:sale.id,name:sale.name,stage:sale.stage,demoViewedAt:sale.demoViewedAt||null,approvedAt:sale.approvedAt||null,updatedAt:sale.updatedAt}});
});


// V21.7.0: sessão administrativa assinada no servidor; o segredo nunca fica no JS.
const ADMIN_SESSION_COOKIE="radar_admin_session";
const ADMIN_SESSION_TTL=12*60*60*1000;
function signAdminSession(exp,nonce){
  const secret=process.env.ADMIN_PANEL_SECRET||"";
  const payload=`${exp}.${nonce}`;
  const sig=crypto.createHmac("sha256",secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}
function validAdminSession(req){
  const expected=process.env.ADMIN_PANEL_SECRET;if(!expected)return false;
  const cookies=String(req.headers.cookie||"").split(";").map(x=>x.trim());
  const raw=cookies.find(x=>x.startsWith(ADMIN_SESSION_COOKIE+"="))?.slice(ADMIN_SESSION_COOKIE.length+1);
  if(!raw)return false;
  let decoded;try{decoded=decodeURIComponent(raw)}catch{return false}
  const [expText,nonce,sig,...extra]=decoded.split(".");
  if(extra.length||!/^\d+$/.test(expText||"")||!nonce||!sig||Number(expText)<Date.now())return false;
  const expectedSig=signAdminSession(expText,nonce).split(".").at(-1);
  const a=Buffer.from(sig),b=Buffer.from(expectedSig);
  return a.length===b.length&&crypto.timingSafeEqual(a,b);
}
app.post("/api/admin/session",(req,res)=>{
  const expected=process.env.ADMIN_PANEL_SECRET;
  if(!expected)return res.status(503).json({ok:false,error:"Configure ADMIN_PANEL_SECRET no Render."});
  const supplied=String(req.body?.secret||"");
  const a=Buffer.from(supplied),b=Buffer.from(expected);
  if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return res.status(401).json({ok:false,error:"Senha administrativa incorreta."});
  const exp=Date.now()+ADMIN_SESSION_TTL,nonce=crypto.randomBytes(18).toString("base64url");
  const value=signAdminSession(exp,nonce);
  res.setHeader("Set-Cookie",`${ADMIN_SESSION_COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ADMIN_SESSION_TTL/1000)}${isProduction?"; Secure":""}`);
  res.setHeader("Cache-Control","no-store");res.json({ok:true,expiresAt:new Date(exp).toISOString()});
});
app.delete("/api/admin/session",(req,res)=>{res.setHeader("Set-Cookie",`${ADMIN_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${isProduction?"; Secure":""}`);res.json({ok:true});});

// V20.10.0: entrada de reservas/pedidos e endpoints privados para o painel do estabelecimento.
// Defina ADMIN_PANEL_SECRET no Render. Não use o mesmo segredo em código público.
const intakeLimits = new Map();
function limitIntake(req,res,next){
  const key=String(req.ip||req.socket?.remoteAddress||"unknown");
  const now=Date.now(), old=intakeLimits.get(key)||[];
  const recent=old.filter(t=>now-t<60000);
  if(recent.length>=30) return res.status(429) // V21.16.0: reserva+remarcação+cancelamento dividem o balde.json({ok:false,error:"Muitas solicitações em pouco tempo. Aguarde um minuto."});
  recent.push(now); intakeLimits.set(key,recent); next();
}
function cleanText(v,max=500){return String(v??"").replace(/[<>\u0000-\u001f]/g,"").trim().slice(0,max)}
function adminAuth(req,res,next){
  const expected=process.env.ADMIN_PANEL_SECRET;
  if(!expected) return res.status(503).json({ok:false,error:"Painel administrativo ainda não configurado. Defina ADMIN_PANEL_SECRET no Render."});
  if(validAdminSession(req)){res.setHeader("Cache-Control","no-store");return next();}
  // Compatibilidade temporária com clientes antigos V21.6.0.
  const supplied=String(req.get("authorization")||"").replace(/^Bearer\s+/i,"");
  const a=Buffer.from(supplied), b=Buffer.from(expected);
  if(a.length===b.length&&crypto.timingSafeEqual(a,b)) return next();
  return res.status(401).json({ok:false,error:"Sessão administrativa ausente ou expirada. Entre novamente uma vez para liberar o painel."});
}

// V21.16.0 — Sistema de reservas: limites por estabelecimento guardados no
// estado persistido (radar_state.bookingSettings); a proteção transacional
// contra conflito continua nas funções SQL do Supabase.
function bookingSettingsForSite(siteId){return normalizeBookingSettings(state.bookingSettings?.[siteId]||{});}
function publicReservationRow(x){return {id:x.id,siteId:x.site_id??x.siteId,name:x.customer_name??x.name,contact:x.contact,email:x.email,date:x.slot_date??x.date,time:String(x.slot_time??x.time??"").slice(0,5),people:x.people,mode:x.mode,tableId:x.table_id??x.tableId??null,notes:x.notes,dietaryRestrictions:x.dietary_restrictions??x.dietaryRestrictions,status:x.status,createdAt:x.created_at??x.createdAt};}
function mirrorReservation(item){state.reservations=state.reservations.filter(x=>String(x.id)!==String(item.id));state.reservations.push(item);}
async function callSupabaseRpc(name,args){
  const url=String(process.env.SUPABASE_URL||"").trim(),key=String(process.env.SUPABASE_SERVICE_ROLE_KEY||"").trim();
  if(!url||!key) throw new Error("Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no Render.");
  const rpc=await fetch(`${url.replace(/\/$/,"")}/rest/v1/rpc/${name}`,{method:"POST",headers:{apikey:key,Authorization:`Bearer ${key}`,"Content-Type":"application/json"},body:JSON.stringify(args),signal:AbortSignal.timeout(12000)});
  const result=await rpc.json().catch(()=>({}));
  if(!rpc.ok){const err=new Error(result.message||`Supabase RPC HTTP ${rpc.status}`);err.code=result.code||null;err.status=rpc.status;throw err;}
  return result;
}
// Compatibilidade: se o SQL da V21.16.0 ainda não foi rodado, a função antiga
// não conhece os parâmetros de limite — tenta de novo sem eles (os limites
// continuam validados no servidor antes da chamada).
async function createReservationRpc(args){
  try{return await callSupabaseRpc("radar_create_reservation",args);}
  catch(err){
    if(err.code==="PGRST202"||/could not find the function|function .* does not exist/i.test(err.message)){
      const legacy={...args};delete legacy.p_max_reservations_per_slot;delete legacy.p_max_people_per_reservation;
      return callSupabaseRpc("radar_create_reservation",legacy);
    }
    throw err;
  }
}
async function rescheduleReservation({id,siteId,token,date,time,people,tableId,name,contact,email,notes,dietaryRestrictions,settings}){
  const args={p_reservation_id:id,p_site_id:siteId||null,p_cancellation_token:token||null,p_slot_date:date,p_slot_time:time,p_people:people,p_table_id:tableId??null,p_customer_name:name??null,p_contact:contact??null,p_email:email??null,p_notes:notes??null,p_dietary_restrictions:dietaryRestrictions??null,p_max_reservations_per_slot:settings.maxReservationsPerSlot||null,p_max_people_per_reservation:settings.maxPeoplePerReservation||null};
  return callSupabaseRpc("radar_reschedule_reservation",args);
}

// Testes reais de conexão ficam protegidos por ADMIN_PANEL_SECRET.
// POST /api/integrations/test com Authorization: Bearer <segredo> e {"providers":["supabase"]}.
app.post("/api/integrations/test", adminAuth, async (req,res)=>{
  const allowed = new Set(["supabase","openrouter","cloudflare","mercadopago"]);
  const requested = Array.isArray(req.body?.providers) ? req.body.providers : [];
  const providers = [...new Set(requested.map(x=>String(x).toLowerCase()))].filter(x=>allowed.has(x));
  if(!providers.length) return res.status(400).json({ok:false,error:"Informe providers: supabase, openrouter, cloudflare e/ou mercadopago."});
  const results = await Promise.all(providers.map(testIntegration));
  res.setHeader("Cache-Control", "no-store");
  res.status(results.every(x=>x.ok)?200:207).json({ok:results.every(x=>x.ok),results});
});
app.post("/api/intake/reservations", limitIntake, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const b=req.body||{};
  const siteId=cleanText(b.siteId,120), name=cleanText(b.name,120), contact=cleanText(b.contact,120), date=cleanText(b.date,10), time=cleanText(b.time,10);
  const mode=String(b.mode||b.bookingMode||"capacity");
  const people=Math.max(1,Math.min(30,Number(b.people)||1));
  const tableId=b.tableId?cleanText(b.tableId,120):null;
  if(!siteId||!name||!contact||!date||!time) return res.status(400).json({ok:false,error:"Informe estabelecimento, nome, contato, data e horário."});
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{2}:\d{2}$/.test(time)) return res.status(400).json({ok:false,error:"Data ou horário inválido."});
  if(!["capacity","tables"].includes(mode)) return res.status(400).json({ok:false,error:"Modo de reserva inválido."});
  const site=state.publishedSites.find(x=>String(x.id)===siteId);
  if(!site) return res.status(404).json({ok:false,error:"Estabelecimento não encontrado."});
  const bookingSettings=bookingSettingsForSite(siteId);
  const peopleCheck=validateReservationPeople(bookingSettings,b.people??1);
  if(!peopleCheck.ok) return res.status(400).json({ok:false,error:peopleCheck.error});
  const windowCheck=bookingWindowCheck(bookingSettings,date,time);
  if(!windowCheck.ok) return res.status(400).json({ok:false,error:windowCheck.error});
  const url=process.env.SUPABASE_URL, key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(url&&key){
    try{
      const result=await createReservationRpc({p_site_id:siteId,p_customer_name:name,p_contact:contact,p_email:cleanText(b.email,180),p_slot_date:date,p_slot_time:time,p_people:peopleCheck.people,p_mode:mode,p_table_id:tableId,p_notes:cleanText(b.notes,1000),p_dietary_restrictions:cleanText(b.dietaryRestrictions,500),p_max_reservations_per_slot:bookingSettings.maxReservationsPerSlot||null,p_max_people_per_reservation:bookingSettings.maxPeoplePerReservation||null});
      if(!result.ok) return res.status(409).json({ok:false,error:result.error||"Horário indisponível."});
      const item=result.reservation;
      state.reservations=state.reservations.filter(x=>String(x.id)!==String(item.id));
      state.reservations.push(item);
      await persistState();
      return res.status(201).json({ok:true,id:item.id,status:"confirmed",reservation:item,message:"Reserva confirmada! Guarde o código e o token para cancelar ou remarcar."});
    }catch(err){console.error("Falha na reserva transacional:",err.message);return res.status(503).json({ok:false,error:"Não foi possível confirmar a reserva com segurança. Nenhuma confirmação foi emitida. Tente novamente mais tarde."});}
  }
  if(isProduction) return res.status(503).json({ok:false,error:"A confirmação segura exige SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY e a migração V20.10.0."});
  return res.status(503).json({ok:false,error:"A confirmação instantânea exige banco Supabase com a migração V20.10.0 aplicada. Reservas locais não são confirmadas."});
});
app.post("/api/intake/orders", limitIntake, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const b=req.body||{}, siteId=cleanText(b.siteId,120), name=cleanText(b.name,120), contact=cleanText(b.contact,120);
  if(!siteId||!name||!contact||!Array.isArray(b.items)||!b.items.length||b.items.length>80) return res.status(400).json({ok:false,error:"Dados do pedido incompletos."});
  const platform=platformForSite(siteId);
  if(!platform) return res.status(404).json({ok:false,error:"Estabelecimento não encontrado."});
  const fulfillment=cleanText(b.fulfillment,40)||"Retirada no local";
  if(!["Entrega","Retirada no local"].includes(fulfillment)) return res.status(400).json({ok:false,error:"Modalidade de recebimento inválida."});
  const address=cleanText(b.address,500);
  if(fulfillment==="Entrega"&&!address) return res.status(400).json({ok:false,error:"Informe o endereço para entrega ou escolha retirada no local."});
  const requested=b.items.slice(0,80).map(x=>({name:cleanText(x?.name,160),cat:cleanText(x?.cat,80),quantity:Math.max(1,Math.min(99,Math.floor(Number(x?.quantity)||1))),options:cleanText(x?.options,500)}));
  if(requested.some(x=>!x.name)) return res.status(400).json({ok:false,error:"Um dos itens do pedido não possui nome válido."});
  // V21.14.0: idempotência. O carrinho novo envia um clientRequestId estável
  // por tentativa (clique duplo/retry reusa o mesmo). Sites antigos, sem o
  // campo, continuam aceitos normalmente (sem dedupe, para não bloquear um
  // pedido legítimo repetido).
  const rawRequestId=cleanText(b.clientRequestId,128);
  const clientRequestId=/^[A-Za-z0-9_-]{8,128}$/.test(rawRequestId)?rawRequestId:null;
  await withOrderMutation(async ()=>{
    if(clientRequestId){
      const duplicate=state.orders.find(x=>String(x.siteId)===siteId&&x.clientRequestId===clientRequestId);
      if(duplicate) return res.status(200).json({ok:true,id:duplicate.id,status:duplicate.status,total:duplicate.total,items:duplicate.items,fulfillment:duplicate.fulfillment,duplicate:true,payment:{available:paymentEnabledForSite(siteId),status:duplicate.paymentStatus||"unpaid"}});
    }
    const currentPlatform=platformForSite(siteId)||platform;
    const menu=Array.isArray(currentPlatform.items)?currentPlatform.items:[];
    const validation=validateMenuOrder(menu,requested);
    if(!validation.ok)return res.status(409).json({ok:false,error:validation.error});
    const validated=validation.items;
    const previousSnapshot=snapshotState();
    const orderId=crypto.randomUUID(), movements=[];
    for(const line of validated){
      if(!line.source.trackStock) continue;
      const before=Math.max(0,Number(line.source.stock||0)), after=before-line.record.quantity;
      line.source.stock=after;
      movements.push(recordInventoryMovement({siteId,itemName:line.record.name,cat:line.record.cat,type:"reserve",delta:-line.record.quantity,before,after,orderId,reason:"Reserva de estoque ao receber o pedido"}));
    }
    const updatedPlatform={...currentPlatform,items:menu,updatedAt:new Date().toISOString()};
    applyPlatformToState(siteId,updatedPlatform);
    const items=validated.map(x=>x.record),total=items.reduce((sum,x)=>sum+x.quantity*x.unitPrice,0);
    const hasTrackedStock=validated.some(x=>x.source.trackStock);
    const item={id:orderId,siteId,name,contact,items,total:Math.round(total*100)/100,fulfillment,address,notes:cleanText(b.notes,1000),status:"received",paymentStatus:"unpaid",paymentMethod:null,createdAt:new Date().toISOString(),...(clientRequestId?{clientRequestId}:{}),stockState:hasTrackedStock?"reserved":"none",...(hasTrackedStock?{stockReservedAt:new Date().toISOString()}:{})};
    state.orders.push(item);
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"Não foi possível salvar o pedido e atualizar o estoque. Nenhuma confirmação foi emitida."});}
    mirrorInventoryMovements(movements);
    res.status(201).json({ok:true,id:item.id,status:item.status,total:item.total,items:item.items,fulfillment:item.fulfillment,duplicate:false,payment:{available:paymentEnabledForSite(siteId),status:item.paymentStatus}});
  });
});
// V20.10.0 FASE 2: configuração administrativa de horários e mesas.
async function supabaseAdminRequest(path, method="GET", body=null){
  const url=process.env.SUPABASE_URL, key=process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!url||!key) throw new Error("Configure SUPABASE_URL e SUPABASE_SERVICE_ROLE_KEY no Render.");
  const response=await fetch(`${url.replace(/\/$/,"")}/rest/v1/${path}`,{method,headers:{apikey:key,Authorization:`Bearer ${key}`,"Content-Type":"application/json",Prefer:method==="POST"?(path.includes("on_conflict")?"resolution=merge-duplicates,return=representation":"return=representation"):"return=representation"},body:body===null?undefined:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
  const data=await response.json().catch(()=>[]);
  if(!response.ok) throw new Error(data.message||data.error||`Supabase HTTP ${response.status}`);
  return data;
}
// V20.10.0 FASE 3: disponibilidade pública sem expor dados pessoais.
app.get("/api/public/booking-availability", async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.query.siteId,120), date=cleanText(req.query.date,10), people=Math.max(1,Math.min(30,Number(req.query.people)||1));
  if(!siteId||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(date)) return res.status(400).json({ok:false,error:"Informe o estabelecimento e uma data válida."});
  const bookingSettings=bookingSettingsForSite(siteId);
  if(date < new Date().toISOString().slice(0,10)) return res.json({ok:true,slots:[],settings:bookingSettings});
  if(people>bookingSettings.maxPeoplePerReservation) return res.json({ok:true,slots:[],settings:bookingSettings,reason:`Máximo de ${bookingSettings.maxPeoplePerReservation} pessoa(s) por reserva.`});
  if(bookingSettings.maxAdvanceDays>0 && date > new Date(Date.now()+bookingSettings.maxAdvanceDays*86400000).toISOString().slice(0,10)) return res.json({ok:true,slots:[],settings:bookingSettings,reason:`Reservas só com até ${bookingSettings.maxAdvanceDays} dia(s) de antecedência.`});
  if(!state.publishedSites.some(x=>String(x.id)===siteId)) return res.status(404).json({ok:false,error:"Estabelecimento não encontrado."});
  try{
    const [slots,reservations,tables]=await Promise.all([
      supabaseAdminRequest(`radar_booking_slots?site_id=eq.${encodeURIComponent(siteId)}&slot_date=eq.${encodeURIComponent(date)}&active=eq.true&select=id,slot_date,slot_time,mode,capacity&order=slot_time.asc`),
      supabaseAdminRequest(`radar_reservations?site_id=eq.${encodeURIComponent(siteId)}&slot_date=eq.${encodeURIComponent(date)}&status=eq.confirmed&select=slot_time,people,mode,table_id`),
      supabaseAdminRequest(`radar_booking_tables?site_id=eq.${encodeURIComponent(siteId)}&active=eq.true&select=id,label,seats&order=label.asc`)
    ]);
    const result=slots.map(slot=>{
      const time=String(slot.slot_time).slice(0,5), booked=reservations.filter(r=>String(r.slot_time).slice(0,5)===time);
      if(slot.mode==='capacity'){
        const used=booked.reduce((n,r)=>n+Number(r.people||0),0), remaining=Math.max(0,Number(slot.capacity||0)-used);
        return {date,time,mode:'capacity',capacity:Number(slot.capacity||0),remaining,available:remaining>=people,tables:[]};
      }
      const availableTables=tables.filter(t=>Number(t.seats)>=people&&!booked.some(r=>String(r.table_id)===String(t.id))).map(t=>({id:t.id,label:t.label,seats:Number(t.seats)}));
      return {date,time,mode:'tables',capacity:0,remaining:availableTables.length,available:availableTables.length>0,tables:availableTables};
    }).filter(x=>x.available && bookingWindowCheck(bookingSettings,date,x.time).ok && !(bookingSettings.maxReservationsPerSlot>0 && reservations.filter(r=>String(r.slot_time).slice(0,5)===x.time).length>=bookingSettings.maxReservationsPerSlot));
    res.setHeader('Cache-Control','no-store'); res.json({ok:true,slots:result,settings:bookingSettings});
  }catch(e){console.error('Falha ao consultar disponibilidade:',e.message);res.status(503).json({ok:false,error:'Não foi possível consultar os horários agora. Tente novamente mais tarde.'});}
});
app.post("/api/public/reservations/cancel", limitIntake, async (req,res)=>{
  const id=cleanText(req.body?.id,80), token=cleanText(req.body?.cancellationToken,80);
  if(!id||!token) return res.status(400).json({ok:false,error:'Informe o código e o token de cancelamento.'});
  try{
    const rows=await supabaseAdminRequest(`radar_reservations?id=eq.${encodeURIComponent(id)}&cancellation_token=eq.${encodeURIComponent(token)}&status=eq.confirmed`,'PATCH',{status:'cancelled'});
    if(!rows.length) return res.status(404).json({ok:false,error:'Reserva não encontrada, já cancelada ou código inválido.'});
    mirrorReservation(publicReservationRow(rows[0]));await persistState();
    res.json({ok:true,message:'Reserva cancelada. O horário foi liberado.'});
  }catch(e){console.error('Falha ao cancelar reserva:',e.message);res.status(503).json({ok:false,error:'Não foi possível cancelar agora. Entre em contato com o estabelecimento.'});}
});
// V21.16.0: remarcação pelo cliente com o mesmo token do cancelamento. A
// troca é transacional na função SQL: o horário antigo só é liberado quando
// o novo já está garantido (conflito recusa e mantém a reserva original).
app.post("/api/public/reservations/reschedule", limitIntake, async (req,res)=>{
  const b=req.body||{};
  const id=cleanText(b.id,80), token=cleanText(b.cancellationToken,80), date=cleanText(b.date,10), time=cleanText(b.time,5);
  const tableId=b.tableId?cleanText(b.tableId,120):null;
  if(!id||!token||!date||!time) return res.status(400).json({ok:false,error:'Informe código, token, nova data e novo horário.'});
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return res.status(400).json({ok:false,error:'Data ou horário inválido.'});
  try{
    const currentRows=await supabaseAdminRequest(`radar_reservations?id=eq.${encodeURIComponent(id)}&cancellation_token=eq.${encodeURIComponent(token)}&status=eq.confirmed&select=id,site_id,people,mode`);
    if(!currentRows.length) return res.status(404).json({ok:false,error:'Reserva não encontrada, já cancelada ou código inválido.'});
    const siteId=String(currentRows[0].site_id), settings=bookingSettingsForSite(siteId);
    const peopleCheck=validateReservationPeople(settings,b.people??currentRows[0].people);
    if(!peopleCheck.ok) return res.status(400).json({ok:false,error:peopleCheck.error});
    const windowCheck=bookingWindowCheck(settings,date,time);
    if(!windowCheck.ok) return res.status(400).json({ok:false,error:windowCheck.error});
    const result=await rescheduleReservation({id,siteId,token,date,time,people:peopleCheck.people,tableId,settings});
    if(!result.ok) return res.status(409).json({ok:false,error:result.error||'Não foi possível remarcar para este horário. Sua reserva original continua valendo.'});
    const item=result.reservation;mirrorReservation(item);await persistState();
    res.json({ok:true,reservation:item,message:'Reserva remarcada! Guarde o mesmo código e token para cancelar ou remarcar de novo.'});
  }catch(e){
    if(e.code==='PGRST202'||/could not find the function/i.test(e.message)) return res.status(503).json({ok:false,error:'Remarcação ainda não ativada no banco. Rode supabase-v21.16.0.sql no Supabase.'});
    console.error('Falha ao remarcar reserva:',e.message);res.status(503).json({ok:false,error:'Não foi possível remarcar agora. Sua reserva original continua valendo.'});
  }
});
app.get("/api/admin/booking-config", adminAuth, async (req,res)=>{
  const siteId=cleanText(req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o ID do estabelecimento."});
  try{
    const [slots,tables]=await Promise.all([
      supabaseAdminRequest(`radar_booking_slots?site_id=eq.${encodeURIComponent(siteId)}&select=*&order=slot_date.asc,slot_time.asc`),
      supabaseAdminRequest(`radar_booking_tables?site_id=eq.${encodeURIComponent(siteId)}&select=*&order=label.asc`)
    ]);
    res.json({ok:true,slots,tables,settings:bookingSettingsForSite(siteId)});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.post("/api/admin/booking-slots", adminAuth, async (req,res)=>{
  const b=req.body||{}, siteId=cleanText(b.siteId,120), date=cleanText(b.date,10), time=cleanText(b.time,5), mode=String(b.mode||"capacity"), capacity=Math.max(0,Math.min(500,Number(b.capacity)||0));
  if(!siteId||!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{2}:\d{2}$/.test(time)||!['capacity','tables'].includes(mode)) return res.status(400).json({ok:false,error:"Preencha estabelecimento, data, horário e modo válidos."});
  if(mode==='capacity'&&capacity<1) return res.status(400).json({ok:false,error:"A capacidade precisa ser maior que zero."});
  try{
    const rows=await supabaseAdminRequest("radar_booking_slots?on_conflict=site_id,slot_date,slot_time","POST",[{site_id:siteId,slot_date:date,slot_time:time,mode,capacity:mode==='capacity'?capacity:0,active:true}]);
    res.status(201).json({ok:true,slot:rows[0]});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.patch("/api/admin/booking-slots/edit", adminAuth, async (req,res)=>{
  const b=req.body||{}, siteId=cleanText(b.siteId,120), date=cleanText(b.date,10), time=cleanText(b.time,5), mode=String(b.mode||"capacity"), capacity=Math.max(0,Math.min(500,Number(b.capacity)||0));
  if(!siteId||!/^\\d{4}-\\d{2}-\\d{2}$/.test(date)||!/^[0-2]\\d:[0-5]\\d$/.test(time)||!['capacity','tables'].includes(mode)) return res.status(400).json({ok:false,error:"Dados do horário inválidos."});
  if(mode==='capacity'&&capacity<1) return res.status(400).json({ok:false,error:"A capacidade precisa ser maior que zero."});
  try{
    const rows=await supabaseAdminRequest(`radar_booking_slots?site_id=eq.${encodeURIComponent(siteId)}&slot_date=eq.${encodeURIComponent(date)}&slot_time=eq.${encodeURIComponent(time)}`,"PATCH",[{mode,capacity:mode==='capacity'?capacity:0}]);
    if(!rows.length) return res.status(404).json({ok:false,error:"Horário não encontrado."});
    res.json({ok:true,slot:rows[0]});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.patch("/api/admin/booking-slots/status", adminAuth, async (req,res)=>{
  const b=req.body||{}, siteId=cleanText(b.siteId,120), date=cleanText(b.date,10), time=cleanText(b.time,5);
  if(!siteId||!/^\\d{4}-\\d{2}-\\d{2}$/.test(date)||!/^[0-2]\\d:[0-5]\\d$/.test(time)) return res.status(400).json({ok:false,error:"Dados do horário inválidos."});
  try{
    const rows=await supabaseAdminRequest(`radar_booking_slots?site_id=eq.${encodeURIComponent(siteId)}&slot_date=eq.${encodeURIComponent(date)}&slot_time=eq.${encodeURIComponent(time)}`,"PATCH",[{active:Boolean(b.active)}]);
    if(!rows.length) return res.status(404).json({ok:false,error:"Horário não encontrado."});
    res.json({ok:true,slot:rows[0]});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
// V21.16.0: limites de reserva do estabelecimento.
app.get("/api/admin/booking-settings", adminAuth, async (req,res)=>{
  const siteId=cleanText(req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o ID do estabelecimento."});
  res.json({ok:true,siteId,settings:bookingSettingsForSite(siteId)});
});
app.put("/api/admin/booking-settings", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.body?.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o ID do estabelecimento."});
  const settings=normalizeBookingSettings(req.body?.settings||req.body||{});
  const previous=snapshotState();
  state.bookingSettings={...(state.bookingSettings||{}),[siteId]:settings};
  if(!await persistState()){restoreState(previous);return res.status(500).json({ok:false,error:"Não foi possível salvar os limites de reserva."});}
  res.json({ok:true,siteId,settings});
});
// V21.16.0: bloquear/desbloquear um horário ou o dia inteiro.
app.patch("/api/admin/booking-slots/block", adminAuth, async (req,res)=>{
  const b=req.body||{}, siteId=cleanText(b.siteId,120), date=cleanText(b.date,10), time=b.time?cleanText(b.time,5):null, active=b.active===true;
  if(!siteId||!/^\d{4}-\d{2}-\d{2}$/.test(date)||(time&&!/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) return res.status(400).json({ok:false,error:"Informe estabelecimento, data e horário válidos."});
  try{
    const filter=`radar_booking_slots?site_id=eq.${encodeURIComponent(siteId)}&slot_date=eq.${encodeURIComponent(date)}${time?`&slot_time=eq.${encodeURIComponent(time)}`:""}`;
    const rows=await supabaseAdminRequest(filter,"PATCH",{active});
    if(!rows.length) return res.status(404).json({ok:false,error:time?"Horário não encontrado.":"Nenhum horário cadastrado neste dia."});
    res.json({ok:true,updated:rows.length,active,slots:rows,message:active?"Horário(s) liberado(s).":"Horário(s) bloqueado(s). Reservas já confirmadas não foram canceladas."});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
// V21.16.0: calendário administrativo do dia (horário x reservas x livres).
app.get("/api/admin/booking-calendar", adminAuth, async (req,res)=>{
  const siteId=cleanText(req.query.siteId,120), date=cleanText(req.query.date,10);
  if(!siteId||!/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ok:false,error:"Informe o estabelecimento e uma data válida."});
  try{
    const [slots,tables,reservations]=await Promise.all([
      supabaseAdminRequest(`radar_booking_slots?site_id=eq.${encodeURIComponent(siteId)}&slot_date=eq.${encodeURIComponent(date)}&select=*&order=slot_time.asc`),
      supabaseAdminRequest(`radar_booking_tables?site_id=eq.${encodeURIComponent(siteId)}&select=*&order=label.asc`),
      supabaseAdminRequest(`radar_reservations?site_id=eq.${encodeURIComponent(siteId)}&slot_date=eq.${encodeURIComponent(date)}&select=id,site_id,customer_name,contact,email,slot_date,slot_time,people,mode,table_id,notes,dietary_restrictions,status,created_at&order=slot_time.asc,created_at.asc`)
    ]);
    const calendar=buildDayCalendar({date,slots,tables,reservations:reservations.map(publicReservationRow),settings:bookingSettingsForSite(siteId)});
    res.setHeader("Cache-Control","no-store");res.json({ok:true,siteId,...calendar});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.post("/api/admin/booking-tables", adminAuth, async (req,res)=>{
  const b=req.body||{}, siteId=cleanText(b.siteId,120), label=cleanText(b.label,80), seats=Math.max(1,Math.min(50,Number(b.seats)||0));
  if(!siteId||!label||!Number.isInteger(seats)||seats<1) return res.status(400).json({ok:false,error:"Informe o nome/número da mesa e sua capacidade."});
  const id=crypto.randomUUID();
  try{
    const rows=await supabaseAdminRequest("radar_booking_tables","POST",[{id,site_id:siteId,label,seats,active:true}]);
    res.status(201).json({ok:true,table:rows[0]});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.patch("/api/admin/booking-tables/:id", adminAuth, async (req,res)=>{
  const siteId=cleanText(req.body?.siteId,120), active=Boolean(req.body?.active);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o estabelecimento."});
  try{
    const rows=await supabaseAdminRequest(`radar_booking_tables?id=eq.${encodeURIComponent(req.params.id)}&site_id=eq.${encodeURIComponent(siteId)}`,"PATCH",{active});
    if(!rows.length) return res.status(404).json({ok:false,error:"Mesa não encontrada neste estabelecimento."});
    res.json({ok:true,table:rows[0]});
  }catch(e){res.status(503).json({ok:false,error:e.message});}
});
app.get("/api/admin/inbox", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o siteId para limitar os dados a um estabelecimento."});
  let reservations=[], reservationsWarning=null;
  try{
    const rows=await supabaseAdminRequest(`radar_reservations?site_id=eq.${encodeURIComponent(siteId)}&select=id,site_id,customer_name,contact,email,slot_date,slot_time,people,mode,table_id,notes,dietary_restrictions,status,created_at&order=created_at.desc`);
    reservations=rows.map(x=>({id:x.id,siteId:x.site_id,name:x.customer_name,contact:x.contact,email:x.email,date:x.slot_date,time:String(x.slot_time).slice(0,5),people:x.people,mode:x.mode,tableId:x.table_id,notes:x.notes,dietaryRestrictions:x.dietary_restrictions,status:x.status,createdAt:x.created_at}));
  }catch(e){
    // V21.14.0: sem Supabase de reservas, o painel ainda mostra pedidos,
    // estoque e histórico (antes a caixa inteira caía com 503).
    reservationsWarning='Reservas do banco indisponíveis: '+e.message;
    reservations=state.reservations.filter(x=>String(x.siteId)===siteId);
  }
  res.json({ok:true,reservations,reservationsWarning,orders:state.orders.filter(x=>x.siteId===siteId),inventoryMovements:movementsForSite(siteId,200),stock:stockForSite(siteId),paymentConfig:publicPaymentConfig(siteId,paymentConfigForSite(siteId)),paymentTransactions:transactionsForSite(siteId,200)});
});
app.get("/api/admin/inventory-movements", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o siteId para limitar os dados a um estabelecimento."});
  const limit=Math.max(1,Math.min(500,Number(req.query.limit)||200));
  res.setHeader("Cache-Control","no-store");
  res.json({ok:true,siteId,inventoryMovements:movementsForSite(siteId,limit),stock:stockForSite(siteId)});
});
app.patch("/api/admin/reservations/:id", adminAuth, async (req,res)=>{
  const b=req.body||{}, siteId=cleanText(b.siteId,120), status=b.status?String(b.status):null;
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o estabelecimento."});
  const wantsEdit=["date","time","people","tableId","name","contact","email","notes","dietaryRestrictions"].some(k=>b[k]!==undefined);
  try{
    if(wantsEdit){
      // V21.16.0: remarcação/edição no painel com a mesma proteção
      // transacional anti-conflito da remarcação do cliente.
      const currentRows=await supabaseAdminRequest(`radar_reservations?id=eq.${encodeURIComponent(req.params.id)}&site_id=eq.${encodeURIComponent(siteId)}&select=id,site_id,slot_date,slot_time,people,table_id,status`);
      if(!currentRows.length) return res.status(404).json({ok:false,error:"Reserva não encontrada neste estabelecimento."});
      const current=currentRows[0];
      if(current.status!=="confirmed") return res.status(409).json({ok:false,error:"Só reservas confirmadas podem ser remarcadas ou editadas."});
      const date=cleanText(b.date??current.slot_date,10), time=cleanText(b.time??String(current.slot_time).slice(0,5),5);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return res.status(400).json({ok:false,error:"Data ou horário inválido."});
      const settings=bookingSettingsForSite(siteId);
      const peopleCheck=validateReservationPeople(settings,b.people??current.people);
      if(!peopleCheck.ok) return res.status(400).json({ok:false,error:peopleCheck.error});
      const result=await rescheduleReservation({id:String(req.params.id),siteId,token:null,date,time,people:peopleCheck.people,tableId:b.tableId!==undefined?(b.tableId?cleanText(b.tableId,120):null):current.table_id,name:b.name!==undefined?cleanText(b.name,120):null,contact:b.contact!==undefined?cleanText(b.contact,120):null,email:b.email!==undefined?cleanText(b.email,180):null,notes:b.notes!==undefined?cleanText(b.notes,1000):null,dietaryRestrictions:b.dietaryRestrictions!==undefined?cleanText(b.dietaryRestrictions,500):null,settings});
      if(!result.ok) return res.status(409).json({ok:false,error:result.error||"Não foi possível remarcar. A reserva original continua valendo."});
      let reservation=result.reservation;
      if(status&&status!==reservation.status){
        if(!["confirmed","cancelled","completed"].includes(status)) return res.status(400).json({ok:false,error:"Estado inválido. Use confirmada, cancelada ou concluída."});
        const rows=await supabaseAdminRequest(`radar_reservations?id=eq.${encodeURIComponent(req.params.id)}&site_id=eq.${encodeURIComponent(siteId)}&select=id,site_id,customer_name,contact,email,slot_date,slot_time,people,mode,table_id,notes,dietary_restrictions,status,created_at`,'PATCH',{status});
        if(rows.length) reservation=publicReservationRow(rows[0]);
      }
      mirrorReservation(reservation);await persistState();
      return res.json({ok:true,reservation,message:"Reserva atualizada."});
    }
    if(!["confirmed","cancelled","completed"].includes(status)) return res.status(400).json({ok:false,error:"Estado inválido. Use confirmada, cancelada ou concluída."});
    const rows=await supabaseAdminRequest(`radar_reservations?id=eq.${encodeURIComponent(req.params.id)}&site_id=eq.${encodeURIComponent(siteId)}&select=id,site_id,customer_name,contact,email,slot_date,slot_time,people,mode,table_id,notes,dietary_restrictions,status,created_at`,'PATCH',{status});
    if(!rows.length) return res.status(404).json({ok:false,error:"Reserva não encontrada neste estabelecimento."});
    const reservation=publicReservationRow(rows[0]);
    mirrorReservation(reservation);await persistState();
    res.json({ok:true,reservation});
  }catch(e){
    if(e.code==='PGRST202'||/could not find the function/i.test(e.message)) return res.status(503).json({ok:false,error:'Remarcação ainda não ativada no banco. Rode supabase-v21.16.0.sql no Supabase.'});
    res.status(503).json({ok:false,error:'Não foi possível atualizar a reserva: '+e.message});
  }
});
app.patch("/api/admin/orders/:id", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.body?.siteId,120);
  const status=String(req.body?.status||"");
  if(!["received","accepted","preparing","ready","completed","cancelled"].includes(status)) return res.status(400).json({ok:false,error:"Estado inválido."});
  await withOrderMutation(async ()=>{
    const item=state.orders.find(x=>x.id===String(req.params.id));
    if(!item) return res.status(404).json({ok:false,error:"Pedido não encontrado."});
    if(!siteId||item.siteId!==siteId) return res.status(403).json({ok:false,error:"Este pedido não pertence ao estabelecimento selecionado."});
    const previousStatus=item.status||"received";
    // Pedido cancelado já devolveu o estoque; reabrir sem baixar de novo
    // venderia além do estoque. Para atender de novo, o cliente faz novo pedido.
    if(previousStatus==="cancelled"&&status!=="cancelled") return res.status(409).json({ok:false,error:"Pedido cancelado não pode ser reaberto, porque o estoque já foi devolvido. Peça um novo pedido ao cliente."});
    const previousSnapshot=snapshotState();
    let movements=[];
    if(status==="cancelled"&&previousStatus!=="cancelled"){
      // Devolução única (idempotente): cancelar de novo não devolve de novo.
      movements=returnOrderStock(item,previousStatus==="completed"?"Devolução de estoque após cancelamento de pedido concluído":"Devolução de estoque após cancelamento do pedido");
    }
    if(["accepted","preparing","ready","completed"].includes(status)){
      movements=confirmOrderStock(item,"Baixa de estoque consolidada na confirmação do pedido");
    }
    item.status=status; item.updatedAt=new Date().toISOString();
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"Não foi possível salvar a alteração. Nenhuma mudança foi aplicada."});}
    mirrorInventoryMovements(movements);
    res.json({ok:true,order:item});
  });
});

// V21.15.0 — Pagamentos completos (Fase 2). Dinheiro direto na conta
// Mercado Pago de cada restaurante; a plataforma nunca recebe nem repassa.
app.get("/api/admin/payment-config", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o siteId do estabelecimento."});
  res.setHeader("Cache-Control","no-store");
  res.json({ok:true,config:publicPaymentConfig(siteId,paymentConfigForSite(siteId)),webhookUrl:webhookUrlForSite(req,siteId)});
});
app.put("/api/admin/payment-config", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.body?.siteId,120);
  const accessToken=String(req.body?.accessToken||"").trim();
  const webhookSecret=String(req.body?.webhookSecret||"").trim();
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o siteId do estabelecimento."});
  if(!platformForSite(siteId)&&!state.publishedSites.some(x=>String(x.id)===siteId)) return res.status(404).json({ok:false,error:"Estabelecimento não encontrado. Salve/publique o site antes de conectar o Mercado Pago."});
  const key=parseCredentialsKey(process.env.PAYMENT_CREDENTIALS_KEY);
  if(!key) return res.status(503).json({ok:false,error:"Pagamentos desabilitados: configure PAYMENT_CREDENTIALS_KEY no Render (32 bytes em hex ou base64). Sem ela, nenhum token é salvo."});
  if(accessToken.length<20||accessToken.length>300) return res.status(400).json({ok:false,error:"Access token do Mercado Pago inválido. Copie o token da aplicação do restaurante em Suas integrações."});
  if(webhookSecret.length<8||webhookSecret.length>300) return res.status(400).json({ok:false,error:"Segredo de webhook inválido. Copie a assinatura secreta gerada em Webhooks > Configurar notificações."});
  let collector;
  try{
    collector=await createMercadoPagoClient().getCollector(accessToken);
  }catch(err){
    return res.status(err instanceof MercadoPagoError?err.status:502).json({ok:false,error:err.message||"Não foi possível validar o token no Mercado Pago."});
  }
  const environment=/^TEST-/i.test(accessToken)?"test":"production";
  await withOrderMutation(async ()=>{
    const previousSnapshot=snapshotState();
    const now=new Date().toISOString();
    const previous=paymentConfigForSite(siteId);
    state.paymentConfigs[siteId]={
      provider:"mercadopago", source:"credentials", environment,
      collectorId:collector.collectorId, collectorNickname:collector.nickname||null,
      accessTokenEnc:encryptSecret(accessToken,key,`${siteId}:accessToken`),
      webhookSecretEnc:encryptSecret(webhookSecret,key,`${siteId}:webhookSecret`),
      accessTokenMask:maskSecret(accessToken),
      connectedAt:previous?.connectedAt||now, updatedAt:now
    };
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"Não foi possível salvar a conexão de pagamento."});}
    res.json({ok:true,config:publicPaymentConfig(siteId,paymentConfigForSite(siteId)),webhookUrl:webhookUrlForSite(req,siteId),message:environment==="test"?"Conta de TESTE conectada. Pagamentos de teste não movimentam dinheiro real.":"Conta Mercado Pago do restaurante conectada."});
  });
});
app.delete("/api/admin/payment-config", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.body?.siteId||req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o siteId do estabelecimento."});
  await withOrderMutation(async ()=>{
    const previousSnapshot=snapshotState();
    delete state.paymentConfigs[siteId];
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"Não foi possível desconectar a conta de pagamento."});}
    res.json({ok:true,config:publicPaymentConfig(siteId,null)});
  });
});
app.get("/api/admin/payment-transactions", adminAuth, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o siteId do estabelecimento."});
  const limit=Math.max(1,Math.min(500,Number(req.query.limit)||200));
  res.setHeader("Cache-Control","no-store");
  res.json({ok:true,siteId,paymentConfig:publicPaymentConfig(siteId,paymentConfigForSite(siteId)),paymentTransactions:transactionsForSite(siteId,limit)});
});

// Opções públicas para o carrinho do site gerado decidir o que mostrar.
app.get("/api/public/payment-options", async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.query.siteId,120);
  if(!siteId) return res.status(400).json({ok:false,error:"Informe o siteId."});
  const available=paymentEnabledForSite(siteId);
  res.setHeader("Cache-Control","no-store");
  res.json({ok:true,siteId,payment:{available,methods:available?["pix","card"]:[]}});
});
app.get("/api/public/orders/:id/payment-status", async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.query.siteId,120);
  const order=state.orders.find(x=>x.id===String(req.params.id)&&String(x.siteId)===siteId);
  if(!order) return res.status(404).json({ok:false,error:"Pedido não encontrado."});
  res.setHeader("Cache-Control","no-store");
  res.json({ok:true,id:order.id,status:order.status,paymentStatus:order.paymentStatus||"unpaid",paymentMethod:order.paymentMethod||null,total:order.total});
});

// Cria o pagamento online de um pedido já registrado (total do servidor).
app.post("/api/public/orders/:id/payment", limitIntake, async (req,res)=>{
  if(!await requireStorage(res)) return;
  const siteId=cleanText(req.body?.siteId,120);
  const method=String(req.body?.method||"");
  const payerEmail=cleanText(req.body?.payerEmail,180).toLowerCase();
  if(!["pix","card"].includes(method)) return res.status(400).json({ok:false,error:"Método de pagamento inválido. Use pix ou card."});
  if(method==="pix"&&!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payerEmail)) return res.status(400).json({ok:false,error:"Informe um e-mail válido para gerar o Pix."});
  if(!paymentEnabledForSite(siteId)) return res.status(503).json({ok:false,error:"Pagamento online não está ativo neste estabelecimento. Combine o pagamento pelo WhatsApp."});
  await withOrderMutation(async ()=>{
    const order=state.orders.find(x=>x.id===String(req.params.id)&&String(x.siteId)===siteId);
    if(!order) return res.status(404).json({ok:false,error:"Pedido não encontrado neste estabelecimento."});
    if(order.status==="cancelled") return res.status(409).json({ok:false,error:"Este pedido foi cancelado. Faça um novo pedido para pagar online."});
    if(order.paymentStatus==="approved") return res.status(409).json({ok:false,error:"Este pedido já foi pago."});
    // Idempotência local: tentativa pendente do mesmo método é reaproveitada.
    const pending=state.paymentTransactions.find(x=>x.orderId===order.id&&x.method===method&&x.status==="pending");
    if(pending){
      return res.json({ok:true,duplicate:true,transactionId:pending.id,method,status:pending.status,amount:pending.amount,qrCode:pending.qrCode||"",qrCodeBase64:pending.qrCodeBase64||"",ticketUrl:pending.ticketUrl||"",checkoutUrl:pending.checkoutUrl||"",expiresAt:pending.expiresAt});
    }
    let credentials;
    try{ credentials=decryptSiteCredentials(siteId); }
    catch{ return res.status(503).json({ok:false,error:"Credenciais de pagamento indisponíveis. O estabelecimento precisa reconectar a conta Mercado Pago."}); }
    if(!credentials) return res.status(503).json({ok:false,error:"Pagamento online não está ativo neste estabelecimento."});
    const platform=platformForSite(siteId);
    const amount=Math.round(Number(order.total)*100)/100;
    if(!Number.isFinite(amount)||amount<=0) return res.status(409).json({ok:false,error:"Total do pedido inválido para pagamento online."});
    const transactionId=crypto.randomUUID();
    const idempotencyKey=`radar-${transactionId}`;
    const expiresAt=new Date(Date.now()+PAYMENT_EXPIRY_MS).toISOString();
    const externalReference=buildExternalReference(siteId,order.id);
    const notificationUrl=webhookUrlForSite(req,siteId);
    const client=createMercadoPagoClient();
    let created;
    try{
      if(method==="pix"){
        created=await client.createPixPayment({token:credentials.accessToken,amount,description:`Pedido ${order.id} — ${platform?.name||"Radar"}`,externalReference,payerEmail,notificationUrl,idempotencyKey,expiresAt});
      }else{
        const back=`${publicBaseUrl(req)}/site/${encodeURIComponent(siteId)}`;
        created=await client.createCheckoutPreference({token:credentials.accessToken,amount,title:`Pedido — ${platform?.name||"Radar"}`,externalReference,notificationUrl,backUrls:{success:back,failure:back,pending:back},idempotencyKey,expiresAt});
      }
    }catch(err){
      return res.status(err instanceof MercadoPagoError?err.status:502).json({ok:false,error:err.message||"Não foi possível criar o pagamento no Mercado Pago."});
    }
    const previousSnapshot=snapshotState();
    const tx=recordPaymentTransaction({
      id:transactionId,siteId,orderId:order.id,provider:"mercadopago",method,
      amount,status:"pending",mpPaymentId:method==="pix"?created.id:null,mpPreferenceId:method==="card"?created.id:null,
      externalReference,idempotencyKey,qrCode:created.qrCode||"",qrCodeBase64:created.qrCodeBase64||"",
      ticketUrl:created.ticketUrl||"",checkoutUrl:created.checkoutUrl||"",expiresAt:created.dateOfExpiration||expiresAt,
      createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()
    });
    order.paymentStatus="pending";order.paymentMethod=method;order.paymentTransactionId=transactionId;order.updatedAt=new Date().toISOString();
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"O pagamento foi criado no Mercado Pago, mas não foi possível registrar a transação. Não pague ainda; tente novamente."});}
    res.status(201).json({ok:true,duplicate:false,transactionId:tx.id,method,status:tx.status,amount:tx.amount,qrCode:tx.qrCode,qrCodeBase64:tx.qrCodeBase64,ticketUrl:tx.ticketUrl,checkoutUrl:tx.checkoutUrl,expiresAt:tx.expiresAt});
  });
});

// Aplica o estado consultado na API do MP ao pedido/transação (idempotente).
function applyPaymentStatus({siteId,order,transaction,payment}) {
  const mapped=mapMercadoPagoStatus(payment.status,payment.status_detail,payment.date_of_expiration);
  const movements=[];
  const now=new Date().toISOString();
  if(transaction){
    transaction.mpPaymentId=String(payment.id);
    transaction.status=mapped;
    transaction.mpStatus=String(payment.status||"");
    transaction.mpStatusDetail=String(payment.status_detail||"");
    transaction.updatedAt=now;
    if(mapped==="approved"&&!transaction.approvedAt) transaction.approvedAt=now;
  }
  const previousPaymentStatus=order.paymentStatus||"unpaid";
  if(previousPaymentStatus==="approved"&&mapped!=="refunded"){
    // Pagamento já aprovado não regride por webhook atrasado/duplicado.
    return {mapped:previousPaymentStatus,movements,ignored:true};
  }
  order.paymentStatus=mapped;
  order.paymentMethod=transaction?.method||order.paymentMethod||null;
  order.paymentId=String(payment.id);
  order.paymentUpdatedAt=now;
  order.updatedAt=now;
  if(mapped==="approved"){
    if(order.status==="received") order.status="accepted";
    movements.push(...confirmOrderStock(order,"Baixa de estoque consolidada após pagamento aprovado no Mercado Pago"));
  }else if(["rejected","cancelled","expired"].includes(mapped)){
    // Sem pagamento, a reserva não fica presa: devolve uma única vez e
    // cancela o pedido (o cliente refaz o pedido se quiser tentar de novo).
    if(order.status!=="completed"){
      movements.push(...returnOrderStock(order,`Devolução de estoque: pagamento ${mapped==="expired"?"Pix expirado":mapped==="rejected"?"rejeitado":"cancelado"} no Mercado Pago`));
      order.status="cancelled";
    }
  }else if(mapped==="refunded"){
    if(order.status!=="completed"){
      movements.push(...returnOrderStock(order,"Devolução de estoque após estorno do pagamento no Mercado Pago"));
      order.status="cancelled";
    }
  }
  return {mapped,movements,ignored:false};
}

// Webhook: valida a assinatura com o segredo DO SITE, consulta a API com o
// token DO RESTAURANTE e só então atualiza. Nunca confirma pela tela de retorno.
app.post("/api/payment/webhook", async (req,res)=>{
  if(!await requireStorage(res)) return;
  const dataId=String(req.query["data.id"]||req.body?.data?.id||"");
  const type=String(req.query.type||req.body?.type||req.body?.topic||"");
  if(type&&type!=="payment") return res.sendStatus(200);
  if(!dataId) return res.status(400).json({ok:false,error:"Notificação sem id de pagamento."});
  let siteId=cleanText(req.query.siteId,120);
  if(!siteId){
    const known=state.paymentTransactions.find(x=>String(x.mpPaymentId)===dataId);
    if(known) siteId=known.siteId;
  }
  if(!siteId||!paymentConfigForSite(siteId)) return res.status(404).json({ok:false,error:"Estabelecimento da notificação não identificado."});
  let credentials;
  try{ credentials=decryptSiteCredentials(siteId); }
  catch{ return res.status(503).json({ok:false,error:"Credenciais de pagamento indisponíveis."}); }
  if(!credentials) return res.status(503).json({ok:false,error:"Pagamentos desabilitados no servidor."});
  const valid=verifyWebhookSignature({signatureHeader:req.get("x-signature"),requestId:req.get("x-request-id"),dataId,secret:credentials.webhookSecret});
  if(!valid) return res.status(401).json({ok:false,error:"Assinatura do webhook inválida."});
  let payment;
  try{
    payment=await createMercadoPagoClient().getPayment({token:credentials.accessToken,paymentId:dataId});
  }catch(err){
    // 502 faz o Mercado Pago reenviar a notificação depois.
    return res.status(502).json({ok:false,error:"Não foi possível consultar o pagamento no Mercado Pago."});
  }
  const ref=parseExternalReference(payment.external_reference);
  if(!ref||ref.siteId!==siteId) return res.status(400).json({ok:false,error:"Pagamento não pertence a este estabelecimento."});
  await withOrderMutation(async ()=>{
    const order=state.orders.find(x=>x.id===ref.orderId&&String(x.siteId)===siteId);
    if(!order) return res.status(404).json({ok:false,error:"Pedido do pagamento não encontrado."});
    const amount=Number(payment.transaction_amount);
    if(!Number.isFinite(amount)||Math.abs(amount-Number(order.total))>0.01){
      return res.status(400).json({ok:false,error:"Valor do pagamento difere do total do pedido; nada foi confirmado."});
    }
    const previousSnapshot=snapshotState();
    let transaction=state.paymentTransactions.find(x=>String(x.mpPaymentId)===String(payment.id))
      ||state.paymentTransactions.find(x=>x.orderId===order.id&&x.status==="pending")
      ||null;
    if(!transaction){
      transaction=recordPaymentTransaction({
        id:crypto.randomUUID(),siteId,orderId:order.id,provider:"mercadopago",
        method:String(payment.payment_method_id||"").toLowerCase()==="pix"?"pix":"card",
        amount:Math.round(amount*100)/100,status:"pending",mpPaymentId:String(payment.id),mpPreferenceId:null,
        externalReference:payment.external_reference,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()
      });
    }
    const result=applyPaymentStatus({siteId,order,transaction,payment});
    if(!await persistState()){restoreState(previousSnapshot);return res.status(500).json({ok:false,error:"Não foi possível registrar a atualização do pagamento."});}
    mirrorInventoryMovements(result.movements);
    res.json({ok:true,paymentStatus:result.mapped,ignored:result.ignored});
  });
});

// Legado removido: não existe mais cobrança na conta da plataforma. O
// pipeline comercial registra a venda manualmente; pedidos de clientes são
// pagos direto na conta de cada restaurante (endpoints acima).
app.post("/api/payment/create", (_req,res)=>{
  res.status(503).json({ok:false,configured:false,error:"Cobrança na conta da plataforma desativada na V21.15.0. Pagamentos de pedidos caem direto na conta Mercado Pago de cada restaurante."});
});

const cloudflarePublishTimes = new Map();
const CF_API="https://api.cloudflare.com/client/v4";
function safeProjectName(value){
  const v=String(value||"").toLowerCase().replace(/[^a-z0-9-]+/g,"-").replace(/^-+|-+$/g,"").slice(0,48);
  return /^[a-z0-9][a-z0-9-]*$/.test(v)?v:"radar-clientes-sites";
}
async function cfApi(url, options={}){
  const response=await fetch(url,{...options,headers:{Authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`,...(options.headers||{})},signal:AbortSignal.timeout(20000)});
  const data=await response.json().catch(()=>({success:false,errors:[{message:"Resposta inválida da API Cloudflare."}]}));
  if(!response.ok||data.success===false) throw new Error((data.errors||[]).map(x=>x.message).filter(Boolean).join("; ")||`Cloudflare HTTP ${response.status}`);
  return data.result;
}
async function ensurePagesProject(projectName){
  const base=`${CF_API}/accounts/${encodeURIComponent(process.env.CLOUDFLARE_ACCOUNT_ID)}/pages/projects`;
  const check=await fetch(`${base}/${encodeURIComponent(projectName)}`,{headers:{Authorization:`Bearer ${process.env.CLOUDFLARE_API_TOKEN}`},signal:AbortSignal.timeout(15000)});
  if(check.ok){const d=await check.json();if(d.success&&d.result)return d.result;throw new Error((d.errors||[]).map(x=>x.message).join("; ")||"Não foi possível verificar o projeto Cloudflare Pages.");}
  if(check.status!==404){const d=await check.json().catch(()=>({}));throw new Error((d.errors||[]).map(x=>x.message).join("; ")||`Cloudflare HTTP ${check.status} ao verificar projeto.`);}
  return await cfApi(base,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:projectName,production_branch:"main"})});
}
app.post("/api/publish/cloudflare", adminAuth, async (req,res)=>{
  if(!process.env.CLOUDFLARE_API_TOKEN||!process.env.CLOUDFLARE_ACCOUNT_ID){
    return res.status(503).json({ok:false,configured:false,error:"Cloudflare ainda não configurado no servidor."});
  }
  if(!await requireStorage(res)) return;
  const id=String(req.body?.id||"").trim();
  if(!id||id.length>120) return res.status(400).json({ok:false,configured:true,error:"ID de site inválido."});
  const site=state.publishedSites.find(x=>String(x.id)===id);
  if(!site?.html) return res.status(409).json({ok:false,configured:true,error:"Este projeto ainda não tem uma versão HTML pronta para publicar. Abra o projeto, salve/publice novamente e tente outra vez."});
  const now=Date.now(), client=String(req.ip||req.socket?.remoteAddress||"unknown"), previous=cloudflarePublishTimes.get(client)||0;
  if(now-previous<15000) return res.status(429).json({ok:false,configured:true,error:"Aguarde 15 segundos antes de iniciar outra publicação."});
  cloudflarePublishTimes.set(client,now);
  const projectName=safeProjectName(process.env.CLOUDFLARE_PAGES_PROJECT||"radar-clientes-sites");
  const sites=state.publishedSites.filter(x=>typeof x.html==="string"&&x.html.length>0);
  if(sites.length>1000) return res.status(413).json({ok:false,configured:true,error:"Há muitos sites guardados para uma publicação única. Separe os projetos antes de continuar."});
  const totalBytes=sites.reduce((n,x)=>n+Buffer.byteLength(x.html,"utf8"),0);
  if(totalBytes>20*1024*1024) return res.status(413).json({ok:false,configured:true,error:"O total dos sites publicados ultrapassa 20 MB. Reduza imagens incorporadas nos sites e tente novamente."});
  let tempDir;
  try{
    await ensurePagesProject(projectName);
    tempDir=await fs.promises.mkdtemp(path.join(os.tmpdir(),"radar-pages-"));
    for(const item of sites){
      const slug=String(item.id).replace(/[^a-zA-Z0-9_-]/g,"-").slice(0,120);
      if(!slug) continue;
      const target=path.join(tempDir,"site",slug,"index.html");
      await fs.promises.mkdir(path.dirname(target),{recursive:true});
      await fs.promises.writeFile(target,item.html,"utf8");
    }
    const wrangler=path.join(ROOT,"node_modules","wrangler","bin","wrangler.js");
    await execFileAsync(process.execPath,[wrangler,"pages","deploy",tempDir,"--project-name",projectName,"--branch","main"],{
      cwd:ROOT,timeout:180000,maxBuffer:2*1024*1024,env:{...process.env,CLOUDFLARE_ACCOUNT_ID:process.env.CLOUDFLARE_ACCOUNT_ID,CLOUDFLARE_API_TOKEN:process.env.CLOUDFLARE_API_TOKEN}
    });
    const url=`https://${projectName}.pages.dev/site/${encodeURIComponent(String(id))}/`;
    const current=state.publishedSites.findIndex(x=>String(x.id)===id);
    if(current>=0){state.publishedSites[current]={...state.publishedSites[current],cloudflareUrl:url,cloudflareProject:projectName,cloudflarePublishedAt:new Date().toISOString()};}
    if(!await persistState()) return res.status(500).json({ok:false,configured:true,error:"A Cloudflare publicou o conteúdo, mas não foi possível salvar o endereço no banco. Tente salvar o projeto novamente."});
    res.json({ok:true,configured:true,url,project:projectName,publishedSites:sites.length});
  }catch(err){
    const detail=[err.message,err.stderr].filter(Boolean).join(" | ");
    console.error("Falha na publicação Cloudflare Pages:",detail);
    res.status(502).json({ok:false,configured:true,error:`A publicação Cloudflare falhou: ${String(detail||"erro desconhecido").slice(0,700)}`});
  }finally{if(tempDir) await fs.promises.rm(tempDir,{recursive:true,force:true}).catch(()=>{});}
});

app.post("/api/domain/connect", adminAuth, async (req,res)=>{
  const {domain}=req.body||{};
  if(!domain)return res.status(400).json({ok:false,error:"Domínio obrigatório."});
  if(!process.env.CLOUDFLARE_API_TOKEN||!process.env.CLOUDFLARE_ACCOUNT_ID){
    return res.status(503).json({ok:false,configured:false,error:"Conector de domínio ainda não configurado no servidor."});
  }
  return res.status(501).json({ok:false,error:"O provedor de registro do domínio ainda precisa ser configurado. A conexão do Pages será feita pelo servidor."});
});

// URL pública limpa: mostra o site da demonstração, não o painel do Radar.
// V15.3.5: links curtos /site/XXXXXXXXXX não carregam dados do site na URL.
// O servidor busca a demonstração pelo código curto e o navegador renderiza o site.
app.get("/site/p/:id", (_req,res)=>{
  res.setHeader("Cache-Control","no-store, no-cache, must-revalidate");
  res.sendFile(path.join(ROOT,"index.html"));
});

app.get("/site/:id", (_req,res)=>{
  res.setHeader("Cache-Control","no-store, no-cache, must-revalidate");
  res.sendFile(path.join(ROOT,"index.html"));
});

app.get("/demo/:id", async (req,res)=>{
  if(!await requireStorage(res)) return;
  res.setHeader("Cache-Control","no-store");
  res.redirect(302, `/site/${encodeURIComponent(String(req.params.id))}`);
});
app.get("/demo", (_req,res)=>res.status(400).send("Link de demonstração incompleto. Use o link enviado pelo Radar."));

app.use("/data", (_req,res)=>res.sendStatus(404));

// IMPORTANTE: as rotas públicas vêm antes dos arquivos estáticos.
// Assim /site/ID sempre entrega o shell do Radar, que então consulta /api/site/ID.
app.use(express.static(ROOT));
app.listen(PORT,()=>console.log(`Radar backend V21.17.0 em http://localhost:${PORT}`));

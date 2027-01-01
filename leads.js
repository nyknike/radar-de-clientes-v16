// V21.19.0 — Radar comercial inteligente (Fase 6): CRM de leads.
//
// Regras puras, sem rede e sem DOM (mesmo padrão de lib/publishing.js):
// cadastro manual/importado, deduplicação, análise de presença digital
// com pontuação transparente, oportunidades, classificação, pipeline,
// histórico de contatos, filtros e integração com o criador de sites.
//
// Ética/segurança por desenho:
// - NADA aqui busca, raspa ou coleta dados de plataformas. Tudo nasce do
//   cadastro feito/confirmado pelo usuário (manual, lista colada/CSV ou
//   empresa já encontrada na busca pública do Radar e salva por ele).
// - Ausência de informação é "não informado", nunca fato assumido. Só é
//   "confirmado ausente" quando o usuário marca isso no cadastro.
// - Nenhum contato é automático: histórico e pipeline são manuais.
// - A IA (opcional) só resume a partir dos dados cadastrados e a resposta
//   passa por allowlist (sanitizeAiLeadSummary); sem IA tudo funciona.

export const LEAD_STATUSES = [
  { id: "novo", label: "Novo" },
  { id: "contatado", label: "Contatado" },
  { id: "respondeu", label: "Respondeu" },
  { id: "proposta", label: "Proposta enviada" },
  { id: "fechou", label: "Fechou" },
  { id: "perdeu", label: "Perdeu" },
  { id: "nao_abordar", label: "Não abordar" },
];
export const LEAD_STATUS_IDS = LEAD_STATUSES.map(s => s.id);
export const LEAD_PRIORITIES = [
  { id: "alta", label: "Alta" },
  { id: "media", label: "Média" },
  { id: "baixa", label: "Baixa" },
];
export const LEAD_PRIORITY_IDS = LEAD_PRIORITIES.map(p => p.id);
export const CONTACT_CHANNELS = [
  { id: "whatsapp", label: "WhatsApp" },
  { id: "telefone", label: "Telefone" },
  { id: "instagram", label: "Instagram" },
  { id: "email", label: "E-mail" },
  { id: "presencial", label: "Presencial" },
  { id: "outro", label: "Outro" },
];
export const CONTACT_CHANNEL_IDS = CONTACT_CHANNELS.map(c => c.id);
export const LEAD_SOURCES = ["manual", "importacao", "busca-radar"];
export const LEAD_IMPORT_MAX_ROWS = 1000;
export const LEAD_HISTORY_LIMIT = 200;

// Ordem das colunas quando a lista colada/CSV NÃO tem cabeçalho.
export const LEAD_CSV_COLUMNS = [
  "nome", "segmento", "telefone", "whatsapp", "instagram", "site",
  "bairro", "endereco", "email", "nota", "avaliacoes",
  "cardapio_online", "pagamento_online", "link_pedido_instagram",
];

const SITE_TYPES = ["restaurant", "pizza", "fast_food", "shop", "pet", "market", "barber", "salon", "cafe", "gym", "clinic", "hotel", "car_repair", "bakery", "other"];
const FOOD_TYPES = new Set(["restaurant", "pizza", "fast_food", "cafe", "bakery"]);

function cleanText(value, max = 200) {
  return String(value ?? "").replace(/[<>\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}
function cleanLongText(value, max = 2000) {
  return String(value ?? "").replace(/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, " ").trim().slice(0, max);
}
export function normalizeKeyText(value) {
  return String(value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
// Telefone comparável: só dígitos, sem o 55 do Brasil quando presente.
export function normalizePhoneDigits(value) {
  let digits = String(value ?? "").replace(/\D/g, "");
  if ((digits.length === 12 || digits.length === 13) && digits.startsWith("55")) digits = digits.slice(2);
  return digits;
}
export function websiteHost(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`).hostname.toLowerCase().replace(/^www\./, "");
  } catch { return ""; }
}
export function instagramHandle(value) {
  let raw = String(value ?? "").trim();
  if (!raw) return "";
  raw = raw.replace(/^(https?:\/\/)?(www\.)?instagram\.com\//i, "").replace(/^@/, "").split(/[/?#\s]/)[0];
  return raw.toLowerCase();
}
// "não", "-", "sem site", "não tem"... = ausência CONFIRMADA pelo usuário.
const ABSENT_MARKERS = new Set(["nao", "n", "no", "-", "--", "sem", "nenhum", "nenhuma", "nao tem", "nao possui", "sem site", "sem instagram", "sem whatsapp", "inexistente"]);
function isAbsentMarker(value) {
  return ABSENT_MARKERS.has(normalizeKeyText(value));
}
// Tri-estado: "sim" | "nao" (confirmado) | "" (não informado).
export function normalizeTriState(value) {
  if (value === true) return "sim";
  if (value === false) return "nao";
  const key = normalizeKeyText(value);
  if (["sim", "s", "yes", "true", "1", "tem", "possui"].includes(key)) return "sim";
  if (["nao", "n", "no", "false", "0", "nao tem", "nao possui", "sem"].includes(key)) return "nao";
  return "";
}
function normalizeUrlField(value) {
  const raw = cleanText(value, 300);
  if (!raw) return { ok: true, value: "" };
  if (/^(javascript|data|vbscript|file):/i.test(raw)) return { ok: false, error: "Endereço inválido: use um link http/https comum." };
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
  let url;
  try { url = new URL(withScheme); } catch { return { ok: false, error: `Endereço inválido: "${raw}".` }; }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname.includes(".")) {
    return { ok: false, error: `Endereço inválido: "${raw}". Use algo como www.exemplo.com.br.` };
  }
  return { ok: true, value: url.toString() };
}
function parseRating(value) {
  if (value === null || value === undefined || String(value).trim() === "") return { ok: true, value: null };
  const num = Number(String(value).trim().replace(/\s/g, "").replace(",", "."));
  if (!Number.isFinite(num) || num < 0 || num > 5) return { ok: false, error: `Nota de avaliação inválida: "${value}" (use de 0 a 5, ex.: 4,8).` };
  return { ok: true, value: Math.round(num * 10) / 10 };
}
function parseCount(value) {
  if (value === null || value === undefined || String(value).trim() === "") return { ok: true, value: null };
  const num = Number(String(value).trim().replace(/[.\s]/g, "").replace(",", "."));
  if (!Number.isFinite(num) || num < 0 || num > 10000000) return { ok: false, error: `Quantidade de avaliações inválida: "${value}".` };
  return { ok: true, value: Math.floor(num) };
}
export function segmentToType(segment) {
  const key = normalizeKeyText(segment);
  if (!key) return "other";
  if (SITE_TYPES.includes(key.replace(/ /g, "_"))) return key.replace(/ /g, "_");
  const rules = [
    [/pizz/, "pizza"], [/restaurante|comida|almoco|jantar|churrasc|espet|marmita/, "restaurant"],
    [/lanche|hamburg|fast food|pastel|acai|sorvete/, "fast_food"], [/cafe|cafeteria|confeitaria|doce/, "cafe"],
    [/padaria|panific/, "bakery"], [/barbear|barber/, "barber"], [/salao|beleza|estetica|manicure|cabelo/, "salon"],
    [/pet|veterin|agropec/, "pet"], [/mercado|conveniencia|mercearia|supermerc/, "market"],
    [/academia|fitness|crossfit|pilates/, "gym"], [/clinica|odonto|dentista|medic|saude|fisio/, "clinic"],
    [/hotel|pousada|hostel/, "hotel"], [/oficina|mecanica|autopec|borracharia|funilaria/, "car_repair"],
    [/loja|comercio|roupa|calcado|papelaria|farmacia|otica|joalheria|moveis/, "shop"],
  ];
  for (const [pattern, type] of rules) if (pattern.test(key)) return type;
  return "other";
}

function normalizeHistoryEntry(entry) {
  if (!entry || typeof entry !== "object") return null;
  const kind = entry.kind === "status" ? "status" : "contato";
  const at = cleanText(entry.at, 40) || new Date().toISOString();
  if (Number.isNaN(Date.parse(at))) return null;
  return {
    id: cleanText(entry.id, 80) || `h-${Math.abs(hashCode(at + (entry.note || "")))}`,
    kind,
    at,
    channel: CONTACT_CHANNEL_IDS.includes(entry.channel) ? entry.channel : (kind === "status" ? "" : "outro"),
    note: cleanLongText(entry.note, 1000),
    nextStep: cleanText(entry.nextStep, 300),
    nextDate: /^\d{4}-\d{2}-\d{2}$/.test(String(entry.nextDate || "")) ? entry.nextDate : "",
    from: LEAD_STATUS_IDS.includes(entry.from) ? entry.from : "",
    to: LEAD_STATUS_IDS.includes(entry.to) ? entry.to : "",
  };
}
function hashCode(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) - hash + text.charCodeAt(i)) | 0;
  return hash;
}

// Valida/normaliza um lead. `existing` preserva id/histórico/vínculo numa
// edição; campos ausentes no input mantêm o valor existente.
export function normalizeLead(input = {}, { existing = null, now = new Date().toISOString(), id = null } = {}) {
  const src = input && typeof input === "object" ? input : {};
  const base = existing && typeof existing === "object" ? existing : {};
  const pick = (key, fallback = "") => (src[key] !== undefined ? src[key] : (base[key] !== undefined ? base[key] : fallback));

  const name = cleanText(pick("name"), 120);
  if (name.length < 2) return { ok: false, error: "Informe o nome da empresa (pelo menos 2 caracteres)." };

  const email = cleanText(pick("email"), 160).toLowerCase();
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) return { ok: false, error: `E-mail inválido: "${email}".` };

  const phone = cleanText(pick("phone"), 40);
  const whatsappRaw = cleanText(pick("whatsapp"), 40);
  for (const [label, value] of [["Telefone", phone], ["WhatsApp", whatsappRaw]]) {
    if (value && !isAbsentMarker(value)) {
      const digits = normalizePhoneDigits(value);
      if (digits.length < 8 || digits.length > 15) return { ok: false, error: `${label} inválido: "${value}" (informe DDD + número).` };
    }
  }

  const channelField = (valueKey, absentKey) => {
    const raw = cleanText(pick(valueKey), 300);
    let absent = pick(absentKey, false) === true || normalizeTriState(pick(absentKey, "")) === "sim";
    let value = raw;
    if (raw && isAbsentMarker(raw)) { absent = true; value = ""; }
    if (value) absent = false;
    return { value, absent };
  };
  const site = channelField("website", "noWebsite");
  const siteUrl = normalizeUrlField(site.value);
  if (!siteUrl.ok) return { ok: false, error: `Site: ${siteUrl.error}` };
  const menu = channelField("menuUrl", "noMenuUrl");
  const menuUrl = normalizeUrlField(menu.value);
  if (!menuUrl.ok) return { ok: false, error: `Cardápio online: ${menuUrl.error}` };
  const insta = channelField("instagram", "noInstagram");
  const whats = channelField("whatsapp", "noWhatsapp");
  const instagram = insta.value ? `@${instagramHandle(insta.value)}` : "";
  if (insta.value && instagram.length < 2) return { ok: false, error: `Instagram inválido: "${insta.value}".` };

  const rating = parseRating(pick("rating", null));
  if (!rating.ok) return rating;
  const reviews = parseCount(pick("reviewsCount", null));
  if (!reviews.ok) return reviews;

  const status = LEAD_STATUS_IDS.includes(pick("status")) ? pick("status") : (base.status || "novo");
  const priorityManual = LEAD_PRIORITY_IDS.includes(pick("priorityManual")) ? pick("priorityManual") : "";
  const segment = cleanText(pick("segment"), 80);
  const typeRaw = cleanText(pick("type"), 40);
  const type = SITE_TYPES.includes(typeRaw) ? typeRaw : segmentToType(segment || typeRaw);

  // Cardápio: URL informada implica "sim"; "não" confirmado fica em onlineMenu.
  let onlineMenu = normalizeTriState(pick("onlineMenu"));
  if (menuUrl.value) onlineMenu = "sim";
  if (menu.absent) onlineMenu = "nao";

  const history = (Array.isArray(base.history) ? base.history : [])
    .map(normalizeHistoryEntry).filter(Boolean).slice(-LEAD_HISTORY_LIMIT);

  const lead = {
    id: cleanText(base.id || id || src.id, 80),
    name,
    segment,
    type,
    phone: isAbsentMarker(phone) ? "" : phone,
    whatsapp: whats.value,
    noWhatsapp: whats.absent,
    email,
    website: siteUrl.value,
    noWebsite: site.absent,
    instagram,
    noInstagram: insta.absent,
    menuUrl: menuUrl.value,
    onlineMenu,
    onlinePayment: normalizeTriState(pick("onlinePayment")),
    instagramOrderLink: normalizeTriState(pick("instagramOrderLink")),
    rating: rating.value,
    reviewsCount: reviews.value,
    address: cleanText(pick("address"), 220),
    neighborhood: cleanText(pick("neighborhood"), 80),
    city: cleanText(pick("city"), 80),
    status,
    priorityManual,
    notes: cleanLongText(pick("notes"), 2000),
    source: LEAD_SOURCES.includes(base.source) ? base.source : (LEAD_SOURCES.includes(src.source) ? src.source : "manual"),
    siteId: cleanText(base.siteId || src.siteId, 80),
    history,
    aiSummary: base.aiSummary && typeof base.aiSummary === "object" ? base.aiSummary : null,
    lastContactAt: cleanText(base.lastContactAt, 40),
    createdAt: cleanText(base.createdAt, 40) || now,
    updatedAt: now,
  };
  return { ok: true, lead };
}

// Chaves de deduplicação: nome normalizado + telefone/WhatsApp, site ou
// Instagram normalizados (o que estiver informado).
export function leadDedupeKeys(lead) {
  const name = normalizeKeyText(lead?.name);
  if (!name) return [];
  const keys = [];
  for (const phone of [lead.phone, lead.whatsapp]) {
    const digits = normalizePhoneDigits(phone);
    if (digits.length >= 8) keys.push(`${name}|tel:${digits}`);
  }
  const host = websiteHost(lead.website);
  if (host) keys.push(`${name}|site:${host}`);
  const handle = instagramHandle(lead.instagram);
  if (handle) keys.push(`${name}|ig:${handle}`);
  const email = cleanText(lead.email, 180).toLowerCase();
  if (email) keys.push(`${name}|email:${email}`);
  if (!keys.length) keys.push(`${name}|nome`);
  return keys;
}
export function findDuplicateLead(leads, candidate, excludeId = "") {
  const candidateName = normalizeKeyText(candidate?.name);
  if (!candidateName) return null;
  const contactKeys = lead => leadDedupeKeys(lead).filter(key => !key.endsWith("|nome"));
  const candidateContacts = new Set(contactKeys(candidate));
  for (const lead of Array.isArray(leads) ? leads : []) {
    if (excludeId && String(lead.id) === String(excludeId)) continue;
    if (normalizeKeyText(lead?.name) !== candidateName) continue;
    const leadContacts = contactKeys(lead);
    // V21.20.5: mesmo nome e um dos lados sem contato = duplicado (antes
    // escapava). Mesmo nome com contatos diferentes dos dois lados NÃO
    // funde: podem ser empresas distintas (filiais/homônimas).
    if (!candidateContacts.size || !leadContacts.length) return lead;
    if (leadContacts.some(key => candidateContacts.has(key))) return lead;
  }
  return null;
}

// --- Importação de lista colada / CSV -------------------------------------
const HEADER_ALIASES = {
  nome: "name", empresa: "name", negocio: "name", name: "name", cliente: "name",
  segmento: "segment", tipo: "segment", categoria: "segment", ramo: "segment", segment: "segment",
  telefone: "phone", phone: "phone", fone: "phone", celular: "phone",
  whatsapp: "whatsapp", whats: "whatsapp", zap: "whatsapp",
  instagram: "instagram", insta: "instagram", ig: "instagram",
  site: "website", website: "website", url: "website", pagina: "website",
  bairro: "neighborhood", neighborhood: "neighborhood",
  endereco: "address", address: "address", rua: "address",
  cidade: "city", city: "city",
  email: "email", "e mail": "email", mail: "email",
  nota: "rating", avaliacao: "rating", rating: "rating", estrelas: "rating",
  avaliacoes: "reviewsCount", reviews: "reviewsCount", "qtd avaliacoes": "reviewsCount", "numero de avaliacoes": "reviewsCount",
  cardapio: "menu", "cardapio online": "menu", menu: "menu", catalogo: "menu",
  "pagamento online": "onlinePayment", pagamento: "onlinePayment", pix: "onlinePayment", "aceita pix": "onlinePayment",
  "link de pedido": "instagramOrderLink", "link pedido": "instagramOrderLink", "link pedido instagram": "instagramOrderLink", "pedido instagram": "instagramOrderLink",
  observacao: "notes", observacoes: "notes", notas: "notes", notes: "notes",
  status: "status", prioridade: "priorityManual",
};
function detectDelimiter(text) {
  const firstLine = String(text).split(/\r?\n/).find(line => line.trim()) || "";
  let inQuotes = false;
  const counts = { ";": 0, ",": 0, "\t": 0 };
  for (let i = 0; i < firstLine.length; i++) {
    const ch = firstLine[i];
    if (ch === '"') { if (inQuotes && firstLine[i + 1] === '"') i++; else inQuotes = !inQuotes; }
    else if (!inQuotes && ch in counts) counts[ch]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] > 0 ? best[0] : ";";
}
// Tokenizador CSV: aspas, aspas escapadas (""), quebra de linha dentro de
// aspas, CRLF e BOM. Linha com aspas não fechadas vira erro relatado.
export function parseCsvRows(text, delimiter) {
  const source = String(text ?? "").replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], field = "", inQuotes = false, line = 1, rowStartLine = 1, fieldQuoted = false;
  const pushField = () => { row.push(field); field = ""; fieldQuoted = false; };
  const pushRow = () => { pushField(); rows.push({ line: rowStartLine, cells: row }); row = []; };
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (inQuotes) {
      if (ch === '"') {
        if (source[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.trim() === "" && !fieldQuoted) { inQuotes = true; fieldQuoted = true; field = ""; continue; }
    if (ch === delimiter) { pushField(); continue; }
    if (ch === "\r") continue;
    if (ch === "\n") { line++; pushRow(); rowStartLine = line; continue; }
    field += ch;
  }
  if (inQuotes) return { rows, error: { line: rowStartLine, error: "Aspas não fechadas nesta linha; confira a lista e importe de novo." } };
  if (field !== "" || row.length) pushRow();
  return { rows, error: null };
}
function headerMapping(cells) {
  const mapping = cells.map(cell => HEADER_ALIASES[normalizeKeyText(cell)] || null);
  const known = mapping.filter(Boolean).length;
  const hasName = mapping.includes("name");
  // V21.20.5: cabeçalho de 1 coluna (nome/empresa) também é cabeçalho —
  // não vira lead chamado "nome".
  return hasName && (known >= 2 || cells.length === 1) ? mapping : null;
}
function rowToLeadInput(cells, mapping) {
  const input = {};
  cells.forEach((cell, index) => {
    const field = mapping[index];
    if (!field) return;
    const value = String(cell ?? "").trim();
    if (field === "menu") {
      // Cardápio pode vir como link ou como sim/não.
      if (/^(https?:\/\/|www\.)/i.test(value) || /^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(value)) input.menuUrl = value;
      else input.onlineMenu = value;
    } else if (field === "status") {
      const key = normalizeKeyText(value).replace(/ /g, "_");
      const byLabel = LEAD_STATUSES.find(s => normalizeKeyText(s.label) === normalizeKeyText(value));
      input.status = LEAD_STATUS_IDS.includes(key) ? key : (byLabel ? byLabel.id : undefined);
    } else if (field === "priorityManual") {
      const key = normalizeKeyText(value);
      input.priorityManual = LEAD_PRIORITY_IDS.includes(key) ? key : undefined;
    } else {
      input[field] = value;
    }
  });
  return input;
}
// Importa sem derrubar tudo por uma linha ruim: devolve criados,
// duplicados e erros por linha.
export function importLeads(existingLeads, text, { now = new Date().toISOString(), idGen = null } = {}) {
  const raw = String(text ?? "");
  if (!raw.trim()) return { ok: false, error: "Cole a lista de empresas ou envie um arquivo CSV." };
  const delimiter = detectDelimiter(raw);
  const { rows, error: parseError } = parseCsvRows(raw, delimiter);
  const errors = parseError ? [parseError] : [];
  const dataRows = rows.filter(r => r.cells.some(cell => String(cell).trim() !== ""));
  if (!dataRows.length) return { ok: false, error: "Nenhuma linha válida encontrada na lista.", errors };

  let mapping = headerMapping(dataRows[0].cells);
  let bodyRows = dataRows;
  if (mapping) bodyRows = dataRows.slice(1);
  else mapping = LEAD_CSV_COLUMNS.map(column => HEADER_ALIASES[column] || column);
  if (bodyRows.length > LEAD_IMPORT_MAX_ROWS) {
    return { ok: false, error: `A lista tem ${bodyRows.length} linhas; o limite por importação é ${LEAD_IMPORT_MAX_ROWS}. Divida em partes.` };
  }

  const pool = [...(Array.isArray(existingLeads) ? existingLeads : [])];
  const created = [], duplicates = [];
  let counter = 0;
  for (const { line, cells } of bodyRows) {
    if (cells.length > mapping.length && cells.slice(mapping.length).some(cell => String(cell).trim() !== "")) {
      errors.push({ line, error: `Colunas a mais (${cells.length}); esperado até ${mapping.length}. Confira separadores/aspas.` });
      continue;
    }
    const input = rowToLeadInput(cells, mapping);
    const normalized = normalizeLead({ ...input, source: "importacao" }, { now, id: idGen ? idGen() : `lead-import-${++counter}` });
    if (!normalized.ok) { errors.push({ line, error: normalized.error }); continue; }
    const duplicate = findDuplicateLead(pool, normalized.lead);
    if (duplicate) {
      duplicates.push({ line, name: normalized.lead.name, existingId: duplicate.id, existingName: duplicate.name });
      continue;
    }
    pool.push(normalized.lead);
    created.push(normalized.lead);
  }
  return {
    ok: true,
    created,
    result: {
      totalRows: bodyRows.length,
      created: created.length,
      duplicates: duplicates.length,
      errors: errors.length,
      duplicateRows: duplicates,
      errorRows: errors.sort((a, b) => a.line - b.line),
      delimiter: delimiter === "\t" ? "tab" : delimiter,
      headerDetected: bodyRows !== dataRows,
    },
  };
}

// --- Análise de presença digital (transparente e explicável) --------------
// Pontuação de presença 0–100: só soma o que está informado no cadastro.
// "Não informado" soma 0 e é dito como não informado — nunca como fato.
export function analyzeLead(lead) {
  const items = [];
  const opportunities = [];
  const addItem = (key, label, points, max, state, reason) => items.push({ key, label, points, max, state, reason });
  const addOpportunity = (key, title, detail, weight) => opportunities.push({ key, title, detail, weight, basedOn: "cadastro" });
  const food = FOOD_TYPES.has(lead.type);

  if (lead.website) {
    const https = /^https:\/\//i.test(lead.website);
    addItem("site", "Site próprio", https ? 25 : 15, 25, "informado",
      https ? `Site informado com HTTPS (${websiteHost(lead.website)}): +25.` : `Site informado sem HTTPS (${websiteHost(lead.website)}): +15 de 25.`);
    if (!https) addOpportunity("site-sem-https", "Site sem HTTPS", "O site informado usa http (sem cadeado). Atualizar para HTTPS passa mais confiança.", 10);
  } else if (lead.noWebsite) {
    addItem("site", "Site próprio", 0, 25, "confirmado-ausente", "Confirmado no cadastro que não tem site: +0.");
    addOpportunity("sem-site", "Sem site (confirmado)", "Confirmado no cadastro que a empresa não tem site próprio: oportunidade de criar site/cardápio/catálogo.", 30);
  } else {
    addItem("site", "Site próprio", 0, 25, "nao-informado", "Site não informado no cadastro: +0 (não é prova de que não exista).");
    addOpportunity("site-nao-informado", "Site não informado", "Site não informado no cadastro. Confirmar: se realmente não tiver, é oportunidade de criar um.", 15);
  }

  if (lead.instagram) {
    addItem("instagram", "Instagram", 10, 10, "informado", `Instagram informado (${lead.instagram}): +10.`);
    if (lead.instagramOrderLink === "sim") {
      addItem("link-pedido", "Link de pedido no Instagram", 5, 5, "informado", "Link de pedido no Instagram confirmado: +5.");
    } else if (lead.instagramOrderLink === "nao") {
      addItem("link-pedido", "Link de pedido no Instagram", 0, 5, "confirmado-ausente", "Confirmado que o Instagram não tem link de pedido: +0.");
      addOpportunity("instagram-sem-link-pedido", "Instagram sem link de pedido", "Confirmado no cadastro: Instagram sem link de pedido/site na bio.", 10);
    } else {
      addItem("link-pedido", "Link de pedido no Instagram", 0, 5, "nao-informado", "Link de pedido no Instagram não informado: +0.");
      addOpportunity("link-pedido-nao-informado", "Link de pedido não informado", "Não informado se o Instagram tem link de pedido. Confirmar na bio.", 5);
    }
  } else if (lead.noInstagram) {
    addItem("instagram", "Instagram", 0, 10, "confirmado-ausente", "Confirmado no cadastro que não tem Instagram: +0.");
    addItem("link-pedido", "Link de pedido no Instagram", 0, 5, "confirmado-ausente", "Sem Instagram confirmado, sem link de pedido: +0.");
    addOpportunity("sem-instagram", "Sem Instagram (confirmado)", "Confirmado no cadastro que não tem Instagram: oportunidade de presença visual organizada.", 10);
  } else {
    addItem("instagram", "Instagram", 0, 10, "nao-informado", "Instagram não informado no cadastro: +0.");
    addItem("link-pedido", "Link de pedido no Instagram", 0, 5, "nao-informado", "Link de pedido não informado (Instagram também não): +0.");
    addOpportunity("instagram-nao-informado", "Instagram não informado", "Instagram não informado no cadastro. Confirmar se a empresa usa a rede.", 5);
  }

  if (lead.whatsapp) {
    addItem("whatsapp", "WhatsApp", 15, 15, "informado", "WhatsApp informado: +15.");
  } else if (lead.noWhatsapp) {
    addItem("whatsapp", "WhatsApp", 0, 15, "confirmado-ausente", "Confirmado no cadastro que não tem WhatsApp: +0.");
    addOpportunity("sem-whatsapp", "Sem WhatsApp (confirmado)", "Confirmado no cadastro que não tem WhatsApp para pedidos/contato.", 10);
  } else {
    addItem("whatsapp", "WhatsApp", 0, 15, "nao-informado", "WhatsApp não informado no cadastro: +0.");
    addOpportunity("whatsapp-nao-informado", "WhatsApp não informado", "WhatsApp não informado no cadastro. Confirmar o canal de pedidos.", 5);
  }

  if (lead.onlineMenu === "sim" || lead.menuUrl) {
    addItem("cardapio", "Cardápio/catálogo online", 15, 15, "informado",
      lead.menuUrl ? `Cardápio/catálogo online informado (${websiteHost(lead.menuUrl) || "link"}): +15.` : "Cardápio/catálogo online confirmado: +15.");
  } else if (lead.onlineMenu === "nao") {
    addItem("cardapio", "Cardápio/catálogo online", 0, 15, "confirmado-ausente", "Confirmado que não tem cardápio/catálogo online: +0.");
    addOpportunity("sem-cardapio-online", food ? "Sem cardápio online (confirmado)" : "Sem catálogo online (confirmado)",
      "Confirmado no cadastro que não tem cardápio/catálogo online: oportunidade direta do Radar.", food ? 20 : 12);
  } else {
    addItem("cardapio", "Cardápio/catálogo online", 0, 15, "nao-informado", "Cardápio/catálogo online não informado: +0.");
    addOpportunity("cardapio-nao-informado", food ? "Cardápio online não informado" : "Catálogo online não informado",
      "Não informado se tem cardápio/catálogo online. Confirmar: se não tiver, é oportunidade.", food ? 10 : 6);
  }

  if (lead.onlinePayment === "sim") {
    addItem("pagamento", "Pagamento online / Pix", 10, 10, "informado", "Pagamento online/Pix confirmado: +10.");
  } else if (lead.onlinePayment === "nao") {
    addItem("pagamento", "Pagamento online / Pix", 0, 10, "confirmado-ausente", "Confirmado que não aceita pagamento online/Pix: +0.");
    addOpportunity("sem-pagamento-online", "Sem pagamento online/Pix (confirmado)", "Confirmado no cadastro que não aceita Pix/pagamento online.", 15);
  } else {
    addItem("pagamento", "Pagamento online / Pix", 0, 10, "nao-informado", "Pagamento online/Pix não informado: +0.");
    addOpportunity("pagamento-nao-informado", "Pagamento online não informado", "Não informado se aceita Pix/pagamento online. Confirmar.", 7);
  }

  if (lead.rating !== null && lead.rating !== undefined) {
    const ratingPoints = Math.round((lead.rating / 5) * 7);
    const volumePoints = lead.reviewsCount >= 100 ? 3 : lead.reviewsCount >= 20 ? 2 : lead.reviewsCount >= 1 ? 1 : 0;
    addItem("avaliacoes", "Avaliações", Math.min(10, ratingPoints + volumePoints), 10, "informado",
      `Nota informada ${String(lead.rating).replace(".", ",")}: +${ratingPoints}; ${lead.reviewsCount === null || lead.reviewsCount === undefined ? "quantidade de avaliações não informada: +0" : `${lead.reviewsCount} avaliações informadas: +${volumePoints}`}.`);
    if (lead.rating < 4) addOpportunity("nota-baixa", "Nota informada abaixo de 4,0", `Nota informada no cadastro: ${String(lead.rating).replace(".", ",")}. Confirmar e entender o motivo antes de abordar.`, 5);
  } else {
    addItem("avaliacoes", "Avaliações", 0, 10, "nao-informado", "Nota/avaliações não informadas no cadastro: +0.");
  }

  if (lead.phone || lead.email) {
    addItem("contato", "Telefone/e-mail público", 5, 5, "informado",
      `${[lead.phone ? "telefone" : "", lead.email ? "e-mail" : ""].filter(Boolean).join(" e ")} informado(s): +5.`);
  } else {
    addItem("contato", "Telefone/e-mail público", 0, 5, "nao-informado", "Telefone/e-mail não informados no cadastro: +0.");
  }

  const addressPoints = (lead.address ? 3 : 0) + (lead.neighborhood || lead.city ? 2 : 0);
  addItem("endereco", "Endereço/bairro", addressPoints, 5, addressPoints ? "informado" : "nao-informado",
    lead.address || lead.neighborhood || lead.city
      ? `${lead.address ? "Endereço informado: +3" : "Endereço não informado: +0"}; ${lead.neighborhood || lead.city ? "bairro/cidade informado: +2" : "bairro/cidade não informado: +0"}.`
      : "Endereço e bairro não informados no cadastro: +0.");

  const presenceScore = items.reduce((sum, item) => sum + item.points, 0);
  const opportunityScore = opportunities.reduce((sum, opp) => sum + opp.weight, 0);
  const derivedPriority = opportunityScore >= 45 ? "alta" : opportunityScore >= 20 ? "media" : "baixa";
  const informedChecks = [
    Boolean(lead.segment), Boolean(lead.phone || lead.whatsapp), Boolean(lead.email),
    Boolean(lead.website || lead.noWebsite), Boolean(lead.instagram || lead.noInstagram),
    lead.onlineMenu !== "", lead.onlinePayment !== "",
    lead.rating !== null && lead.rating !== undefined,
    Boolean(lead.address || lead.neighborhood),
  ];
  const completeness = Math.round((informedChecks.filter(Boolean).length / informedChecks.length) * 100);
  const sortedOpportunities = opportunities.sort((a, b) => b.weight - a.weight);
  return {
    presenceScore,
    presenceMax: 100,
    items,
    opportunities: sortedOpportunities,
    opportunityScore,
    derivedPriority,
    effectivePriority: lead.priorityManual || derivedPriority,
    prioritySource: lead.priorityManual ? "manual" : "automatica",
    priorityReasons: sortedOpportunities.slice(0, 3).map(opp => `${opp.title} (+${opp.weight})`),
    completeness,
    basedOn: "cadastro",
    note: "Pontuação calculada só dos dados cadastrados/confirmados por você. \"Não informado\" não é prova de ausência.",
  };
}

export function nextStepOf(lead) {
  const entries = (Array.isArray(lead?.history) ? lead.history : [])
    .filter(entry => entry.nextDate || entry.nextStep)
    .sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const latest = entries[0];
  return latest ? { nextStep: latest.nextStep || "", nextDate: latest.nextDate || "", at: latest.at } : { nextStep: "", nextDate: "", at: "" };
}
export function enrichLead(lead) {
  return { ...lead, analysis: analyzeLead(lead), nextStep: nextStepOf(lead) };
}

const PRIORITY_ORDER = { alta: 0, media: 1, baixa: 2 };
export function filterLeads(leads, filters = {}) {
  const q = normalizeKeyText(filters.q || "");
  const status = LEAD_STATUS_IDS.includes(filters.status) ? filters.status : "";
  const priority = LEAD_PRIORITY_IDS.includes(filters.priority) ? filters.priority : "";
  const segment = normalizeKeyText(filters.segment || "");
  const neighborhood = normalizeKeyText(filters.neighborhood || "");
  const sort = ["prioridade", "presenca-menor", "presenca-maior", "recente", "nome", "proximo-passo"].includes(filters.sort)
    ? filters.sort : "prioridade";
  const enriched = (Array.isArray(leads) ? leads : []).map(enrichLead).filter(lead => {
    if (status && lead.status !== status) return false;
    if (priority && lead.analysis.effectivePriority !== priority) return false;
    if (segment && !normalizeKeyText(`${lead.segment} ${lead.type}`).includes(segment)) return false;
    if (neighborhood && !normalizeKeyText(`${lead.neighborhood} ${lead.city}`).includes(neighborhood)) return false;
    if (q) {
      const haystack = normalizeKeyText([lead.name, lead.segment, lead.neighborhood, lead.city, lead.address,
        lead.phone, lead.whatsapp, lead.email, lead.instagram, lead.website, lead.notes].join(" "));
      if (!q.split(" ").every(word => haystack.includes(word))) return false;
    }
    return true;
  });
  const byName = (a, b) => a.name.localeCompare(b.name, "pt-BR");
  const sorters = {
    "prioridade": (a, b) => PRIORITY_ORDER[a.analysis.effectivePriority] - PRIORITY_ORDER[b.analysis.effectivePriority]
      || b.analysis.opportunityScore - a.analysis.opportunityScore || byName(a, b),
    "presenca-menor": (a, b) => a.analysis.presenceScore - b.analysis.presenceScore || byName(a, b),
    "presenca-maior": (a, b) => b.analysis.presenceScore - a.analysis.presenceScore || byName(a, b),
    "recente": (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)) || byName(a, b),
    "nome": byName,
    "proximo-passo": (a, b) => (a.nextStep.nextDate || "9999-12-31").localeCompare(b.nextStep.nextDate || "9999-12-31") || byName(a, b),
  };
  return enriched.sort(sorters[sort]);
}
export function leadSummary(leads, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const rows = Array.isArray(leads) ? leads : [];
  const byStatus = Object.fromEntries(LEAD_STATUS_IDS.map(id => [id, 0]));
  const byPriority = Object.fromEntries(LEAD_PRIORITY_IDS.map(id => [id, 0]));
  let comSiteVinculado = 0, proximosVencidos = 0, proximosHoje = 0;
  for (const lead of rows) {
    if (byStatus[lead.status] !== undefined) byStatus[lead.status]++;
    byPriority[analyzeLead(lead).effectivePriority]++;
    if (lead.siteId) comSiteVinculado++;
    const { nextDate } = nextStepOf(lead);
    if (nextDate && !["fechou", "perdeu", "nao_abordar"].includes(lead.status)) {
      if (nextDate < today) proximosVencidos++;
      else if (nextDate === today) proximosHoje++;
    }
  }
  return { total: rows.length, byStatus, byPriority, comSiteVinculado, proximosVencidos, proximosHoje };
}

// --- Pipeline e histórico (tudo manual) -----------------------------------
export function validateContact(input = {}) {
  const channel = CONTACT_CHANNEL_IDS.includes(input.channel) ? input.channel : "";
  if (!channel) return { ok: false, error: "Escolha o canal do contato (WhatsApp, telefone, Instagram, e-mail, presencial ou outro)." };
  const note = cleanLongText(input.note, 1000);
  const nextStep = cleanText(input.nextStep, 300);
  if (!note && !nextStep) return { ok: false, error: "Escreva uma nota do contato ou o próximo passo." };
  const dateRaw = cleanText(input.date, 40);
  const at = dateRaw ? (dateRaw.length === 10 ? `${dateRaw}T12:00:00.000Z` : dateRaw) : new Date().toISOString();
  if (Number.isNaN(Date.parse(at))) return { ok: false, error: "Data do contato inválida." };
  const nextDate = cleanText(input.nextDate, 10);
  if (nextDate && !/^\d{4}-\d{2}-\d{2}$/.test(nextDate)) return { ok: false, error: "Data do próximo passo inválida (use AAAA-MM-DD)." };
  return { ok: true, contact: { kind: "contato", channel, note, nextStep, nextDate, at: new Date(at).toISOString() } };
}
export function applyContact(lead, contact, { id, now = new Date().toISOString() } = {}) {
  const entry = normalizeHistoryEntry({ ...contact, id: id || `h-${Date.parse(contact.at)}` });
  const history = [...(lead.history || []), entry].slice(-LEAD_HISTORY_LIMIT);
  // Registrar contato manual move "novo" -> "contatado" (documentado na UI);
  // os demais status só mudam manualmente.
  const status = lead.status === "novo" ? "contatado" : lead.status;
  return { ...lead, history, status, lastContactAt: entry.at, updatedAt: now };
}
export function applyStatusChange(lead, status, { id, now = new Date().toISOString(), note = "" } = {}) {
  if (!LEAD_STATUS_IDS.includes(status)) return { ok: false, error: "Status inválido." };
  if (status === lead.status) return { ok: true, lead, changed: false };
  const entry = normalizeHistoryEntry({
    id: id || `h-${Date.parse(now)}`, kind: "status", at: now, from: lead.status, to: status,
    note: cleanLongText(note, 1000) || `Status: ${lead.status} → ${status} (manual).`,
  });
  return {
    ok: true, changed: true,
    lead: { ...lead, status, history: [...(lead.history || []), entry].slice(-LEAD_HISTORY_LIMIT), updatedAt: now },
  };
}

// --- Integração com o criador de sites ------------------------------------
// Rascunho pré-preenchido só com dados cadastrados; nunca publica sozinho.
export function leadToSiteDraft(lead, { id, now = new Date().toISOString() } = {}) {
  const address = [lead.address, lead.neighborhood, lead.city].filter(Boolean).join(" — ");
  return {
    id,
    leadId: lead.id,
    name: lead.name,
    title: lead.name,
    type: lead.type || segmentToType(lead.segment),
    segment: lead.segment || "",
    phone: lead.phone || "",
    whatsapp: lead.whatsapp || "",
    instagram: lead.instagram || "",
    email: lead.email || "",
    website: lead.website || "",
    address,
    description: "",
    tagline: "",
    items: [],
    level: "professional",
    visualStyle: "auto",
    published: false,
    createdAt: now,
    updatedAt: now,
    createdFromLeadAt: now,
  };
}

// --- IA opcional: só dados cadastrados, resposta em allowlist -------------
export function buildLeadAiData(lead, analysis = analyzeLead(lead)) {
  return {
    nome: lead.name, segmento: lead.segment || "não informado", bairro: lead.neighborhood || "não informado",
    cidade: lead.city || "não informada", status: lead.status,
    site: lead.website || (lead.noWebsite ? "confirmado: não tem" : "não informado"),
    instagram: lead.instagram || (lead.noInstagram ? "confirmado: não tem" : "não informado"),
    whatsapp: lead.whatsapp ? "informado" : (lead.noWhatsapp ? "confirmado: não tem" : "não informado"),
    cardapioOnline: lead.onlineMenu || "não informado",
    pagamentoOnline: lead.onlinePayment || "não informado",
    linkPedidoInstagram: lead.instagramOrderLink || "não informado",
    notaAvaliacao: lead.rating ?? "não informada",
    quantidadeAvaliacoes: lead.reviewsCount ?? "não informada",
    pontuacaoPresenca: analysis.presenceScore,
    oportunidadesCalculadas: analysis.opportunities.map(opp => ({ chave: opp.key, titulo: opp.title })),
    prioridadeCalculada: analysis.effectivePriority,
    historicoRecente: (lead.history || []).slice(-5).map(entry => ({
      data: entry.at, canal: entry.channel || entry.kind, nota: entry.note, proximoPasso: entry.nextStep,
    })),
  };
}
// Allowlist: só resumo, prioridade sugerida, próximo passo e chaves de
// oportunidade que já foram calculadas das regras. HTML/JS/campos extras
// do modelo são descartados.
export function sanitizeAiLeadSummary(parsed, analysis) {
  if (!parsed || typeof parsed !== "object") return null;
  const summary = cleanLongText(parsed.summary ?? parsed.resumo, 1200);
  if (!summary) return null;
  const allowedKeys = new Set((analysis?.opportunities || []).map(opp => opp.key));
  const rawKeys = Array.isArray(parsed.opportunityKeys) ? parsed.opportunityKeys
    : Array.isArray(parsed.oportunidades) ? parsed.oportunidades : [];
  const opportunityKeys = [...new Set(rawKeys.map(key => cleanText(key, 60)).filter(key => allowedKeys.has(key)))].slice(0, 6);
  const suggested = normalizeKeyText(parsed.suggestedPriority ?? parsed.prioridadeSugerida);
  return {
    summary,
    suggestedPriority: LEAD_PRIORITY_IDS.includes(suggested) ? suggested : "",
    nextStep: cleanText(parsed.nextStep ?? parsed.proximoPasso, 300),
    opportunityKeys,
  };
}

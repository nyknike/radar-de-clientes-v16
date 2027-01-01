// V21.20.1 — Backup e restauração do estado completo do Radar.
//
// O estado inteiro vive numa linha radar_state no Supabase (sites, pedidos,
// reservas, leads, usuários com hash de senha, sessões como hash e as
// credenciais Mercado Pago já criptografadas). Este módulo define o arquivo
// de backup que o dono baixa e guarda FORA do Supabase:
//
// - Exportação criptografada (padrão): AES-256-GCM com chave derivada da
//   senha do dono via scrypt (salt e IV aleatórios por arquivo). A senha
//   nunca é guardada em lugar nenhum: sem ela, o backup não abre — nem pelo
//   Radar. Os metadados (versão, data, contagens, checksum) ficam legíveis
//   para a prévia, mas entram como AAD do GCM: adulterar qualquer um deles
//   faz a autenticação falhar.
// - Exportação sem senha (opção explícita, com confirmação digitada): o
//   arquivo leva o estado em texto puro. Contém hashes de senha, credenciais
//   MP criptografadas e dados de clientes/leads. Só existe para emergência;
//   a UI e o README avisam o risco.
// - Integridade: SHA-256 do estado serializado de forma estável (chaves
//   ordenadas) conferido na importação, além da autenticação do GCM.
// - Validação forte na importação: formato, versão compatível, tipos e
//   limites de cada coleção, profundidade/tamanho, chaves perigosas
//   (__proto__/constructor/prototype) recusadas. Nada do arquivo é
//   executado: é só JSON validado, sem eval e sem HTML.
import crypto from "node:crypto";

export const RADAR_VERSION = "V21.20.6";
export const BACKUP_FORMAT = "radar-backup";
export const BACKUP_ENCRYPTED_FORMAT = "radar-backup-encrypted";
export const BACKUP_FORMAT_VERSION = 2;
export const SUPPORTED_BACKUP_FORMAT_VERSIONS = [1, 2];
// Teto do arquivo de backup aceito na importação (JSON). O estado normal é
// bem menor; o teto existe para um arquivo gigante não derrubar o servidor.
export const MAX_BACKUP_BYTES = 64 * 1024 * 1024;
export const SNAPSHOT_RETENTION = 14;
// V21.20.4: snapshot automático é considerado atrasado com mais de 24h
// (ou nunca feito); backup baixado, com mais de 7 dias (ou nunca).
export const SNAPSHOT_STALE_MS = 24 * 60 * 60 * 1000;
export const EXPORT_STALE_MS = 7 * 24 * 60 * 60 * 1000;

// Saúde do backup a partir dos metadados, sem nenhum segredo/host: só
// datas, idade e atraso. Usado no /api/health e na Central para o dono
// (e o monitoramento) verem o atraso em vez de ele ficar escondido.
export function snapshotHealth(meta, now = Date.now()) {
  const ageMs = (value) => {
    const time = typeof value === "string" ? Date.parse(value) : NaN;
    if (!Number.isFinite(time)) return null;
    // V21.20.5: data futura além da tolerância (relógio/meta restaurada)
    // é inválida/atrasada — não suprime catch-up nem alerta.
    if (time > now + 5 * 60 * 1000) return null;
    return Math.max(0, now - time);
  };
  const snapshotAge = ageMs(meta?.lastSnapshotAt);
  const exportAge = ageMs(meta?.lastExportAt);
  return {
    lastSnapshotAt: meta?.lastSnapshotAt || null,
    snapshotAgeHours: snapshotAge === null ? null : Math.round((snapshotAge / 3600000) * 10) / 10,
    snapshotStale: snapshotAge === null || snapshotAge > SNAPSHOT_STALE_MS,
    lastExportAt: meta?.lastExportAt || null,
    exportAgeDays: exportAge === null ? null : Math.floor(exportAge / 86400000),
    exportStale: exportAge === null || exportAge > EXPORT_STALE_MS,
    // V21.20.6: cobertura relacional do último backup/snapshot, sem segredo.
    lastExportRelationalStatus: typeof meta?.lastExportRelationalStatus === "string" ? meta.lastExportRelationalStatus : null,
    lastSnapshotRelationalStatus: typeof meta?.lastSnapshotRelationalStatus === "string" ? meta.lastSnapshotRelationalStatus : null,
  };
}

export class BackupError extends Error {
  constructor(message, code = "backup_invalid") {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

// Coleções conhecidas do estado (radar_state). Chave fora desta lista é
// recusada na importação: backup de outra coisa (ou adulterado) não entra.
export const STATE_ARRAY_KEYS = [
  "sales", "platforms", "events", "publishedSites", "reservations",
  "orders", "inventoryMovements", "paymentTransactions", "leads",
  "users", "sessions", "auditLog",
];
export const STATE_OBJECT_KEYS = [
  "paymentConfigs", "clientData", "bookingSettings", "publishing",
  "siteVisits", "authSettings", "backupMeta",
];
const COLLECTION_LIMITS = {
  sales: 20000, platforms: 5000, events: 100000, publishedSites: 5000,
  reservations: 100000, orders: 200000, inventoryMovements: 100000,
  paymentTransactions: 100000, leads: 20000, users: 200, sessions: 500,
  auditLog: 5000,
};
const ROLES = ["dono", "gerente", "atendente", "visualizador"];
// V21.20.6 — Pacote relacional (formato v2): as tabelas autoritativas da
// agenda/estoque que vivem FORA do estado JSON. Sem elas, desastre não
// reconstruía horários/mesas/reservas. Colunas por allowlist: coluna nova
// do banco não vaza para o arquivo sem revisão; linha fora do formato é
// recusada na importação. cancellation_token entra porque restaurar a
// reserva sem o código quebraria o cancelamento/remarcação do cliente —
// por isso o arquivo segue sensível e o padrão continua criptografado.
export const RELATIONAL_TABLES = {
  radar_reservations: { limit: 100000, columns: ["id","site_id","customer_name","contact","email","slot_date","slot_time","people","mode","table_id","notes","dietary_restrictions","status","cancellation_token","created_at"] },
  radar_booking_slots: { limit: 100000, columns: ["id","site_id","slot_date","slot_time","mode","capacity","active"] },
  radar_booking_tables: { limit: 20000, columns: ["id","site_id","label","seats","active","created_at"] },
  radar_inventory_movements: { limit: 100000, columns: ["id","site_id","item_name","cat","movement_type","delta","stock_before","stock_after","order_id","reason","created_at"] },
};
export const RELATIONAL_STATUSES = ["complete", "partial", "unavailable"];
function relationalRow(table, row) {
  if (!isPlainObject(row)) throw new BackupError(`Tabela ${table} do backup contém linha inválida.`, "backup_invalid");
  const clean = {};
  for (const column of RELATIONAL_TABLES[table].columns) {
    const value = row[column] === undefined ? null : row[column];
    if (value !== null && !["string","number","boolean"].includes(typeof value)) {
      throw new BackupError(`Tabela ${table} do backup contém valor inválido na coluna ${column}.`, "backup_invalid");
    }
    if (typeof value === "string" && value.length > 5000) throw new BackupError(`Tabela ${table} do backup contém texto longo demais.`, "backup_too_large");
    if (typeof value === "number" && !Number.isFinite(value)) throw new BackupError(`Tabela ${table} do backup contém número inválido.`, "backup_invalid");
    clean[column] = value;
  }
  if (!clean.site_id || typeof clean.site_id !== "string") throw new BackupError(`Tabela ${table} do backup contém linha sem site_id.`, "backup_invalid");
  return clean;
}
// Normaliza/valida o pacote relacional. Status honesto: "complete" só sem
// nenhum erro; qualquer tabela fora vira partial/unavailable com o motivo
// por tabela — nunca fingir cobertura total.
export function normalizeRelational(input) {
  if (!isPlainObject(input)) throw new BackupError("O backup v2 não contém o pacote relacional válido.", "backup_invalid");
  const tablesIn = isPlainObject(input.tables) ? input.tables : {};
  const errors = {};
  if (isPlainObject(input.errors)) {
    for (const [key, value] of Object.entries(input.errors)) {
      if (key === "_all" || RELATIONAL_TABLES[key]) errors[key] = String(value).slice(0, 300);
    }
  }
  const tables = {}, counts = {};
  for (const table of Object.keys(RELATIONAL_TABLES)) {
    const rows = tablesIn[table];
    if (rows === undefined) { tables[table] = []; counts[table] = 0; if (!errors[table] && !errors._all) errors[table] = "tabela ausente no arquivo"; continue; }
    if (!Array.isArray(rows)) throw new BackupError(`Tabela ${table} do backup está corrompida (esperava uma lista).`, "backup_invalid");
    if (rows.length > RELATIONAL_TABLES[table].limit) throw new BackupError(`Tabela ${table} do backup ultrapassa o limite aceito.`, "backup_too_large");
    tables[table] = rows.map(row => relationalRow(table, row));
    counts[table] = tables[table].length;
  }
  for (const key of Object.keys(tablesIn)) {
    if (!RELATIONAL_TABLES[key]) throw new BackupError(`O backup contém uma tabela desconhecida (${key.slice(0, 40)}) e foi recusado.`, "backup_invalid");
  }
  scanStructure(tables);
  let status = RELATIONAL_STATUSES.includes(input.status) ? input.status : (Object.keys(errors).length ? "partial" : "complete");
  if (status === "complete" && Object.keys(errors).length) status = "partial";
  if (status !== "complete" && !Object.keys(errors).length) errors._all = "cobertura relacional incompleta (motivo não registrado)";
  return {
    status,
    capturedAt: typeof input.capturedAt === "string" && !Number.isNaN(Date.parse(input.capturedAt)) ? input.capturedAt : null,
    tables, counts, errors,
  };
}
export function relationalChecksum(relational) {
  return crypto.createHash("sha256").update(stableStringify(relational?.tables || {}), "utf8").digest("hex");
}
export function relationalSummary(relational) {
  if (!relational) return { status: "absent-v1", counts: null, errors: { _all: "backup antigo (formato v1): tabelas relacionais não estão no arquivo" } };
  return { status: relational.status, capturedAt: relational.capturedAt || null, counts: relational.counts, errors: relational.errors };
}
export function relationalWarnings(payload) {
  const rel = payload?.relational;
  if (!rel) return ["Reservas relacionais/agenda NÃO voltam por este backup (formato antigo v1): horários, mesas, reservas e movimentações da tabela do Supabase não estão no arquivo; após restaurar, a agenda pode divergir do estado restaurado (divergência estado × tabela possível). Confira a agenda depois e baixe um backup novo (v2) assim que possível."];
  const c = rel.counts || {};
  const countsText = `${c.radar_reservations || 0} reserva(s), ${c.radar_booking_slots || 0} horário(s), ${c.radar_booking_tables || 0} mesa(s), ${c.radar_inventory_movements || 0} movimentação(ões) de estoque`;
  if (rel.status === "complete") return [`Este backup (v2) inclui a agenda relacional completa: ${countsText}. Restaurar substitui também essas tabelas no Supabase.`];
  const missing = Object.entries(rel.errors || {}).map(([t, e]) => `${t}: ${e}`).join("; ");
  return [`ATENÇÃO: cobertura relacional ${rel.status === "unavailable" ? "indisponível" : "PARCIAL"} neste backup (${countsText}). Ficou de fora: ${missing}. Restaurar NÃO apaga as tabelas atuais da agenda (para não destruir o que existe), então a agenda pode divergir do estado restaurado — confira depois.`];
}


// Serialização estável (chaves ordenadas) para o checksum não depender da
// ordem em que o JSON foi gravado.
export function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(stableStringify).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map(k => JSON.stringify(k) + ":" + stableStringify(value[k])).join(",") + "}";
}

export function stateChecksum(state) {
  return crypto.createHash("sha256").update(stableStringify(state), "utf8").digest("hex");
}

export function stateCounts(state) {
  const counts = {};
  for (const key of STATE_ARRAY_KEYS) counts[key] = Array.isArray(state?.[key]) ? state[key].length : 0;
  counts.paymentConfigs = state?.paymentConfigs && typeof state.paymentConfigs === "object"
    ? Object.keys(state.paymentConfigs).length : 0;
  counts.sites = counts.platforms;
  counts.publishedSites = counts.publishedSites;
  return counts;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Varredura estrutural: profundidade, total de nós e chaves perigosas.
// JSON.parse já não executa nada, mas uma chave __proto__ mesclada depois
// poderia poluir protótipos — recusamos na porta.
function scanStructure(root) {
  let nodes = 0;
  const stack = [{ value: root, depth: 0 }];
  while (stack.length) {
    const { value, depth } = stack.pop();
    if (++nodes > 2000000) throw new BackupError("Backup grande demais (estrutura excessiva).", "backup_too_large");
    if (depth > 60) throw new BackupError("Backup com aninhamento excessivo.", "backup_invalid");
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item === "object") stack.push({ value: item, depth: depth + 1 });
    } else if (isPlainObject(value)) {
      for (const [key, item] of Object.entries(value)) {
        if (key === "__proto__" || key === "constructor" || key === "prototype") {
          throw new BackupError("Backup contém chave proibida e foi recusado.", "backup_invalid");
        }
        if (item && typeof item === "object") stack.push({ value: item, depth: depth + 1 });
      }
    }
  }
}

// Valida a forma do estado. Chaves ausentes são aceitas (backup de versão
// anterior não tinha backupMeta, por exemplo) e preenchidas pelo
// normalizeState do servidor; chave presente com tipo errado é recusada.
export function validateStateShape(state) {
  if (!isPlainObject(state)) throw new BackupError("O backup não contém um estado válido.", "backup_invalid");
  const known = new Set([...STATE_ARRAY_KEYS, ...STATE_OBJECT_KEYS]);
  for (const key of Object.keys(state)) {
    if (!known.has(key)) throw new BackupError(`O backup contém uma seção desconhecida (${key.slice(0, 40)}) e foi recusado.`, "backup_invalid");
  }
  for (const key of STATE_ARRAY_KEYS) {
    if (state[key] === undefined) continue;
    if (!Array.isArray(state[key])) throw new BackupError(`Seção ${key} do backup está corrompida (esperava uma lista).`, "backup_invalid");
    if (state[key].length > COLLECTION_LIMITS[key]) throw new BackupError(`Seção ${key} do backup ultrapassa o limite aceito.`, "backup_too_large");
    for (const item of state[key]) {
      if (!isPlainObject(item)) throw new BackupError(`Seção ${key} do backup contém item inválido.`, "backup_invalid");
    }
  }
  for (const key of STATE_OBJECT_KEYS) {
    if (state[key] === undefined) continue;
    if (!isPlainObject(state[key])) throw new BackupError(`Seção ${key} do backup está corrompida (esperava um objeto).`, "backup_invalid");
  }
  for (const user of state.users || []) {
    if (!user.id || !user.username || !ROLES.includes(user.role)
      || typeof user.passwordHash !== "string" || !user.passwordHash.startsWith("scrypt$")) {
      throw new BackupError("O backup contém um usuário inválido e foi recusado.", "backup_invalid");
    }
    // V21.20.5: mesmos limites de scrypt da verificação de login — backup
    // com parâmetros forjados (p/N absurdos) é recusado na importação.
    const [, n, r, p, saltB64, hashB64] = user.passwordHash.split("$");
    const saltLen = saltB64 ? Buffer.from(saltB64, "base64").length : 0;
    const hashLen = hashB64 ? Buffer.from(hashB64, "base64").length : 0;
    const N = Number(n), R = Number(r), P = Number(p);
    if (!(Number.isInteger(N) && N >= 1024 && N <= 65536 && (N & (N - 1)) === 0
      && Number.isInteger(R) && R >= 1 && R <= 16
      && Number.isInteger(P) && P >= 1 && P <= 8 && N * R * P <= 1048576
      && saltLen >= 8 && saltLen <= 64 && hashLen >= 16 && hashLen <= 128)) {
      throw new BackupError("O backup contém um usuário com parâmetros de senha fora do aceito e foi recusado.", "backup_invalid");
    }
    if (user.recoveryCodes !== undefined) {
      if (!Array.isArray(user.recoveryCodes) || user.recoveryCodes.length > 50
        || user.recoveryCodes.some(c => !isPlainObject(c) || !/^[0-9a-f]{64}$/.test(String(c.hash || "")))) {
        throw new BackupError("O backup contém códigos de recuperação inválidos e foi recusado.", "backup_invalid");
      }
    }
  }
  for (const session of state.sessions || []) {
    if (!session.userId || !/^[0-9a-f]{64}$/.test(String(session.tokenHash || ""))) {
      throw new BackupError("O backup contém uma sessão inválida e foi recusado.", "backup_invalid");
    }
  }
  scanStructure(state);
  return state;
}

// Compatibilidade de versão: formato v1 (só estado) ou v2 (estado +
// relacional) e Radar V21.x não mais novo
// que esta versão. Backup de versão futura pode ter seções que esta versão
// não entende — restaurar assim mesmo perderia dados em silêncio.
export function assertCompatibleVersion(radarVersion, formatVersion) {
  if (!SUPPORTED_BACKUP_FORMAT_VERSIONS.includes(formatVersion)) {
    throw new BackupError(`Formato de backup incompatível (versão de formato ${formatVersion}). Atualize o Radar ou use um backup compatível.`, "backup_incompatible");
  }
  const match = /^V21\.(\d+)\.(\d+)$/.exec(String(radarVersion || ""));
  if (!match) {
    throw new BackupError(`Backup de versão desconhecida (${String(radarVersion || "sem versão").slice(0, 20)}). Restauração recusada.`, "backup_incompatible");
  }
  const minor = Number(match[1]), patch = Number(match[2]);
  // V21.20.3: limite derivado da versão instalada (antes era fixo em
  // 20.1 e recusaria backup da própria versão após o bump).
  const current = /^V21\.(\d+)\.(\d+)$/.exec(RADAR_VERSION);
  const curMinor = current ? Number(current[1]) : 20;
  const curPatch = current ? Number(current[2]) : 1;
  if (minor > curMinor || (minor === curMinor && patch > curPatch)) {
    throw new BackupError(`Este backup é do Radar V21.${minor}.${patch}, mais novo que o ${RADAR_VERSION} instalado. Atualize o Radar antes de restaurar.`, "backup_incompatible");
  }
}

export function buildBackupPayload(state, { createdAt = new Date().toISOString(), source = "export", relational = null } = {}) {
  validateStateShape(state);
  const counts = stateCounts(state);
  const payload = {
    format: BACKUP_FORMAT,
    // Sem pacote relacional (snapshot antigo baixado), o arquivo continua
    // v1 honesto; com pacote (mesmo parcial/indisponível), é v2.
    formatVersion: relational ? 2 : 1,
    radarVersion: RADAR_VERSION,
    createdAt,
    source,
    encrypted: false,
    counts,
    checksum: stateChecksum(state),
    state,
  };
  if (relational) {
    payload.relational = normalizeRelational(relational);
    payload.relationalChecksum = relationalChecksum(payload.relational);
    payload.counts = { ...counts, relational: payload.relational.counts, relationalStatus: payload.relational.status };
  }
  return payload;
}

const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
function deriveKey(password, salt, params = SCRYPT) {
  return crypto.scryptSync(String(password), salt, 32, {
    N: params.N, r: params.r, p: params.p, maxmem: SCRYPT.maxmem,
  });
}
// Metadados autenticados (AAD): qualquer adulteração neles quebra o GCM.
function aadFor(meta) {
  const aad = {
    format: meta.format, formatVersion: meta.formatVersion,
    radarVersion: meta.radarVersion, createdAt: meta.createdAt,
    counts: meta.counts, checksum: meta.checksum,
  };
  if (meta.relational) aad.relational = meta.relational;
  if (meta.relationalChecksum) aad.relationalChecksum = meta.relationalChecksum;
  return Buffer.from(stableStringify(aad), "utf8");
}

export function encryptBackupPayload(payload, password) {
  if (!password || String(password).length < 10) {
    throw new BackupError("A senha do backup precisa ter pelo menos 10 caracteres. Guarde-a separada do arquivo: sem ela o backup não abre.", "backup_password_weak");
  }
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const key = deriveKey(password, salt);
  const meta = {
    format: BACKUP_ENCRYPTED_FORMAT,
    formatVersion: payload.formatVersion,
    radarVersion: payload.radarVersion,
    createdAt: payload.createdAt,
    source: payload.source,
    encrypted: true,
    counts: payload.counts,
    checksum: payload.checksum,
    ...(payload.relational ? { relational: relationalSummary(payload.relational), relationalChecksum: payload.relationalChecksum } : {}),
  };
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aadFor(meta));
  const data = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return {
    ...meta,
    kdf: { name: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, salt: salt.toString("base64") },
    cipher: { name: "aes-256-gcm", iv: iv.toString("base64"), tag: cipher.getAuthTag().toString("base64") },
    data: data.toString("base64"),
  };
}

function decryptBackupEnvelope(envelope, password) {
  if (!password) throw new BackupError("Este backup é criptografado: informe a senha definida na exportação.", "backup_password_required");
  const kdf = envelope.kdf || {}, cipherInfo = envelope.cipher || {};
  if (kdf.name !== "scrypt" || cipherInfo.name !== "aes-256-gcm"
    || typeof kdf.salt !== "string" || typeof cipherInfo.iv !== "string"
    || typeof cipherInfo.tag !== "string" || typeof envelope.data !== "string") {
    throw new BackupError("Arquivo de backup criptografado inválido.", "backup_invalid");
  }
  // Parâmetros do arquivo são limitados para um backup forjado não travar o
  // servidor pedindo um scrypt absurdo.
  const N = Number(kdf.N), r = Number(kdf.r), p = Number(kdf.p);
  if (!Number.isInteger(N) || N < 1024 || N > 262144 || (N & (N - 1)) !== 0
    || !Number.isInteger(r) || r < 1 || r > 32 || !Number.isInteger(p) || p < 1 || p > 16) {
    throw new BackupError("Parâmetros de criptografia do backup fora do aceito.", "backup_invalid");
  }
  const salt = Buffer.from(kdf.salt, "base64");
  const iv = Buffer.from(cipherInfo.iv, "base64");
  const tag = Buffer.from(cipherInfo.tag, "base64");
  if (salt.length < 8 || salt.length > 64 || iv.length !== 12 || tag.length !== 16) {
    throw new BackupError("Arquivo de backup criptografado inválido.", "backup_invalid");
  }
  let plain;
  try {
    const key = deriveKey(password, salt, { N, r, p });
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAAD(aadFor(envelope));
    decipher.setAuthTag(tag);
    plain = Buffer.concat([decipher.update(Buffer.from(envelope.data, "base64")), decipher.final()]);
  } catch {
    throw new BackupError("Não foi possível abrir o backup: senha incorreta ou arquivo corrompido/adulterado.", "backup_decrypt_failed");
  }
  try {
    return JSON.parse(plain.toString("utf8"));
  } catch {
    throw new BackupError("O conteúdo do backup está corrompido.", "backup_invalid");
  }
}

// Aceita o arquivo como texto JSON ou objeto já parseado. Devolve o payload
// validado (checksum conferido, forma validada, versão compatível).
export function parseBackup(input, { password = null } = {}) {
  let parsed = input;
  if (typeof input === "string") {
    if (Buffer.byteLength(input, "utf8") > MAX_BACKUP_BYTES) {
      throw new BackupError("Arquivo de backup grande demais para importar.", "backup_too_large");
    }
    try { parsed = JSON.parse(input); } catch { throw new BackupError("O arquivo não é um backup válido do Radar (JSON inválido).", "backup_invalid"); }
  }
  if (!isPlainObject(parsed)) throw new BackupError("O arquivo não é um backup válido do Radar.", "backup_invalid");
  if (typeof parsed.data === "string" && parsed.data.length > MAX_BACKUP_BYTES) {
    throw new BackupError("Arquivo de backup grande demais para importar.", "backup_too_large");
  }
  let payload, encrypted = false;
  if (parsed.format === BACKUP_ENCRYPTED_FORMAT) {
    assertCompatibleVersion(parsed.radarVersion, parsed.formatVersion);
    payload = decryptBackupEnvelope(parsed, password);
    encrypted = true;
    if (!isPlainObject(payload) || payload.format !== BACKUP_FORMAT) {
      throw new BackupError("O conteúdo do backup está corrompido.", "backup_invalid");
    }
    if (payload.checksum !== parsed.checksum || payload.radarVersion !== parsed.radarVersion
      || payload.createdAt !== parsed.createdAt
      || (payload.relationalChecksum || null) !== (parsed.relationalChecksum || null)) {
      throw new BackupError("Os metadados do backup não conferem com o conteúdo. Arquivo recusado.", "backup_invalid");
    }
  } else if (parsed.format === BACKUP_FORMAT) {
    payload = parsed;
  } else {
    throw new BackupError("O arquivo não é um backup válido do Radar.", "backup_invalid");
  }
  assertCompatibleVersion(payload.radarVersion, payload.formatVersion);
  if (typeof payload.createdAt !== "string" || Number.isNaN(Date.parse(payload.createdAt))) {
    throw new BackupError("O backup não tem data de criação válida.", "backup_invalid");
  }
  validateStateShape(payload.state);
  if (payload.formatVersion === 2) {
    payload.relational = normalizeRelational(payload.relational);
    if (typeof payload.relationalChecksum !== "string" || payload.relationalChecksum !== relationalChecksum(payload.relational)) {
      throw new BackupError("Checksum relacional do backup não confere: agenda corrompida ou adulterada. Restauração recusada.", "backup_checksum");
    }
  } else if (payload.relational !== undefined) {
    throw new BackupError("Backup v1 com pacote relacional inesperado foi recusado.", "backup_invalid");
  }
  if (typeof payload.checksum !== "string" || payload.checksum !== stateChecksum(payload.state)) {
    throw new BackupError("Checksum do backup não confere: arquivo corrompido ou adulterado. Restauração recusada.", "backup_checksum");
  }
  return { payload, encrypted, counts: stateCounts(payload.state) };
}

// Metadados públicos para prévia/lista — nunca inclui o estado.
export function backupSummary(payload, encrypted) {
  return {
    radarVersion: payload.radarVersion,
    formatVersion: payload.formatVersion,
    createdAt: payload.createdAt,
    source: payload.source || "export",
    encrypted: Boolean(encrypted),
    counts: payload.counts || stateCounts(payload.state),
    checksum: payload.checksum,
    relational: relationalSummary(payload.relational || null),
    relationalChecksum: payload.relationalChecksum || null,
  };
}

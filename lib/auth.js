// V21.20.1 — Central de gerenciamento: usuários, senhas, sessões, permissões
// e códigos de recuperação do dono (backup em lib/backup.js).
//
// Segurança:
// - Senha nunca é guardada em texto: scrypt (Node) com salt aleatório por
//   usuário, N=16384, r=8, p=1, chave de 64 bytes; comparação em tempo
//   constante (timingSafeEqual).
// - Sessão: token aleatório de 32 bytes entregue só no cookie HttpOnly; no
//   servidor fica apenas o SHA-256 do token, com expiração e revogação.
// - Permissão é decidida aqui e aplicada no servidor em todas as rotas
//   administrativas; o frontend apenas esconde o que o servidor já nega.
import crypto from "node:crypto";

export const ROLES = ["dono", "gerente", "atendente", "visualizador"];
export const ROLE_LABELS = { dono: "Dono", gerente: "Gerente", atendente: "Atendente", visualizador: "Visualizador" };

// Ações administrativas do Radar. "site" = ação ligada a um site específico
// (usuário limitado a sites só age nos sites da lista dele). "global" = ação
// sem site (leads, usuários, integrações): usuário limitado a sites não a
// recebe, porque não há como recortar o dado por site.
export const ACTIONS = {
  "central.view": "site",
  "reports.view": "site",
  "reports.export": "site",
  "sites.view": "site",
  "sites.edit": "site",
  "sites.publish": "site",
  "domains.manage": "site",
  "orders.view": "site",
  "orders.manage": "site",
  "reservations.view": "site",
  "reservations.manage": "site",
  "inventory.view": "site",
  "inventory.manage": "site",
  "payments.view": "site",
  "payments.manage": "site",
  "batch.manage": "site",
  "leads.view": "global",
  "leads.manage": "global",
  "users.manage": "global",
  "audit.view": "global",
  "ai.use": "global",
  "integrations.test": "global",
  // V21.20.1: backup/restauração/snapshots mexem no estado inteiro:
  // só o dono (não entra na lista de nenhum outro papel abaixo).
  "backup.manage": "global",
  // V21.20.3: registrar domínio gasta dinheiro de verdade e é
  // irreversível: só o dono dispara (não entra em nenhum outro papel).
  "domains.provision": "site",
};

// Matriz de permissões (papel -> ações). O dono tem tudo. Credenciais de
// pagamento (payments.manage) e usuários (users.manage) são só do dono:
// quem conecta a conta Mercado Pago e quem cria acessos é o dono.
export const PERMISSIONS = {
  dono: Object.keys(ACTIONS),
  gerente: [
    "central.view", "reports.view", "reports.export",
    "sites.view", "sites.edit", "sites.publish", "domains.manage",
    "orders.view", "orders.manage",
    "reservations.view", "reservations.manage",
    "inventory.view", "inventory.manage",
    "payments.view", "batch.manage",
    "leads.view", "leads.manage", "audit.view", "ai.use",
  ],
  atendente: [
    "central.view", "reports.view",
    "sites.view",
    "orders.view", "orders.manage",
    "reservations.view", "reservations.manage",
    "inventory.view", "payments.view",
  ],
  visualizador: [
    "central.view", "reports.view",
    "sites.view", "orders.view", "reservations.view",
    "inventory.view", "payments.view", "leads.view",
  ],
};

export function roleHasPermission(role, action) {
  return (PERMISSIONS[role] || []).includes(action);
}

// V21.20.7 — negar por padrão: associação a sites precisa ser explícita.
// auth: { kind, userId, username, role, siteAccess, siteIds }
// - dono: todos os sites (papel explícito, não depende de lista).
// - siteAccess === "all": todos os sites, só quando o dono escolheu isso
//   explicitamente na criação/edição do usuário.
// - siteAccess === "selected" + siteIds[...]: só aqueles sites.
// - qualquer outra coisa (null/undefined/vazio/legado sem siteAccess em
//   papel não-dono): NENHUM site. Usuário antigo criado sem associação
//   explícita perde o acesso amplo e o dono precisa associar os sites.
export function siteAccessOf(auth) {
  if (!auth) return "none";
  if (auth.role === "dono" || auth.siteAccess === "all") return "all";
  if (Array.isArray(auth.siteIds) && auth.siteIds.length) return "selected";
  return "none";
}
export function can(auth, action, siteId = null) {
  if (!auth || !roleHasPermission(auth.role, action)) return false;
  const access = siteAccessOf(auth);
  if (access === "all") return true;
  if (access === "none") return false;
  if (ACTIONS[action] === "global") {
    // ai.use não expõe dado de outro site (só processa o que foi enviado),
    // então continua liberado para gerente limitado a sites.
    return action === "ai.use";
  }
  if (siteId === null || siteId === undefined || siteId === "") return true; // lista: o servidor filtra pelos sites permitidos
  return auth.siteIds.map(String).includes(String(siteId));
}

export function allowedSiteIds(auth, allIds) {
  if (!auth) return [];
  if (siteAccessOf(auth) === "all") return allIds.map(String);
  if (!Array.isArray(auth.siteIds)) return [];
  const allowed = new Set(auth.siteIds.map(String));
  return allIds.map(String).filter(id => allowed.has(id));
}

// Normaliza a associação vinda da API/estado gravado para a política nova.
// Retorna { siteAccess, siteIds } ou null se a entrada for inválida.
export function normalizeSiteAccess(role, body = {}) {
  if (role === "dono") return { siteAccess: "all", siteIds: null };
  if (body.siteAccess === "all") return { siteAccess: "all", siteIds: null };
  if (body.siteAccess === "none") return { siteAccess: "none", siteIds: [] };
  if (body.siteAccess !== undefined && body.siteAccess !== "selected") return null;
  const ids = normalizeSiteIds(body.siteIds);
  if (ids === undefined) return null;
  if (ids === null) return { siteAccess: "none", siteIds: [] }; // null/omitido não é mais "todos"
  return { siteAccess: ids.length ? "selected" : "none", siteIds: ids };
}

// --- Senhas ---------------------------------------------------------------
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64, maxmem: 64 * 1024 * 1024 };

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(password), salt, SCRYPT.keylen, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}

// V21.20.5: limites dos parâmetros scrypt gravados — hash forjado com
// p/N absurdos não pode congelar o login (custo síncrono por tentativa).
export function validScryptParams(n, r, p, saltLength, hashLength) {
  return Number.isInteger(n) && n >= 1024 && n <= 65536 && (n & (n - 1)) === 0
    && Number.isInteger(r) && r >= 1 && r <= 16
    && Number.isInteger(p) && p >= 1 && p <= 8
    && n * r * p <= 1048576
    && saltLength >= 8 && saltLength <= 64
    && hashLength >= 16 && hashLength <= 128;
}
export function verifyPassword(password, stored) {
  try {
    const [scheme, n, r, p, saltB64, hashB64] = String(stored || "").split("$");
    if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
    const salt = Buffer.from(saltB64, "base64");
    const expected = Buffer.from(hashB64, "base64");
    if (!validScryptParams(Number(n), Number(r), Number(p), salt.length, expected.length)) return false;
    const actual = crypto.scryptSync(String(password), salt, expected.length, {
      N: Number(n), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem,
    });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

// Hash descartável para igualar o tempo de resposta quando o usuário não
// existe (não vaza quais usuários existem pelo tempo de login).
let dummyHash = null;
export function verifyPasswordOrDummy(password, stored) {
  if (stored) return verifyPassword(password, stored);
  if (!dummyHash) dummyHash = hashPassword(crypto.randomBytes(24).toString("base64url"));
  verifyPassword(password, dummyHash);
  return false;
}

export function passwordPolicyError(password, username = "") {
  const value = String(password || "");
  if (value.length < 10) return "A senha precisa ter pelo menos 10 caracteres.";
  if (value.length > 200) return "A senha pode ter no máximo 200 caracteres.";
  if (!/[A-Za-zÀ-ÖØ-öø-ÿ]/.test(value) || !/\d/.test(value)) return "A senha precisa misturar letras e números.";
  if (username && value.toLowerCase() === String(username).toLowerCase()) return "A senha não pode ser igual ao usuário.";
  return null;
}

export function normalizeUsername(value) {
  const username = String(value || "").trim().toLowerCase();
  if (username.length < 3 || username.length > 120) return null;
  // Usuário simples ou e-mail.
  if (!/^[a-z0-9][a-z0-9._@+-]*$/.test(username)) return null;
  if (username.includes("@") && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(username)) return null;
  return username;
}

export function normalizeSiteIds(value) {
  // V21.20.7: null/omitido NÃO significa mais todos os sites (ver
  // normalizeSiteAccess); "all" solto também não concede acesso amplo.
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return undefined; // inválido
  const ids = [...new Set(value.map(x => String(x || "").trim()).filter(x => x && x.length <= 120))];
  return ids.slice(0, 500);
}

// Nunca devolve hash de senha nem dado de sessão.
export function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    name: user.name || "",
    role: user.role,
    roleLabel: ROLE_LABELS[user.role] || user.role,
    siteAccess: siteAccessOf(user),
    siteIds: siteAccessOf(user) === "all" ? null : [...(Array.isArray(user.siteIds) ? user.siteIds : [])],
    active: user.active !== false,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
    lastLoginAt: user.lastLoginAt || null,
    passwordChangedAt: user.passwordChangedAt || null,
  };
}

// --- Sessões --------------------------------------------------------------
export function newSessionToken() {
  return crypto.randomBytes(32).toString("base64url");
}
export function sessionTokenHash(token) {
  return crypto.createHash("sha256").update(String(token || "")).digest("hex");
}
export function sessionIsValid(session, now = Date.now()) {
  return Boolean(session && !session.revokedAt && Number(session.expiresAt) > now);
}

// --- Força bruta ----------------------------------------------------------
// Janela deslizante em memória: após maxAttempts falhas, bloqueia por lockMs.
// A chave mistura usuário + IP; o IP nunca é gravado em disco/banco.
export function createLoginThrottle({ maxAttempts = 5, lockMs = 15 * 60 * 1000, windowMs = 15 * 60 * 1000 } = {}) {
  const failures = new Map();
  const prune = (key, now) => {
    const list = (failures.get(key) || []).filter(t => now - t < windowMs);
    if (list.length) failures.set(key, list); else failures.delete(key);
    return list;
  };
  return {
    retryAfterMs(key, now = Date.now()) {
      const list = prune(key, now);
      if (list.length < maxAttempts) return 0;
      return Math.max(0, list[list.length - maxAttempts] + lockMs - now);
    },
    recordFailure(key, now = Date.now()) {
      const list = prune(key, now);
      list.push(now);
      failures.set(key, list);
      if (failures.size > 5000) failures.clear();
      return list.length;
    },
    recordSuccess(key) { failures.delete(key); },
  };
}

export function timingSafeStringEqual(a, b) {
  const left = Buffer.from(String(a || ""));
  const right = Buffer.from(String(b || ""));
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

// --- Códigos de recuperação do dono (V21.20.1) ----------------------------
// Sem recuperação por e-mail: o dono gera códigos de uso único na Central,
// guarda fora do Radar (papel/gerenciador de senhas) e usa um deles para
// redefinir a própria senha se esquecer. Só o SHA-256 de cada código fica
// guardado (código tem ~60 bits de entropia, como o token de sessão);
// gerar de novo invalida todos os anteriores. Código usado é consumido.
const RECOVERY_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // sem 0/O, 1/I/L
export function generateRecoveryCodes(count = 10) {
  const codes = [];
  for (let i = 0; i < count; i++) {
    const bytes = crypto.randomBytes(12);
    const chars = [...bytes].map(b => RECOVERY_ALPHABET[b % RECOVERY_ALPHABET.length]).join("");
    codes.push(`RADAR-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`);
  }
  return codes;
}
export function normalizeRecoveryCode(code) {
  return String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}
export function recoveryCodeHash(code) {
  return crypto.createHash("sha256").update(normalizeRecoveryCode(code)).digest("hex");
}
export function recoveryCodeMatches(code, storedHash) {
  const actual = Buffer.from(recoveryCodeHash(code), "hex");
  const expected = Buffer.from(String(storedHash || ""), "hex");
  return expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
}

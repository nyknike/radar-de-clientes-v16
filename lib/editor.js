// V21.17.0 — Editor de sites avançado (Fase 4): regras puras do editor.
// Sem rede e sem DOM: ordem/presença de seções, galeria, histórico de
// alterações com limite de tamanho e sanitização do patch da IA
// (allowlist — o modelo nunca devolve HTML/JS executável nem chaves).

export const SECTION_KEYS = ["about", "items", "gallery", "reviews", "contact", "faq", "team", "offers", "location"];
export const EDITOR_FONTS = ["system-ui", "Georgia", "Verdana", "Trebuchet MS", "Impact", "Courier New", "Arial", "Palatino Linotype", "Segoe UI"];
export const HISTORY_LIMIT = 10;
export const HISTORY_MAX_BYTES = 1500000; // ~1,5 MB por projeto, no máximo

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
export function isHexColor(value) { return typeof value === "string" && HEX_RE.test(value); }
export function isEditorFont(value) { return EDITOR_FONTS.includes(value); }

// Seções na ordem definida pelo usuário (ed.sections), sem duplicar e sem
// perder nenhuma conhecida: as que faltarem entram no fim, desligadas se
// não estavam na lista original.
export function orderedSections(sections) {
  const list = Array.isArray(sections) ? sections : [];
  const seen = new Set();
  const out = [];
  for (const sec of list) {
    const k = sec && typeof sec === "object" ? String(sec.k || "") : String(sec || "");
    if (!SECTION_KEYS.includes(k) || seen.has(k)) continue;
    seen.add(k);
    out.push({ k, on: sec && typeof sec === "object" ? sec.on !== false : true });
  }
  for (const k of SECTION_KEYS) if (!seen.has(k)) out.push({ k, on: false });
  return out;
}

export function moveItem(list, index, direction) {
  const arr = Array.isArray(list) ? [...list] : [];
  const i = Math.floor(Number(index));
  const j = direction === "up" ? i - 1 : direction === "down" ? i + 1 : i;
  if (i < 0 || i >= arr.length || j < 0 || j >= arr.length || i === j) return arr;
  [arr[i], arr[j]] = [arr[j], arr[i]];
  return arr;
}

export function toggleSection(sections, key, on) {
  return orderedSections(sections).map(sec => sec.k === key ? { ...sec, on: Boolean(on) } : sec);
}

// Galeria: só strings não vazias, no máximo 12 imagens.
export function normalizeGallery(gallery) {
  return (Array.isArray(gallery) ? gallery : []).filter(x => typeof x === "string" && x.trim()).slice(0, 12);
}
export function moveGalleryImage(gallery, index, direction) {
  return moveItem(normalizeGallery(gallery), index, direction);
}
export function removeGalleryImage(gallery, index) {
  const arr = normalizeGallery(gallery);
  const i = Math.floor(Number(index));
  if (i < 0 || i >= arr.length) return arr;
  arr.splice(i, 1);
  return arr;
}

// --- Histórico de alterações -------------------------------------------------
// Snapshot = cópia profunda do projeto sem o próprio histórico (para não
// crescer em cascata). pushHistory limita quantidade e tamanho total,
// descartando os mais antigos primeiro.
export function makeHistorySnapshot(project, label = "Alteração", now = new Date()) {
  const copy = JSON.parse(JSON.stringify(project || {}));
  delete copy.history;
  return { id: `hist-${now.getTime()}-${Math.random().toString(36).slice(2, 8)}`, label: String(label || "Alteração").slice(0, 80), savedAt: now.toISOString(), project: copy };
}

export function pushHistory(history, snapshot, { limit = HISTORY_LIMIT, maxBytes = HISTORY_MAX_BYTES } = {}) {
  let out = [...(Array.isArray(history) ? history : []), snapshot].filter(x => x && x.project);
  while (out.length > limit) out.shift();
  while (out.length > 1 && JSON.stringify(out).length > maxBytes) out.shift();
  return out;
}

export function restoreHistorySnapshot(history, snapshotId) {
  const found = (Array.isArray(history) ? history : []).find(x => x && String(x.id) === String(snapshotId));
  if (!found) return null;
  return JSON.parse(JSON.stringify(found.project));
}

// --- Patch da IA (allowlist) --------------------------------------------------
// Aceita só campos conhecidos e validados. Qualquer outra coisa que o
// modelo devolver (HTML, script, chave, preço inventado em campo novo)
// é descartada aqui, no servidor, antes de chegar ao editor.
export function sanitizeAiPatch(parsed, currentItems = []) {
  const src = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  const patch = {};
  const text = (key, max) => { if (typeof src[key] === "string" && src[key].trim()) patch[key] = src[key].slice(0, max); };
  text("title", 180); text("tagline", 100); text("description", 1200); text("aboutText", 1400);
  if (Array.isArray(src.highlights)) patch.highlights = src.highlights.slice(0, 4).map(x => ({ title: String(x?.title || "").slice(0, 90), desc: String(x?.desc || "").slice(0, 240) })).filter(x => x.title && x.desc);
  if (Array.isArray(src.faqItems)) patch.faqItems = src.faqItems.slice(0, 5).map(x => ({ q: String(x?.q || "").slice(0, 140), a: String(x?.a || "").slice(0, 320) })).filter(x => x.q && x.a);
  for (const key of ["c1", "c2", "backgroundColor", "textColor", "surfaceColor", "titleColor"]) if (isHexColor(src[key])) patch[key] = src[key];
  if (isEditorFont(src.font)) patch.font = src.font;
  if (isEditorFont(src.headingFont)) patch.headingFont = src.headingFont;
  const num = (key, min, max) => { const n = Number(src[key]); if (Number.isFinite(n) && n >= min && n <= max) patch[key] = Math.round(n); };
  num("headingSize", 32, 88); num("bodySize", 12, 24);
  num("bannerPositionX", 0, 100); num("bannerPositionY", 0, 100);
  num("titleOffsetX", -180, 180); num("titleOffsetY", -140, 140);
  if (["comfortable", "compact"].includes(src.density)) patch.density = src.density;
  if (typeof src.dark === "boolean") patch.dark = src.dark;
  if (["pill", "round", "square"].includes(src.btn)) patch.btn = src.btn;
  if (["round", "square", "pill"].includes(src.imageShape)) patch.imageShape = src.imageShape;
  if (["auto", "premium", "modern", "urban", "minimal", "vibrant"].includes(src.visualStyle)) patch.visualStyle = src.visualStyle;
  if (["heroSplit", "heroFull", "heroCentered", "editorial"].includes(src.layoutVariant)) patch.layoutVariant = src.layoutVariant;
  if (["left", "center", "right"].includes(src.heroTextAlign)) patch.heroTextAlign = src.heroTextAlign;
  if (Array.isArray(src.sections)) {
    const sections = orderedSections(src.sections);
    // Só aplica se o modelo mandou pelo menos uma seção conhecida.
    if (src.sections.some(sec => SECTION_KEYS.includes(String(sec?.k || sec || "")))) patch.sections = sections;
  }
  if (Array.isArray(src.items)) {
    patch.items = src.items.slice(0, 12).map((x, i) => ({
      cat: String(x?.cat || "").slice(0, 80), name: String(x?.name || "").slice(0, 120),
      // Preço: mantém o atual se o modelo não mandar um igual ao existente;
      // nunca inventa preço novo para item que já tinha preço.
      price: String(x?.price || currentItems[i]?.price || "").slice(0, 50),
      desc: String(x?.desc || "").slice(0, 300), img: currentItems[i]?.img || "",
    })).filter(x => x.name);
  }
  return patch;
}

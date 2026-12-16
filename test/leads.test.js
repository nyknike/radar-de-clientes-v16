import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  normalizeLead, findDuplicateLead, importLeads, parseCsvRows, analyzeLead,
  filterLeads, leadSummary, validateContact, applyContact, applyStatusChange,
  leadToSiteDraft, sanitizeAiLeadSummary, buildLeadAiData,
} from "../lib/leads.js";

// V21.20.0 — Radar comercial inteligente (Fase 6). Sem rede externa, sem
// conta real e sem IA: o HTTP local roda sem OPENROUTER_API_KEY de propósito.
const SECRET = "segredo-teste-190";
const NOW = "2026-12-15T23:00:00.000Z";
let seq = 0;
const idGen = () => `lead-teste-${++seq}`;
const makeLead = input => {
  const normalized = normalizeLead(input, { now: NOW, id: idGen() });
  assert.equal(normalized.ok, true, normalized.error);
  return normalized.lead;
};

// --- Unidade: importação CSV/lista colada ----------------------------------
test("importação CSV com cabeçalho e ';': cria, relata duplicado e linha quebrada sem derrubar", () => {
  const text = [
    "nome;segmento;telefone;whatsapp;instagram;site;bairro;nota;avaliacoes;cardapio_online;pagamento_online",
    "Bella Pizza;Pizzaria;(48) 3333-0000;(48) 99999-0000;@bellapizza;não;Centro;4,8;132;não;não",
    "Bella Pizza;Pizzaria;48 3333-0000;;;;Centro;;;;",
    ";Pizzaria;(48) 3333-1111;;;;Centro;;;;",
    "Cantina Boa;Restaurante;(48) 3333-2222;;;http://cantina.example.com.br;Trindade;9;10;;",
    "Barbearia Sul;Barbearia;(48) 3333-3333;;@barbeariasul;;Sul;4,2;40;;sim",
  ].join("\n");
  const imported = importLeads([], text, { now: NOW, idGen });
  assert.equal(imported.ok, true);
  assert.equal(imported.result.headerDetected, true);
  assert.equal(imported.result.delimiter, ";");
  assert.equal(imported.result.created, 2);
  assert.equal(imported.result.duplicates, 1);
  assert.equal(imported.result.errors, 2);
  assert.deepEqual(imported.result.errorRows.map(r => r.line), [4, 5]);
  assert.match(imported.result.errorRows[1].error, /Nota de avaliação inválida/);
  const bella = imported.created[0];
  assert.equal(bella.noWebsite, true, "'não' no site = ausência confirmada");
  assert.equal(bella.rating, 4.8);
  assert.equal(bella.onlineMenu, "nao");
  assert.equal(bella.source, "importacao");
});

test("importação com ',' e aspas: vírgula dentro de aspas, aspas escapadas e CRLF", () => {
  const text = 'nome,segmento,endereco,bairro,nota\r\n"Padaria ""Pão Quente""",Padaria,"Rua A, 100",Centro,"4,9"\r\nLoja Sul,Loja,"Rua B, 200",Sul,4.5\r\n';
  const imported = importLeads([], text, { now: NOW, idGen });
  assert.equal(imported.ok, true);
  assert.equal(imported.result.delimiter, ",");
  assert.equal(imported.result.created, 2);
  assert.equal(imported.created[0].name, 'Padaria "Pão Quente"');
  assert.equal(imported.created[0].address, "Rua A, 100");
  assert.equal(imported.created[0].rating, 4.9);
  const broken = parseCsvRows('nome;site\n"Empresa sem fechar;www.exemplo.com.br', ";");
  assert.match(broken.error.error, /Aspas não fechadas/);
});

test("importação sem cabeçalho usa a ordem documentada e lista só de nomes funciona", () => {
  const positional = importLeads([], "Mercado Central;Mercado;(48) 3333-4444;;;;Centro", { now: NOW, idGen });
  assert.equal(positional.result.headerDetected, false);
  assert.equal(positional.created[0].segment, "Mercado");
  assert.equal(positional.created[0].neighborhood, "Centro");
  const namesOnly = importLeads([], "Empresa Um\nEmpresa Dois\n", { now: NOW, idGen });
  assert.equal(namesOnly.result.created, 2);
  assert.equal(importLeads([], "   ").ok, false);
  const extra = importLeads([], "nome;segmento\nEmpresa X;Loja;coluna;a;mais;que;o;cabecalho;extra;extra;extra;extra;extra;extra;extra;extra", { now: NOW, idGen });
  assert.equal(extra.result.errors, 1);
  assert.match(extra.result.errorRows[0].error, /Colunas a mais/);
});

test("deduplicação: nome + telefone/site/Instagram normalizados", () => {
  const existing = [makeLead({ name: "Bella Pizza", phone: "(48) 99999-0000", website: "www.bellapizza.com.br", instagram: "@BellaPizza" })];
  assert.ok(findDuplicateLead(existing, makeLead({ name: "bella pizza", whatsapp: "+55 48 99999-0000" })), "telefone com/sem 55");
  assert.ok(findDuplicateLead(existing, makeLead({ name: "Bella Pizza", website: "https://bellapizza.com.br/cardapio" })), "site sem www");
  assert.ok(findDuplicateLead(existing, makeLead({ name: "Bella Pizza", instagram: "instagram.com/bellapizza" })), "instagram");
  assert.equal(findDuplicateLead(existing, makeLead({ name: "Bella Pizza Filial", phone: "(48) 99999-0000" })), null, "nome diferente não é duplicado");
  assert.equal(findDuplicateLead(existing, existing[0], existing[0].id), null, "editar o próprio lead não conflita consigo");
});

// --- Unidade: análise, oportunidades e classificação ------------------------
test("pontuação transparente: cada ponto com motivo; não informado nunca vira fato", () => {
  const unknown = makeLead({ name: "Empresa Sem Dados", segment: "Pizzaria" });
  const analysis = analyzeLead(unknown);
  assert.equal(analysis.presenceScore, 0);
  assert.ok(analysis.items.every(item => item.state === "nao-informado" && /não informad/.test(item.reason)));
  assert.ok(analysis.opportunities.every(opp => opp.basedOn === "cadastro"));
  assert.ok(analysis.opportunities.some(opp => opp.key === "site-nao-informado"));
  assert.ok(!analysis.opportunities.some(opp => opp.key === "sem-site"), "sem confirmação, não afirma que não tem site");
  assert.match(analysis.note, /não é prova de ausência/);

  const confirmed = makeLead({
    name: "Bella Pizza", segment: "Pizzaria", whatsapp: "(48) 99999-0000", instagram: "@bellapizza",
    noWebsite: true, onlineMenu: "nao", onlinePayment: "nao", instagramOrderLink: "nao",
    rating: "4,8", reviewsCount: 132, neighborhood: "Centro", address: "Rua A, 100", phone: "(48) 3333-0000",
  });
  const confirmedAnalysis = analyzeLead(confirmed);
  // whatsapp 15 + instagram 10 + avaliações 10 + contato 5 + endereço 5 = 45
  assert.equal(confirmedAnalysis.presenceScore, 45);
  assert.equal(confirmedAnalysis.items.reduce((sum, item) => sum + item.points, 0), 45);
  assert.equal(confirmedAnalysis.items.find(item => item.key === "site").state, "confirmado-ausente");
  for (const key of ["sem-site", "sem-cardapio-online", "sem-pagamento-online", "instagram-sem-link-pedido"]) {
    assert.ok(confirmedAnalysis.opportunities.some(opp => opp.key === key), key);
  }
  assert.equal(confirmedAnalysis.derivedPriority, "alta");
  assert.ok(confirmedAnalysis.priorityReasons.length >= 1);
});

test("presença completa pontua alto, site http perde pontos e prioridade manual vence", () => {
  const complete = makeLead({
    name: "Cantina Completa", segment: "Restaurante", phone: "(48) 3333-0000", whatsapp: "(48) 99999-0000",
    email: "contato@cantina.com.br", instagram: "@cantina", website: "https://www.cantina.com.br",
    menuUrl: "https://www.cantina.com.br/cardapio", onlinePayment: "sim", instagramOrderLink: "sim",
    rating: 4.9, reviewsCount: 500, address: "Rua B, 200", neighborhood: "Centro",
  });
  const analysis = analyzeLead(complete);
  assert.equal(analysis.presenceScore, 100);
  assert.equal(analysis.opportunities.length, 0);
  assert.equal(analysis.derivedPriority, "baixa");
  assert.equal(analysis.completeness, 100);

  const http = analyzeLead(makeLead({ name: "Site Antigo", website: "http://antigo.com.br" }));
  assert.equal(http.items.find(item => item.key === "site").points, 15);
  assert.ok(http.opportunities.some(opp => opp.key === "site-sem-https"));

  const manual = analyzeLead({ ...complete, priorityManual: "alta" });
  assert.equal(manual.effectivePriority, "alta");
  assert.equal(manual.prioritySource, "manual");
});

test("validação do cadastro: nome, e-mail, telefone, site e nota inválidos são recusados", () => {
  assert.equal(normalizeLead({ name: "" }).ok, false);
  assert.match(normalizeLead({ name: "Empresa", email: "sem-arroba" }).error, /E-mail inválido/);
  assert.match(normalizeLead({ name: "Empresa", phone: "123" }).error, /Telefone inválido/);
  assert.match(normalizeLead({ name: "Empresa", website: "javascript:alert(1)" }).error, /Site:/);
  assert.match(normalizeLead({ name: "Empresa", rating: "7" }).error, /Nota/);
  const ok = makeLead({ name: "Empresa <b>Teste</b>", website: "empresa.com.br" });
  assert.equal(ok.name, "Empresa b Teste /b");
  assert.equal(ok.website, "https://empresa.com.br/");
});

// --- Unidade: pipeline, histórico, filtros e site ----------------------------
test("pipeline e histórico manuais: contato move novo->contatado e status registra no histórico", () => {
  const lead = makeLead({ name: "Empresa Pipeline" });
  assert.equal(validateContact({ channel: "pombo-correio", note: "oi" }).ok, false);
  assert.equal(validateContact({ channel: "whatsapp" }).ok, false, "sem nota nem próximo passo");
  const validated = validateContact({ channel: "whatsapp", note: "Falei com a dona", nextStep: "Enviar proposta", nextDate: "2026-12-20", date: "2026-12-15" });
  assert.equal(validated.ok, true);
  const contacted = applyContact(lead, validated.contact, { id: "h1", now: NOW });
  assert.equal(contacted.status, "contatado");
  assert.equal(contacted.history.length, 1);
  assert.equal(contacted.lastContactAt, "2026-12-15T12:00:00.000Z");
  const proposed = applyStatusChange(contacted, "proposta", { id: "h2", now: NOW });
  assert.equal(proposed.ok, true);
  assert.equal(proposed.lead.history.at(-1).kind, "status");
  assert.equal(proposed.lead.history.at(-1).from, "contatado");
  assert.equal(applyStatusChange(contacted, "inventado").ok, false);
  assert.equal(applyStatusChange(contacted, "contatado").changed, false);
});

test("filtros e ordenação: status, prioridade, bairro/segmento, texto e próximo passo", () => {
  const leads = [
    makeLead({ name: "Pizzaria Centro", segment: "Pizzaria", neighborhood: "Centro", noWebsite: true, onlineMenu: "nao", onlinePayment: "nao", status: "novo" }),
    makeLead({ name: "Loja Sul", segment: "Loja", neighborhood: "Sul", website: "https://lojasul.com.br", instagram: "@lojasul", whatsapp: "(48) 99999-1111", status: "fechou" }),
    makeLead({ name: "Barbearia Centro", segment: "Barbearia", neighborhood: "Centro", status: "contatado" }),
  ];
  assert.deepEqual(filterLeads(leads, { status: "novo" }).map(l => l.name), ["Pizzaria Centro"]);
  assert.deepEqual(filterLeads(leads, { priority: "alta" }).map(l => l.name), ["Pizzaria Centro"]);
  assert.equal(filterLeads(leads, { neighborhood: "centro" }).length, 2);
  assert.deepEqual(filterLeads(leads, { segment: "barbearia" }).map(l => l.name), ["Barbearia Centro"]);
  assert.deepEqual(filterLeads(leads, { q: "pizzaria centro" }).map(l => l.name), ["Pizzaria Centro"]);
  assert.equal(filterLeads(leads, { sort: "nome" })[0].name, "Barbearia Centro");
  assert.equal(filterLeads(leads, { sort: "presenca-maior" })[0].name, "Loja Sul");
  const summary = leadSummary(leads, { today: "2026-12-15" });
  assert.equal(summary.total, 3);
  assert.equal(summary.byStatus.fechou, 1);
  assert.equal(summary.byPriority.alta, 1);
});

test("site a partir do lead: rascunho pré-preenchido, vinculado e sem publicar", () => {
  const lead = makeLead({
    name: "Bella Pizza", segment: "Pizzaria", phone: "(48) 3333-0000", whatsapp: "(48) 99999-0000",
    instagram: "@bellapizza", address: "Rua A, 100", neighborhood: "Centro", city: "Florianópolis",
  });
  const draft = leadToSiteDraft(lead, { id: "site-do-lead", now: NOW });
  assert.equal(draft.leadId, lead.id);
  assert.equal(draft.name, "Bella Pizza");
  assert.equal(draft.type, "pizza");
  assert.equal(draft.whatsapp, "(48) 99999-0000");
  assert.equal(draft.instagram, "@bellapizza");
  assert.match(draft.address, /Rua A, 100 — Centro — Florianópolis/);
  assert.equal(draft.published, false);
  assert.deepEqual(draft.items, [], "nenhum produto/preço inventado");
});

test("IA allowlist: só resumo/prioridade/próximo passo e chaves calculadas; dados só do cadastro", () => {
  const lead = makeLead({ name: "Bella Pizza", segment: "Pizzaria", noWebsite: true, onlineMenu: "nao" });
  const analysis = analyzeLead(lead);
  const clean = sanitizeAiLeadSummary({
    summary: "Pizzaria sem site confirmado e sem cardápio online.",
    suggestedPriority: "alta", nextStep: "Confirmar interesse pessoalmente",
    opportunityKeys: ["sem-site", "chave-inventada", "sem-cardapio-online"],
    html: "<script>alert(1)</script>", telefoneInventado: "48999999999",
  }, analysis);
  assert.deepEqual(clean.opportunityKeys, ["sem-site", "sem-cardapio-online"]);
  assert.equal(clean.html, undefined);
  assert.equal(clean.telefoneInventado, undefined);
  assert.equal(sanitizeAiLeadSummary({ suggestedPriority: "alta" }, analysis), null, "sem resumo não aceita");
  const data = buildLeadAiData(lead, analysis);
  assert.equal(data.site, "confirmado: não tem");
  assert.equal(data.whatsapp, "não informado");
  assert.ok(!JSON.stringify(data).includes("99999"), "não inventa contato");
});

// --- HTTP local: CRM completo sem IA configurada -----------------------------
let server, base, dataDir;
test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "radar-190-"));
  const platform = { id: "site1", name: "Cantina Teste", type: "restaurant", level: "professional", whatsapp: "48999999999", items: [{ cat: "Pratos", name: "Massa", price: "49,90", desc: "", img: "", active: true }] };
  fs.writeFileSync(path.join(dataDir, "radar-state.json"), JSON.stringify({
    sales: [], events: [], reservations: [], orders: [], clientData: {},
    platforms: [platform],
    publishedSites: [{ id: "site1", platform, html: "<!doctype html><html><body>Massa R$ 49,90</body></html>" }],
  }));
  const port = 19900 + Math.floor(Math.random() * 90);
  base = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ["server.js"], {
    cwd: new URL("..", import.meta.url).pathname,
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, NODE_ENV: "development", ADMIN_PANEL_SECRET: SECRET, SUPABASE_URL: "", SUPABASE_SERVICE_ROLE_KEY: "", OPENROUTER_API_KEY: "", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (let i = 0; i < 50; i++) {
    try { const r = await fetch(`${base}/api/health`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("servidor de teste não subiu");
});
test.after(() => { server?.kill(); if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true }); });

const admin = { "Content-Type": "application/json", Authorization: `Bearer ${SECRET}` };
async function call(method, url, body, headers = admin) {
  const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

test("HTTP: health V21.20.0 com leads, rotas protegidas e cadastro com duplicado 409", async () => {
  const health = await (await fetch(`${base}/api/health`)).json();
  assert.equal(health.version, "V21.20.0");
  assert.equal(health.leads.total, 0);
  const denied = await call("GET", "/api/admin/leads", undefined, { "Content-Type": "application/json" });
  assert.equal(denied.status, 401);

  const created = await call("POST", "/api/admin/leads", {
    name: "Bella Pizza", segment: "Pizzaria", phone: "(48) 3333-0000", whatsapp: "(48) 99999-0000",
    instagram: "@bellapizza", noWebsite: true, onlineMenu: "nao", onlinePayment: "nao",
    rating: "4,8", reviewsCount: 132, neighborhood: "Centro",
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.lead.analysis.effectivePriority, "alta");
  assert.ok(created.data.lead.analysis.items.length >= 8);

  const duplicate = await call("POST", "/api/admin/leads", { name: "Bella Pizza", whatsapp: "+55 48 99999-0000" });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.data.existingId, created.data.lead.id);

  const invalid = await call("POST", "/api/admin/leads", { name: "Empresa", email: "invalido" });
  assert.equal(invalid.status, 400);
});

test("HTTP: importação, filtros, contato manual, pipeline e IA desligada sem quebrar o CRM", async () => {
  const imported = await call("POST", "/api/admin/leads/import", {
    text: "nome;segmento;telefone;bairro\nLoja Sul;Loja;(48) 3333-5555;Sul\nLoja Sul;Loja;48 3333-5555;Sul\n;Loja;;Sul",
  });
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  assert.deepEqual(
    [imported.data.result.created, imported.data.result.duplicates, imported.data.result.errors], [1, 1, 1]);

  const filtered = await call("GET", "/api/admin/leads?neighborhood=centro&priority=alta");
  assert.deepEqual(filtered.data.leads.map(l => l.name), ["Bella Pizza"]);
  const bella = filtered.data.leads[0];

  const contact = await call("POST", `/api/admin/leads/${bella.id}/contacts`, {
    channel: "presencial", note: "Passei na loja e falei com a dona", nextStep: "Mostrar demonstração", nextDate: "2026-12-20",
  });
  assert.equal(contact.status, 200, JSON.stringify(contact.data));
  assert.equal(contact.data.lead.status, "contatado");
  assert.equal(contact.data.lead.history.length, 1);
  assert.equal(contact.data.lead.nextStep.nextDate, "2026-12-20");

  const status = await call("PATCH", `/api/admin/leads/${bella.id}`, { status: "proposta", priorityManual: "media" });
  assert.equal(status.data.lead.status, "proposta");
  assert.equal(status.data.lead.analysis.effectivePriority, "media");
  assert.equal(status.data.lead.analysis.prioritySource, "manual");
  assert.equal(status.data.lead.history.at(-1).kind, "status");

  const ai = await call("POST", `/api/admin/leads/${bella.id}/ai-summary`, {});
  assert.equal(ai.status, 503, "sem chave, IA responde desligada");
  assert.match(ai.data.error, /funciona normalmente sem ela/);
  const stillWorks = await call("GET", "/api/admin/leads");
  assert.equal(stillWorks.data.summary.total, 2);
});

test("HTTP: criar site do lead pré-preenche, vincula, não publica e é idempotente", async () => {
  const list = await call("GET", "/api/admin/leads?q=bella");
  const bella = list.data.leads[0];
  const created = await call("POST", `/api/admin/leads/${bella.id}/create-site`, {});
  assert.equal(created.status, 200, JSON.stringify(created.data));
  assert.equal(created.data.published, false);
  assert.equal(created.data.platform.name, "Bella Pizza");
  assert.equal(created.data.platform.type, "pizza");
  assert.equal(created.data.platform.whatsapp, "(48) 99999-0000");
  assert.equal(created.data.platform.leadId, bella.id);
  assert.equal(created.data.lead.siteId, created.data.platform.id);

  const again = await call("POST", `/api/admin/leads/${bella.id}/create-site`, {});
  assert.equal(again.data.alreadyLinked, true);
  assert.equal(again.data.platform.id, created.data.platform.id);

  const sites = await call("GET", "/api/admin/sites");
  const draft = sites.data.sites.find(s => s.id === created.data.platform.id);
  assert.equal(draft.status, "rascunho", "site do lead nasce rascunho, não publicado");
  const publicSite = await call("GET", `/api/site/${created.data.platform.id}`, undefined, { "Content-Type": "application/json" });
  assert.notEqual(publicSite.data.platform?.published, true);

  // Salvar o estado pelo painel (sales/platforms) não apaga os leads.
  const state = await call("GET", "/api/state");
  assert.equal(state.data.state.leads.length, 2);
  await call("PUT", "/api/state", { sales: state.data.state.sales, platforms: state.data.state.platforms, clientData: {} });
  const after = await call("GET", "/api/admin/leads");
  assert.equal(after.data.summary.total, 2);
  assert.equal(after.data.summary.comSiteVinculado, 1);
});

test("interface do Radar comercial presente e preço 49,90 preservado no site existente", async () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
  for (const marker of ["leadsPanel", "leadDialog", "leadImportDialog", "Radar comercial", "Não informado", "nenhum contato é automático"]) {
    assert.ok(html.includes(marker), marker);
  }
  for (const marker of ["loadLeads", "saveLeadFromResult", "data-save-lead", "createSiteFromLead", "/api/admin/leads/import"]) {
    assert.ok(app.includes(marker), marker);
  }
  const site = await call("GET", "/api/site/site1", undefined, { "Content-Type": "application/json" });
  assert.equal(site.data.platform.items[0].price, "49,90");
  assert.ok(!JSON.stringify(site.data).includes("NaN"));
});

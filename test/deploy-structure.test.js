import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const requiredModules = [
  "../lib/site-builder.js",
  "../lib/order-utils.js",
  "../config/integrations.js",
  "../lib/payments.js",
  "../lib/bookings.js",
  "../lib/editor.js",
  "../lib/publishing.js",
  "../lib/leads.js",
  "../lib/auth.js",
  "../lib/reports.js",
  "../lib/backup.js",
  "../lib/security.js",
];

test("todos os módulos importados pelo servidor existem no pacote", () => {
  for (const modulePath of requiredModules) {
    assert.equal(fs.existsSync(new URL(modulePath, import.meta.url)), true, `Módulo ausente: ${modulePath}`);
  }
});


test("cópias de compatibilidade permanecem sincronizadas com os módulos canônicos", () => {
  assert.equal(fs.readFileSync(new URL("../site-builder.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/site-builder.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../order-utils.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/order-utils.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../payments.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/payments.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../bookings.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/bookings.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../editor.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/editor.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../integrations.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../config/integrations.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../publishing.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/publishing.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../leads.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/leads.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../auth.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/auth.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../reports.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/reports.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../backup.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/backup.js", import.meta.url), "utf8"));
  assert.equal(fs.readFileSync(new URL("../security.js", import.meta.url), "utf8"), fs.readFileSync(new URL("../lib/security.js", import.meta.url), "utf8"));
});

test("pacote e configuração Render possuem comandos de execução", () => {
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  const render = fs.readFileSync(new URL("../render.yaml", import.meta.url), "utf8");
  assert.equal(pkg.version, "21.20.2");
  assert.equal(pkg.scripts.start, "node server.js");
  assert.match(render, /buildCommand: npm install/);
  assert.match(render, /startCommand: npm start/);
});

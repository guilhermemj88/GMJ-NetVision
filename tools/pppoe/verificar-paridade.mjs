#!/usr/bin/env node
// Gate de paridade da publicação: o bundle candidato não pode perder nenhuma
// rota da API nem ferramenta do MCP que já exista na release em execução.
//
// Uso:
//   node tools/pppoe/verificar-paridade.mjs \
//     --base-server /caminho/server.cjs        --new-server <candidato>/server.cjs \
//     --base-tools  /caminho/engineering-tools.js --new-tools <candidato>/engineering-tools.js
//
// Saída: FALTANDO (bloqueia, exit 4) e NOVAS (informativo). Nada é publicado.

import { readFileSync } from 'node:fs';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  const value = process.argv[i + 1];
  if (!key.startsWith('--') || value === undefined) {
    console.error(`argumento invalido: ${key}`);
    process.exit(2);
  }
  args.set(key, value);
}

function required(name) {
  const value = args.get(name);
  if (!value) {
    console.error(`faltou ${name}`);
    process.exit(2);
  }
  return value;
}

function uniqueSorted(values) {
  return [...new Set(values)].sort();
}

function apiRoutes(file) {
  const text = readFileSync(file, 'utf8');
  const re = /["'`](\/api\/[A-Za-z0-9\-_:\/\.]+)["'`]/g;
  const found = [];
  let match;
  while ((match = re.exec(text))) found.push(match[1].replace(/\/$/, ''));
  return new Set(uniqueSorted(found));
}

function mcpTools(file) {
  const text = readFileSync(file, 'utf8');
  const re = /(?:reg|registerTool)\(\s*["'`]([A-Za-z0-9_]+)["'`]/g;
  const found = [];
  let match;
  while ((match = re.exec(text))) found.push(match[1]);
  return new Set(uniqueSorted(found));
}

function compare(label, base, candidate) {
  const missing = [...base].filter((item) => !candidate.has(item));
  const added = [...candidate].filter((item) => !base.has(item));
  console.log(`${label}: base=${base.size} candidato=${candidate.size}`);
  console.log(`  faltando (${missing.length}): ${missing.length ? missing.join(', ') : 'nenhum'}`);
  console.log(`  novas (${added.length}): ${added.length ? added.join(', ') : 'nenhuma'}`);
  return missing;
}

const baseServer = required('--base-server');
const newServer = required('--new-server');
const missingRoutes = compare('rotas da API', apiRoutes(baseServer), apiRoutes(newServer));

let missingTools = [];
if (args.has('--base-tools') || args.has('--new-tools')) {
  const baseTools = required('--base-tools');
  const newTools = required('--new-tools');
  missingTools = compare('ferramentas do MCP', mcpTools(baseTools), mcpTools(newTools));
}

if (missingRoutes.length || missingTools.length) {
  console.error('PARIDADE: FAIL - o candidato remove itens que existem na release ativa.');
  process.exit(4);
}
console.log('PARIDADE: OK - o candidato preserva todas as rotas e ferramentas da release ativa.');
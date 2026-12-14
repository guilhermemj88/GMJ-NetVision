/**
 * Comparacao ESTRUTURAL, SEMANTICA e de INVARIANTES entre o /api/hosts atual e o
 * baseline capturado no preflight. Nao compara sha256 do corpo (dados SNMP
 * dinamicos): compara identidade, forma e coerencia.
 *
 * Uso: node compare.js <hosts.json> <baseline.json>
 * Saida: linhas "OK ..." / "FAIL ..."; exit 1 se qualquer invariante quebrar.
 */
const fs = require('node:fs');

const [hostsPath, baselinePath] = process.argv.slice(2);
const hosts = JSON.parse(fs.readFileSync(hostsPath, 'utf8'));
const base = JSON.parse(fs.readFileSync(baselinePath, 'utf8'));
const fail = [];
const pass = [];
const expect = (cond, message) => (cond ? pass : fail).push(message);

expect(Array.isArray(hosts), 'resposta e array JSON');

if (Array.isArray(hosts)) {
  const ids = hosts.map((h) => h.id).sort();
  const sameIds = ids.length === base.ids.length && ids.every((id, i) => id === base.ids[i]);
  expect(sameIds, `conjunto de hostIds identico ao baseline (${ids.length} vs ${base.ids.length})`);

  const sorted = hosts.every((h, i) => i === 0 || hosts[i - 1].hostname <= h.hostname);
  expect(sorted, 'ordenacao por hostname preservada');

  let countMismatch = 0;
  let sourceMismatch = 0;
  let lostHostname = 0;
  let invalidCounter = 0;
  let missingInterfaceId = 0;

  for (const host of hosts) {
    const b = base.byId[host.id];
    if (!b) {
      fail.push(`host inesperado ${host.id}`);
      continue;
    }
    expect(b.hostname === host.hostname, host.hostname === b.hostname ? `hostname de ${host.id} preservado` : `hostname mudou em ${host.id}`);
    const interfaces = Array.isArray(host.interfaces) ? host.interfaces.length : -1;
    if (interfaces !== b.interfaces) countMismatch += 1;
    if (b.hasDetectedHostname && !host.detectedHostname) lostHostname += 1;
    if (b.pppSource && host.pppSource !== b.pppSource) sourceMismatch += 1;
    if (host.pppSupported !== undefined && b.pppSupported !== Boolean(host.pppSupported)) {
      fail.push(`pppSupported mudou em ${host.hostname}`);
    }
    if (host.pppOnline !== undefined && !Number.isFinite(Number(host.pppOnline))) invalidCounter += 1;
    if (Number(host.pppOnline ?? 0) < 0) invalidCounter += 1;
    for (const item of host.interfaces ?? []) {
      if (!item.id) missingInterfaceId += 1;
    }
  }

  expect(countMismatch === 0, `contagem de interfaces por equipamento igual ao baseline (${countMismatch} divergencias)`);
  expect(lostHostname === 0, `detectedHostname preservado onde existia (${lostHostname} perdas)`);
  expect(sourceMismatch === 0, `pppSource preservado (${sourceMismatch} divergencias)`);
  expect(invalidCounter === 0, `pppOnline numerico e >= 0 em todos (${invalidCounter} invalidos)`);
  expect(missingInterfaceId === 0, `toda interface tem id (${missingInterfaceId} sem id)`);

  const ppp = hosts.filter((h) => h.pppSupported);
  console.log(`INFO hosts=${hosts.length} interfaces=${hosts.reduce((a, h) => a + (h.interfaces?.length ?? 0), 0)}`);
  console.log(`INFO ppp devices=${ppp.length} online=${ppp.reduce((a, h) => a + Number(h.pppOnline ?? 0), 0)}`);
}

for (const message of pass) console.log(`OK   ${message}`);
for (const message of fail) console.log(`FAIL ${message}`);
process.exit(fail.length ? 1 : 0);

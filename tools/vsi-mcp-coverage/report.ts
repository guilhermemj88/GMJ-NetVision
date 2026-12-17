/**
 * Relatorio OFFLINE de cobertura do diagnostico MCP (nenhum banco, nenhuma rede, nenhum SSH).
 *   cd apps/api && npx tsx ../../tools/vsi-mcp-coverage/report.ts <snapshot.json> [politica.json]
 * snapshot = { denied: string[], hosts: [{ id, name, vendor, model, deviceType, sshEnabled, credentialConfigured, ipv4, port, context, bgp, vsis, sysDescr }] }
 * Usa a MESMA avaliacao (`assessAll`) da API; imprime a tabela, os totais, a matriz de ferramentas por familia e a linha
 * `MCP_VSI_ALLOWED_HOST_IDS` que o drop-in do MCP dedicado deveria ter para a politica dada.
 */
import { readFileSync } from 'node:fs';
import type { HostRecord } from '@gmj/shared';
import { VSI_MCP_FAMILIES } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/access-profile';
import { VSI_MCP_OPERATIONS } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/command-policy';
import { assessAll, coveragePolicySchema, type CoverageAssessment } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/coverage-policy';
import { toolInfos } from '../../apps/api/src/infrastructure/mpls/vsi-mcp/web-policy';

interface Row { id: string; name: string; vendor: string | null; model: string | null; deviceType: string; sshEnabled: boolean; credentialConfigured: boolean; ipv4: boolean; port: number | null; context: boolean; bgp: boolean; vsis: number; sysDescr: string | null; sshState: string | null; sshLastSuccess: string | null; auto: number }
const snap = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as { denied: string[]; hosts: Row[] };
const raw = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : null;
// Sem politica: "agora" = momento da coleta do inventario (a prova de SSH vale 7 dias a partir dele).
const NOW = process.env.COVERAGE_NOW ? Date.parse(process.env.COVERAGE_NOW) : raw ? Date.parse(raw.validFrom) + 3_600_000 : Date.parse('2026-11-24T00:00:00.000Z');
const policy = raw ? coveragePolicySchema.parse(raw) : null;

const hosts = snap.hosts.map((h) => ({
  sourceHealth: { SSH: { state: h.sshState ?? 'DISABLED', lastSuccess: h.sshLastSuccess, lastFailure: null, lastErrorSafe: null } },
  id: h.id, name: h.name, vendor: h.vendor, model: h.model, deviceType: h.deviceType, sshEnabled: h.sshEnabled, bgpMonitoringEnabled: h.bgp, detectedHostname: null,
  ssh: h.sshEnabled ? { host: h.ipv4 ? '10.0.0.1' : 'invalido', port: h.port ?? 22, username: 'u', contextCommand: h.context ? 'switch virtual-system X' : null, credentialConfigured: h.credentialConfigured } : null,
}) as unknown as HostRecord);
const rowOf = new Map(snap.hosts.map((h) => [h.id, h]));
const out: CoverageAssessment[] = assessAll(hosts, (id) => ({ platform: rowOf.get(id)!.sysDescr ? { sysName: null, sysDescr: rowOf.get(id)!.sysDescr } : null, vsiSupported: rowOf.get(id)!.sshEnabled ? rowOf.get(id)!.vsis > 0 : null, autoMitigation: rowOf.get(id)!.auto > 0 }), { policy, denied: new Set(snap.denied), explicitProfiles: [], now: NOW });

const pad = (s: string, n: number) => (s + ' '.repeat(n)).slice(0, n);
console.log(`${pad('equipamento', 26)} ${pad('plataforma', 34)} ${pad('status', 17)} motivo`);
for (const a of out) {
  const r = rowOf.get(a.hostId)!;
  console.log(`${pad(r.name, 26)} ${pad([a.family ?? r.vendor ?? '-', a.release ?? ''].join(' '), 34)} ${pad(a.status, 17)} ${a.reason}`);
}
const by: Record<string, number> = {};
for (const a of out) by[`${a.status}/${a.reason}`] = (by[`${a.status}/${a.reason}`] ?? 0) + 1;
console.log('\nTOTAIS:', JSON.stringify({ cadastrados: out.length, comSSH: snap.hosts.filter((h) => h.sshEnabled).length, elegiveis: out.filter((a) => a.status === 'ELIGIBLE').length }));
for (const [k, v] of Object.entries(by).sort()) console.log(`  ${pad(k, 44)} ${v}`);
const fam: Record<string, { total: number; eligible: number }> = {};
for (const a of out) if (a.family) { const f = (fam[a.family] ??= { total: 0, eligible: 0 }); f.total += 1; if (a.status === 'ELIGIBLE') f.eligible += 1; }
console.log('\nPOR FAMILIA (identificada): elegiveis/total');
for (const [k, v] of Object.entries(fam).sort()) console.log(`  ${pad(k, 22)} ${v.eligible}/${v.total}`);
console.log('\nMATRIZ (ferramentas da Web ao vivo por familia; operacoes = todas as homologadas):');
for (const f of VSI_MCP_FAMILIES) console.log(`  ${pad(f, 20)} ${toolInfos('AUTHORIZED', [...VSI_MCP_OPERATIONS], f).filter((t) => t.liveAvailable).map((t) => t.name).join(', ') || '(nenhuma)'}`);
console.log(`\nMCP_VSI_ALLOWED_HOST_IDS=${out.filter((a) => a.status === 'ELIGIBLE').map((a) => a.hostId).join(',')}`);

/**
 * Patch cirurgico no build de PRODUCAO do MCP: adiciona `resolve_circuit`
 * (somente leitura; SEM SSH — apenas PostgreSQL + SNMP read-only pela API
 * `POST /api/circuits/resolve`) sem tocar em nenhuma ferramenta existente.
 *
 * Uso (na release nova, fora do diretorio versionado):
 *   node patch-resolve-circuit.cjs /opt/netvision-mcp/releases/<id>/dist/server.js
 *   node --check /opt/netvision-mcp/releases/<id>/dist/server.js
 *
 * Fonte canonica: tools/mcp-netvision/src/server.ts. Idempotente: se a
 * ferramenta ja existir, nao faz nada.
 */
const fs = require('node:fs');
const path = require('node:path');

const input = process.argv[2];
const output = process.argv[3] ?? input;
if (!input) throw new Error('uso: node patch-resolve-circuit.cjs <server.js> [saida]');

let source = fs.readFileSync(input, 'utf8').replace(/\r\n/g, '\n');
if (source.includes('registerTool("resolve_circuit"')) {
  console.log('ja_patchado');
  if (path.resolve(output) !== path.resolve(input)) fs.writeFileSync(output, source, 'utf8');
  process.exit(0);
}

const requiredSymbols = [
  ['export function createNetVisionMcpServer() {', 'createNetVisionMcpServer'],
  ['    return server;', 'return server'],
  ['apiRequest', 'apiRequest'],
  ['textResult', 'textResult'],
];
const missing = requiredSymbols.filter(([needle]) => !source.includes(needle)).map(([, label]) => label);
if (missing.length) throw new Error('bundle incompativel (ausente: ' + missing.join(', ') + ')');
if (!/from "zod"/.test(source)) throw new Error('bundle incompativel (zod nao encontrado)');
if (source.split('    return server;').length !== 2) throw new Error('bundle incompativel (return server ambiguo)');

const registration = `    server.registerTool("resolve_circuit", {
        title: "Resolve Network Circuit (Read-Only)",
        description: "Resolve a circuit request (e.g. 'circuito da ITOP', 'IP de transporte da CIRION', 'circuitos da TUDDO') or a BGP peer IP into structured, evidence-backed circuit data: operator, client, device/model/vendor, physical/logical/parent interface and logical unit, VLAN only when confirmed (logical unit is NEVER treated as VLAN), L2/L3 transport, IPv4/IPv6 local+remote addressing with mask/prefix, routing-instance/VRF, ASNs, BGP state, RX/TX and capacity breakdown (physical/LAG/logical; contracted bandwidth is UNKNOWN and never inferred), history, alarms, freshness, and source+timestamp for every field. " +
            "Strictly read-only: never opens SSH, never runs a device command, never exposes credentials. Uses persisted inventory first, then cached/on-demand SNMP read-only (IP-MIB/IPV6-MIB and Juniper BGP4-V2-MIB when available). " +
            "Status explains the outcome: RESOLVED, MULTIPLE_CIRCUITS (legitimate redundancy), AMBIGUOUS (do not pick), INCOMPLETE, NOT_FOUND, STALE. Never presents stale data as current; BGP/SNMP/traffic health does NOT prove absence of loss/latency end-to-end. " +
            "For a live test (PING/TRACEROUTE), call ssh_read_host explicitly using answer.recommendedTest.",
        inputSchema: z.object({
            query: z.string().trim().min(1).max(160).optional(),
            peerAddress: z.string().trim().min(2).max(45).optional(),
            deviceId: z.string().trim().min(1).max(80).optional(),
            family: z.enum(["IPV4", "IPV6"]).optional(),
            cacheSeconds: z.number().int().min(0).max(3600).optional(),
        }).strict().refine((value) => Boolean(value.query || value.peerAddress), {
            message: "Informe query ou peerAddress",
        }),
    }, async ({ query, peerAddress, deviceId, family, cacheSeconds }) => {
        const payload = {
            ...(query ? { query } : {}),
            ...(peerAddress ? { peerAddress } : {}),
            ...(deviceId ? { deviceId } : {}),
            ...(family ? { family } : {}),
            ...(cacheSeconds !== undefined ? { cacheSeconds } : {}),
        };
        return textResult(await apiRequest("POST", "/api/circuits/resolve", payload, 35_000));
    });
`;

source = source.replace('    return server;', registration + '    return server;');
if (!source.includes('registerTool("resolve_circuit"')) throw new Error('patch nao aplicado');
fs.writeFileSync(output, source, 'utf8');
console.log('patched ' + output);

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
        description: "Resolve a circuit request (e.g. 'circuito da ITOP') or a BGP peer IP into persisted evidence: device, interface, VLAN when derivable, local/remote addressing (local address via BGP4-V2-MIB SNMP read-only when available), routing-instance, ASNs and BGP state with source and timestamp. " +
            "Strictly read-only: never opens SSH, never runs a device command, never exposes credentials. If more than one circuit matches, returns AMBIGUOUS with the candidates instead of choosing. " +
            "Use the returned peerAddress/deviceId with ssh_read_host only when the operator asks for a live test.",
        inputSchema: z.object({
            query: z.string().trim().min(1).max(120).optional(),
            peerAddress: z.string().trim().min(2).max(45).optional(),
            deviceId: z.string().trim().min(1).max(80).optional(),
        }).strict().refine((value) => Boolean(value.query || value.peerAddress), {
            message: "Informe query ou peerAddress",
        }),
    }, async ({ query, peerAddress, deviceId }) => {
        const payload = {
            ...(query ? { query } : {}),
            ...(peerAddress ? { peerAddress } : {}),
            ...(deviceId ? { deviceId } : {}),
        };
        return textResult(await apiRequest("POST", "/api/circuits/resolve", payload, 35_000));
    });
`;

source = source.replace('    return server;', registration + '    return server;');
if (!source.includes('registerTool("resolve_circuit"')) throw new Error('patch nao aplicado');
fs.writeFileSync(output, source, 'utf8');
console.log('patched ' + output);

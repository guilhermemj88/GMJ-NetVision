/**
 * Patch cirurgico no build de PRODUCAO do MCP: adiciona a ferramenta
 * `ssh_read_host` (somente leitura via API `POST /api/hosts/:hostId/ssh/read`)
 * sem tocar em nenhuma ferramenta existente.
 *
 * Uso (na release nova, fora do diretorio versionado):
 *   node patch-ssh-readonly.cjs /opt/netvision-mcp/releases/<id>/dist/server.js
 *   node --check /opt/netvision-mcp/releases/<id>/dist/server.js
 *
 * Por que existe: o MCP de producao da IMPLANTAR e um bundle acumulado por
 * patches (engenharia, VSI, alarmes, interface brief SSH, PPPoE online) que
 * nao esta todo na branch de consolidacao. Substituir o `dist/` por um build da
 * consolidacao REMOVERIA ferramentas. Este script injeta apenas a ferramenta
 * nova no artefato que ja esta em producao (mesmo padrao de
 * `patch-pppoe-online.cjs`):
 *
 * - injeta os helpers puros antes de `createNetVisionMcpServer`;
 * - injeta o `server.registerTool("ssh_read_host", ...)` antes do `return server;`.
 *
 * A fonte TypeScript canonica continua em `tools/mcp-netvision/src/server.ts`.
 * Idempotente: se a ferramenta ja existir, nao faz nada.
 */
const fs = require('node:fs');
const path = require('node:path');

const input = process.argv[2];
const output = process.argv[3] ?? input;
if (!input) throw new Error('uso: node patch-ssh-readonly.cjs <server.js> [saida]');

let source = fs.readFileSync(input, 'utf8').replace(/\r\n/g, '\n');
if (source.includes('registerTool("ssh_read_host"')) {
  console.log('ja_patchado');
  if (path.resolve(output) !== path.resolve(input)) fs.writeFileSync(output, source, 'utf8');
  process.exit(0);
}

// Preflight: o patch so entra em bundle que exponha os simbolos que ele usa.
const requiredSymbols = [
  ['export function createNetVisionMcpServer() {', 'createNetVisionMcpServer'],
  ['    return server;', 'return server'],
  ['.registerTool(', 'server.registerTool'],
  ['apiRequest', 'apiRequest'],
  ['textResult', 'textResult'],
];
const missing = requiredSymbols.filter(([needle]) => !source.includes(needle)).map(([, label]) => label);
if (missing.length) throw new Error('bundle incompativel (ausente: ' + missing.join(', ') + ')');
if (!/from "zod"/.test(source)) throw new Error('bundle incompativel (zod nao encontrado)');
if (source.split('    return server;').length !== 2) throw new Error('bundle incompativel (return server ambiguo)');

const helpers = `
/* --- ssh_read_host (patch somente leitura; fonte canonica: src/server.ts) --- */
const SSH_READ_HOST_TIMEOUT_MS = 90_000;
const SSH_READ_HOST_OPERATIONS = [
    "VERSION",
    "SYSTEM_RESOURCES",
    "INTERFACES_STATUS",
    "INTERFACE_DETAIL",
    "OPTICAL_TRANSCEIVERS",
    "BGP_PEERS",
    "MPLS_LDP",
    "MPLS_LSP",
    "ROUTING_TABLE",
    "ARP_TABLE",
    "MAC_TABLE",
    "LLDP_NEIGHBORS",
    "LOGS",
    "ALARMS",
    "VLAN",
    "PING",
    "TRACEROUTE",
];
const SSH_READ_HOST_PARAM_KEYS = ["interfaceName", "target", "prefix", "count", "maxHops", "lines", "source", "routingInstance"];
function buildSshReadHostPayload(operation, params = {}) {
    const out = {};
    for (const key of SSH_READ_HOST_PARAM_KEYS) {
        if (params[key] !== undefined)
            out[key] = params[key];
    }
    return { operation, ...(Object.keys(out).length > 0 ? { params: out } : {}) };
}
`;

const registration = `    server.registerTool("ssh_read_host", {
        title: "SSH Read-Only Host Diagnostics",
        description: "Run ONE predefined READ-ONLY CLI operation on a persisted host over SSH (Huawei VRP, Juniper Junos, MikroTik RouterOS). " +
            "The API holds the SSH credential and enforces a per-vendor command allowlist; there is no free-text command, no configuration mode and no administrative/disconnect action. " +
            "Operations: VERSION; SYSTEM_RESOURCES; INTERFACES_STATUS; INTERFACE_DETAIL (requires interfaceName); OPTICAL_TRANSCEIVERS (optional interfaceName); BGP_PEERS; " +
            "MPLS_LDP (LDP peers/sessions); MPLS_LSP (LSPs; Junos also returns route table inet.3); " +
            "ROUTING_TABLE (optional prefix, IP or CIDR); ARP_TABLE; MAC_TABLE; LLDP_NEIGHBORS; LOGS (optional lines 1-200); ALARMS; VLAN; " +
            "PING (requires target, optional count 1-5, optional source IP literal and routingInstance on Juniper); " +
            "TRACEROUTE (requires target, optional maxHops 1-30 on Huawei/MikroTik, optional source and routingInstance on Juniper). " +
            "Some operations are not available on every vendor/platform (e.g. ALARMS/OPTICAL_TRANSCEIVERS/MPLS_LSP on RouterOS; MAC_TABLE/VLAN on Juniper MX; ARP/OPTICAL V600; OPTICAL V800) and are refused by the API.",
        inputSchema: z.object({
            hostId: z.string().min(1),
            operation: z.enum(SSH_READ_HOST_OPERATIONS),
            interfaceName: z.string().min(1).max(64).optional(),
            target: z.string().min(1).max(253).optional(),
            prefix: z.string().min(1).max(49).optional(),
            count: z.number().int().min(1).max(5).optional(),
            maxHops: z.number().int().min(1).max(30).optional(),
            lines: z.number().int().min(1).max(200).optional(),
            source: z.string().min(1).max(45).optional(),
            routingInstance: z.string().min(1).max(64).optional(),
        }).strict(),
    }, async ({ hostId, operation, ...params }) => {
        const payload = buildSshReadHostPayload(operation, params);
        return textResult(await apiRequest("POST", \`/api/hosts/\${encodeURIComponent(hostId)}/ssh/read\`, payload, SSH_READ_HOST_TIMEOUT_MS));
    });
`;

const marker = 'export function createNetVisionMcpServer() {';
source = source.replace(marker, helpers + '\n' + marker);
source = source.replace('    return server;', registration + '    return server;');

if (!source.includes('registerTool("ssh_read_host"') || !source.includes('buildSshReadHostPayload')) {
  throw new Error('patch nao aplicado');
}
fs.writeFileSync(output, source, 'utf8');
console.log('patched ' + output);

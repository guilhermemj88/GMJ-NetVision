/**
 * Ferramentas de engenharia de redes do MCP: SOMENTE CONSULTA de dados ja gravados pelo NetVision.
 *
 * Regras deste modulo:
 * - Recebe apenas uma funcao de GET (`ApiGet`). Por construcao, nao consegue fazer POST/PATCH, abrir SSH
 *   nem disparar SNMP: so le o que os coletores existentes ja gravaram.
 * - Nenhum coletor novo, nenhuma mudanca no polling. Rotas caras (mapa completo) passam por cache curto.
 * - Toda resposta diz de quando e o dado (timestamp da coleta) e o que significa cada contador.
 *
 * O que NAO existe nos dados do NetVision (nao inventar): filas/QoS, PPS, membros de LAG/Eth-Trunk,
 * prefixos anunciados/aceitos, motivo de queda do BGP, VRF, serie de FCS por interface.
 */
import { z } from "zod";
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const OPERATOR = process.env.NETVISION_OPERATOR?.trim() || null;
/** Mesma tolerancia da API (vsi-mcp/redundancy.ts): PW lido 15 min antes da VSI e registro obsoleto. */
export const PW_STALE_MS = 15 * 60_000;
/** O mapa completo carrega todos os equipamentos com todas as interfaces: cache curto para nao repetir. */
export const MAP_CACHE_MS = 60_000;
export const UNITS = {
    bps: "bits por segundo (media do intervalo de coleta)",
    utilization: "percentual da capacidade (0-100)",
    errorsDelta: "contagem no ultimo intervalo de coleta (delta), nao taxa; origem IF-MIB ifInErrors/ifOutErrors",
    discardsDelta: "contagem no ultimo intervalo de coleta (delta); origem IF-MIB ifInDiscards/ifOutDiscards",
    totals: "contador absoluto do equipamento (zera em reinicio do equipamento ou da interface)",
    dbm: "dBm",
    biasCurrent: "mA",
};
/** Tetos espelhados da API (`apps/api/src/pppoe-routes.ts`): o MCP nao pode pedir mais do que ela aceita. */
export const PPPOE_SUMMARY_MAX_LIMIT = 200;
export const PPPOE_SESSIONS_MAX_LIMIT = 100;
/**
 * Monta a query de `GET /api/pppoe/summary`. Separada do handler para que o
 * mapeamento de parametros seja testavel sem servidor HTTP.
 */
export function pppoeSummaryQuery(args = {}) {
    const params = new URLSearchParams();
    if (args.q?.trim())
        params.set("q", args.q.trim());
    if (args.vendor?.trim())
        params.set("vendor", args.vendor.trim());
    if (args.site?.trim())
        params.set("site", args.site.trim());
    if (args.source)
        params.set("source", args.source);
    if (args.onlySupported === false)
        params.set("onlySupported", "false");
    if (args.role)
        params.set("role", args.role);
    if (args.limit !== undefined)
        params.set("limit", String(args.limit));
    if (args.offset !== undefined)
        params.set("offset", String(args.offset));
    if (args.operator?.trim())
        params.set("operator", args.operator.trim());
    return params.toString();
}
/**
 * Monta a query de `GET /api/pppoe/history`. `deviceId` ausente devolve a série
 * de frota (soma de todos os BNGs do escopo) mais as séries por device.
 */
export function pppoeHistoryQuery(args = {}) {
    const params = new URLSearchParams();
    if (args.deviceId?.trim())
        params.set("deviceId", args.deviceId.trim());
    if (args.period)
        params.set("period", args.period);
    if (args.role)
        params.set("role", args.role);
    if (args.limit !== undefined)
        params.set("limit", String(args.limit));
    if (args.offset !== undefined)
        params.set("offset", String(args.offset));
    if (args.operator?.trim())
        params.set("operator", args.operator.trim());
    return params.toString();
}
/**
 * Monta a query de `GET /api/pppoe/sessions`. O login/IP/MAC vao em claro na
 * consulta (a busca e exata); a resposta volta sempre mascarada pela API.
 */
export function pppoeSessionsQuery(args = {}) {
    const params = new URLSearchParams();
    if (args.q?.trim())
        params.set("q", args.q.trim());
    if (args.hostId?.trim())
        params.set("hostId", args.hostId.trim());
    if (args.state?.trim())
        params.set("state", args.state.trim());
    if (args.limit !== undefined)
        params.set("limit", String(args.limit));
    if (args.offset !== undefined)
        params.set("offset", String(args.offset));
    if (args.operator?.trim())
        params.set("operator", args.operator.trim());
    return params.toString();
}
function asArray(value) {
    return Array.isArray(value) ? value : [];
}
function pick(source, fields) {
    const out = {};
    if (!source)
        return out;
    for (const field of fields)
        if (field in source)
            out[field] = source[field];
    return out;
}
function json(value) {
    return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}
function apiError(route, result) {
    const body = result.body && typeof result.body === "object" ? result.body : { message: String(result.body ?? "") };
    return json({ ok: false, status: result.status, route, message: body.message ?? body.error ?? null });
}
function enc(value) {
    return encodeURIComponent(value);
}
/* ------------------------------------------------------------------ */
/* Topologia                                                           */
/* ------------------------------------------------------------------ */
export function compactMapNode(node, devicesById) {
    const device = typeof node.deviceId === "string" ? devicesById.get(node.deviceId) : undefined;
    return {
        nodeId: node.id,
        nodeKind: node.nodeKind,
        deviceId: node.deviceId ?? null,
        hostname: device?.hostname ?? null,
        deviceName: device?.displayName ?? null,
        managementIp: device?.managementIp ?? null,
        vendor: device?.vendor ?? null,
        model: device?.model ?? null,
        deviceStatus: device?.status ?? null,
        label: node.label ?? null,
        genericType: node.genericType ?? null,
    };
}
export function compactMapLink(link, devicesById, interfacesById) {
    const side = (deviceId, interfaceId) => {
        const device = typeof deviceId === "string" ? devicesById.get(deviceId) : undefined;
        const iface = typeof interfaceId === "string" ? interfacesById.get(interfaceId) : undefined;
        return {
            deviceId: deviceId ?? null,
            hostname: device?.hostname ?? null,
            interfaceId: interfaceId ?? null,
            interfaceName: iface?.name ?? null,
            interfaceAlias: iface?.alias ?? null,
        };
    };
    const sources = asArray(link.metricSources).map((s) => ({
        interfaceId: s.interfaceId,
        side: s.side,
        interfaceName: interfacesById.get(String(s.interfaceId))?.name ?? null,
    }));
    const telemetryTimes = [link.sourceInterfaceId, link.targetInterfaceId, ...sources.map((s) => s.interfaceId)]
        .map((id) => interfacesById.get(String(id))?.telemetryUpdatedAt)
        .filter((t) => typeof t === "string")
        .sort();
    return {
        linkId: link.id,
        label: link.label ?? null,
        status: link.status,
        discoverySource: link.discoverySource,
        a: side(link.sourceDeviceId, link.sourceInterfaceId),
        b: side(link.targetDeviceId, link.targetInterfaceId),
        capacityBps: link.capacityBps,
        capacitySource: link.capacitySource,
        aggregationMode: link.aggregationMode,
        /** Agrupamento definido pelo operador no mapa (SUM). NAO e o LAG do equipamento. */
        aggregatedInterfaces: sources,
        rxBps: link.rxBps,
        txBps: link.txBps,
        rxUtilization: link.rxUtilization,
        txUtilization: link.txUtilization,
        rxErrors: link.rxErrors,
        txErrors: link.txErrors,
        rxDiscards: link.rxDiscards,
        txDiscards: link.txDiscards,
        /** Amostra mais antiga entre as interfaces do enlace (o enlace nao tem timestamp proprio). */
        telemetryOldestAt: telemetryTimes[0] ?? null,
    };
}
export function indexMap(map) {
    const devicesById = new Map();
    const interfacesById = new Map();
    for (const device of asArray(map.devices)) {
        if (typeof device.id === "string")
            devicesById.set(device.id, device);
        for (const iface of asArray(device.interfaces))
            if (typeof iface.id === "string")
                interfacesById.set(iface.id, iface);
    }
    return { devicesById, interfacesById };
}
/* ------------------------------------------------------------------ */
/* BGP                                                                 */
/* ------------------------------------------------------------------ */
export function bgpSummary(body) {
    const record = (body && typeof body === "object" ? body : {});
    const devices = asArray(record.devices).map((device) => ({
        deviceId: device.deviceId ?? device.id ?? null,
        hostname: device.hostname ?? device.deviceHostname ?? null,
        deviceName: device.displayName ?? device.deviceDisplayName ?? null,
        bgpMonitoringEnabled: device.bgpMonitoringEnabled ?? null,
        peers: asArray(device.peers).length,
        established: asArray(device.peers).filter((p) => p.established === true).length,
        lastPollingAt: asArray(device.peers).map((p) => p.lastPollingAt).filter((t) => typeof t === "string").sort().at(-1) ?? null,
        capabilities: device.capabilities ?? null,
    }));
    return { summary: record.summary ?? null, devices };
}
/* ------------------------------------------------------------------ */
/* MPLS                                                                */
/* ------------------------------------------------------------------ */
export function isPwStale(pwLastSeenAt, vsiLastSeenAt) {
    const pw = Date.parse(String(pwLastSeenAt));
    const vsi = Date.parse(String(vsiLastSeenAt));
    if (!Number.isFinite(pw) || !Number.isFinite(vsi))
        return false;
    return vsi - pw > PW_STALE_MS;
}
export function compactPw(pw, vsi) {
    const stale = isPwStale(pw.lastSeenAt, vsi.lastSeenAt);
    const remote = (pw.remoteHost ?? null);
    return {
        id: pw.id,
        vsiName: pw.vsiName ?? vsi.name,
        mplsVsiId: pw.mplsVsiId ?? vsi.id,
        pwId: pw.pwId,
        remoteIp: pw.remoteIp,
        remoteHostId: pw.remoteHostId ?? null,
        remoteHostname: remote?.hostname ?? null,
        pwType: pw.pwType,
        status: pw.status,
        state: pw.state,
        workingState: pw.workingState,
        inboundLabel: pw.inboundLabel,
        outboundLabel: pw.outboundLabel,
        tunnelPolicy: pw.tunnelPolicy ?? null,
        upStartTime: pw.upStartTime ?? null,
        /** Valor bruto da tabela SNMP Huawei; a unidade nao e convertida pelo NetVision. */
        upSumTimeRaw: pw.upSumTime ?? null,
        source: pw.source,
        lastSeenAt: pw.lastSeenAt,
        stale,
        /** Registro obsoleto (a coleta nao apaga PW que sumiu) nunca e apresentado como UP. */
        effectiveState: stale ? "STALE" : pw.state,
    };
}
export function compactVsi(vsi, detail = false) {
    const pws = asArray(vsi.pws).map((pw) => compactPw(pw, vsi));
    const acs = asArray(vsi.acs);
    const base = {
        id: vsi.id,
        name: vsi.name,
        vsiId: vsi.vsiId ?? null,
        status: vsi.status,
        operationalStatus: vsi.operationalStatus,
        adminStatus: vsi.adminStatus,
        signalingType: vsi.signalingType,
        vlanId: vsi.vlanId ?? null,
        mtu: vsi.mtu ?? null,
        description: vsi.description ?? null,
        source: vsi.source,
        lastSeenAt: vsi.lastSeenAt,
        acCount: acs.length,
        pwCount: pws.length,
        pwUp: pws.filter((p) => p.effectiveState === "UP").length,
        pwStale: pws.filter((p) => p.stale).length,
    };
    if (!detail)
        return base;
    return {
        ...base,
        rd: vsi.rd ?? null,
        vcType: vsi.vcType,
        tunnelPolicy: vsi.tunnelPolicy ?? null,
        memberDiscovery: vsi.memberDiscovery ?? null,
        acs: acs.map((ac) => ({
            ifIndex: ac.ifIndex,
            interfaceId: ac.interfaceId ?? null,
            interfaceName: (ac.interface ?? null)?.name ?? null,
            interfaceAlias: (ac.interface ?? null)?.alias ?? null,
            status: ac.status,
            lastSeenAt: ac.lastSeenAt,
        })),
        pws,
    };
}
export function findVsi(vsis, vsi) {
    return vsis.find((v) => v.id === vsi) ?? vsis.find((v) => v.name === vsi) ?? vsis.find((v) => String(v.vsiId ?? "") === vsi);
}
/* ------------------------------------------------------------------ */
/* Alarmes                                                             */
/* ------------------------------------------------------------------ */
const ALARM_FIELDS = [
    "id", "type", "severity", "deviceId", "deviceName", "interfaceId", "interfaceName", "interfaceLabel", "ifIndex",
    "linkId", "linkLabel", "startedAt", "endedAt", "acknowledgedAt", "acknowledgedBy", "message",
    "metricKey", "currentValue", "thresholdValue", "unit", "ruleId", "metadata",
];
export function compactAlarm(alarm) {
    return pick(alarm, ALARM_FIELDS);
}
export function filterAlarms(alarms, f) {
    return alarms.filter((a) => (!f.deviceId || a.deviceId === f.deviceId) &&
        (!f.interfaceId || a.interfaceId === f.interfaceId) &&
        (!f.severity || a.severity === f.severity) &&
        (!f.type || a.type === f.type));
}
/**
 * Idade do evento mais recente do conjunto. Nao afirma que a coleta esta boa:
 * apenas diz de quando e o dado devolvido, para o agente nao tratar silencio
 * como "rede saudavel".
 */
export const FRESHNESS_RECENT_MS = 60 * 60_000;
export function freshnessOf(items, fields, nowMs = Date.now) {
    let newest = null;
    for (const item of items) {
        for (const field of fields) {
            const raw = item?.[field];
            if (typeof raw !== "string")
                continue;
            const ms = Date.parse(raw);
            if (!Number.isFinite(ms))
                continue;
            if (newest === null || ms > newest)
                newest = ms;
        }
    }
    if (newest === null)
        return { newestEventAt: null, ageMinutes: null, verdict: "UNKNOWN" };
    const ageMinutes = Math.max(0, Math.round((nowMs() - newest) / 60_000));
    return { newestEventAt: new Date(newest).toISOString(), ageMinutes, verdict: ageMinutes <= FRESHNESS_RECENT_MS / 60_000 ? "RECENT" : "STALE" };
}
/**
 * Por que a lista veio vazia — sem inventar: no alarms, coletor parado ou
 * filtro que nao casou sao situacoes diferentes para quem diagnostica.
 */
export function emptyReasonFor({ returned, filtered, collection }) {
    if (collection && collection.snmpPolling === false)
        return "COLLECTION_UNAVAILABLE";
    if (returned === 0)
        return filtered ? "FILTERED_OUT" : "NO_EVENTS";
    return null;
}
/** Lê /health uma vez por minuto: e o unico sinal de coleta que a API expoe. */
export const COLLECTION_CACHE_MS = 60_000;
export function collectionProbe(get, now = Date.now, cache = { at: 0, value: null }) {
    return async () => {
        const at = now();
        if (cache.at && at - cache.at < COLLECTION_CACHE_MS)
            return cache.value;
        let value = null;
        try {
            const result = await get("/health", 10_000);
            if (result.ok && result.body && typeof result.body === "object") {
                value = { demoMode: result.body.demoMode === true, snmpPolling: result.body.snmpPolling !== false };
            }
        }
        catch {
            value = null;
        }
        cache.at = at;
        cache.value = value;
        return value;
    };
}
/* ------------------------------------------------------------------ */
/* Interfaces                                                          */
/* ------------------------------------------------------------------ */
export function interfaceCounters(iface, metrics) {
    const lanes = asArray(iface?.opticalLanes).map((lane) => pick(lane, ["lane", "rxPowerDbm", "txPowerDbm", "biasCurrentMa"]));
    const hasOptical = iface && (iface.rxPowerDbm !== undefined || iface.txPowerDbm !== undefined || lanes.length > 0);
    return {
        interface: iface ? pick(iface, ["id", "deviceId", "name", "alias", "description", "ifIndex", "speedBps", "mtu", "adminStatus", "operStatus"]) : null,
        traffic: metrics
            ? {
                sampledAt: metrics.timestamp ?? null,
                rxBps: metrics.rxBps, txBps: metrics.txBps,
                rxUtilization: metrics.rxUtilization, txUtilization: metrics.txUtilization,
            }
            : iface ? { sampledAt: iface.telemetryUpdatedAt ?? null, rxBps: iface.rxBps, txBps: iface.txBps, rxUtilization: iface.rxUtilization, txUtilization: iface.txUtilization } : null,
        errorsAndDiscards: metrics
            ? {
                sampledAt: metrics.timestamp ?? null,
                rxErrorsDelta: metrics.rxErrors, txErrorsDelta: metrics.txErrors,
                rxDiscardsDelta: metrics.rxDiscards, txDiscardsDelta: metrics.txDiscards,
                rxErrorsTotal: metrics.rxErrorsTotal ?? null, txErrorsTotal: metrics.txErrorsTotal ?? null,
                rxDiscardsTotal: metrics.rxDiscardsTotal ?? null, txDiscardsTotal: metrics.txDiscardsTotal ?? null,
            }
            : iface ? {
                sampledAt: iface.telemetryUpdatedAt ?? null,
                rxErrorsDelta: iface.rxErrors, txErrorsDelta: iface.txErrors, rxDiscardsDelta: iface.rxDiscards, txDiscardsDelta: iface.txDiscards,
                rxErrorsTotal: iface.rxErrorsTotal ?? null, txErrorsTotal: iface.txErrorsTotal ?? null,
                rxDiscardsTotal: iface.rxDiscardsTotal ?? null, txDiscardsTotal: iface.txDiscardsTotal ?? null,
            } : null,
        telemetryAvailable: iface?.telemetryAvailable ?? (metrics ? true : null),
        optical: hasOptical
            ? {
                rxPowerDbm: iface?.rxPowerDbm ?? null,
                txPowerDbm: iface?.txPowerDbm ?? null,
                source: iface?.opticalSource ?? null,
                updatedAt: iface?.opticalUpdatedAt ?? null,
                lanes,
                lanesSource: iface?.opticalLaneSource ?? null,
                lanesUpdatedAt: iface?.opticalLanesUpdatedAt ?? null,
                thresholds: iface?.opticalThresholds ?? null,
                thresholdSource: iface?.opticalThresholdSource ?? null,
            }
            : null,
        units: UNITS,
        notCollected: ["filas/QoS", "PPS", "CRC/FCS por amostra (use list_interface_error_events)", "membros de LAG"],
    };
}
/* ------------------------------------------------------------------ */
/* Registro                                                            */
/* ------------------------------------------------------------------ */
export const ENGINEERING_TOOL_NAMES = [
    "list_maps", "get_map", "list_map_nodes", "list_map_links", "list_lldp_neighbors", "search_interfaces",
    "get_bgp_summary",
    "get_host_mpls", "list_host_vsis", "get_host_vsi", "list_host_pseudowires", "get_host_pseudowire", "list_host_mpls_events",
    "list_active_alarms", "get_alarm", "list_alarm_history", "list_alert_events", "get_alert_summary",
    "list_alarm_rules", "list_interface_error_events",
    "get_interface_counters", "get_interface_optical_history", "get_interface_metrics_range",
];
/**
 * O servidor HTTP cria um McpServer por requisicao (sem estado): o cache precisa viver no modulo para valer entre
 * chamadas. Guarda no maximo MAP_CACHE_MAX mapas, cada um por MAP_CACHE_MS.
 */
const SHARED_MAP_CACHE = new Map();
const MAP_CACHE_MAX = 20;
/** Cache de /health compartilhado: mesmo motivo do cache de mapas (servidor sem estado por requisicao). */
const SHARED_COLLECTION_CACHE = { at: 0, value: null };
export function registerEngineeringTools(server, get, now = Date.now, mapCache = SHARED_MAP_CACHE, collectionCache = SHARED_COLLECTION_CACHE) {
    async function loadMap(mapId) {
        const hit = mapCache.get(mapId);
        if (hit && now() - hit.at < MAP_CACHE_MS)
            return { map: hit.map };
        const route = `/api/maps/${enc(mapId)}`;
        const result = await get(route, 60_000);
        if (!result.ok)
            return { error: apiError(route, result) };
        const map = (result.body ?? {});
        for (const [key, entry] of mapCache)
            if (now() - entry.at >= MAP_CACHE_MS)
                mapCache.delete(key);
        if (mapCache.size >= MAP_CACHE_MAX)
            mapCache.delete(mapCache.keys().next().value);
        mapCache.set(mapId, { at: now(), map });
        return { map };
    }
    const reg = (name, title, description, inputSchema, handler) => server.registerTool(name, { title, description, inputSchema, annotations: READ_ONLY }, handler);
    /* Topologia */
    reg("list_maps", "List Network Maps", "List the network maps stored in NetVision (id, name, mode, node and link counts). Read-only, cheap. Use get_map, list_map_nodes or list_map_links with a mapId.", z.object({}), async () => {
        const result = await get("/api/maps");
        if (!result.ok)
            return apiError("/api/maps", result);
        return json(asArray(result.body).map((m) => pick(m, ["id", "name", "description", "mode", "isDefault", "nodeCount", "linkCount", "updatedAt"])));
    });
    reg("get_map", "Get Network Map", "Return one stored map: nodes (devices on the map) and links (enlaces) with both endpoints (device and interface), capacity, status, discovery source (MANUAL, LLDP_SNMP, LLDP_SSH) and current link traffic computed from the latest stored interface samples. Heavy on the API (loads every host); cached for 60 s. Read-only.", z.object({ mapId: z.string().min(1) }), async ({ mapId }) => {
        const loaded = await loadMap(mapId);
        if ("error" in loaded)
            return loaded.error;
        const { devicesById, interfacesById } = indexMap(loaded.map);
        const nodes = asArray(loaded.map.nodes).map((n) => compactMapNode(n, devicesById));
        const links = asArray(loaded.map.links).map((l) => compactMapLink(l, devicesById, interfacesById));
        return json({ map: pick(loaded.map, ["id", "name", "description", "mode", "isDefault", "updatedAt"]), nodeCount: nodes.length, linkCount: links.length, nodes, links, units: { rxBps: UNITS.bps, utilization: UNITS.utilization, errors: UNITS.errorsDelta } });
    });
    reg("list_map_nodes", "List Map Nodes", "List the nodes (devices and generic elements) of one stored map, with hostname, management IP, vendor/model and status. Optional q filters by hostname, name or label. Read-only; shares the 60 s map cache.", z.object({ mapId: z.string().min(1), q: z.string().optional() }), async ({ mapId, q }) => {
        const loaded = await loadMap(mapId);
        if ("error" in loaded)
            return loaded.error;
        const { devicesById } = indexMap(loaded.map);
        const needle = q?.trim().toLowerCase();
        const nodes = asArray(loaded.map.nodes).map((n) => compactMapNode(n, devicesById))
            .filter((n) => !needle || [n.hostname, n.deviceName, n.label].some((v) => typeof v === "string" && v.toLowerCase().includes(needle)));
        return json(nodes);
    });
    reg("list_map_links", "List Map Links", "List the links (enlaces) of one stored map with endpoints A/B (device and interface), capacity, status, discovery source and current traffic/errors. Filters: deviceId (either endpoint), discoverySource, status. aggregationMode=SUM lists the interfaces the operator grouped on the map (not the device LAG). Read-only; shares the 60 s map cache.", z.object({ mapId: z.string().min(1), deviceId: z.string().optional(), discoverySource: z.enum(["MANUAL", "LLDP_SNMP", "LLDP_SSH"]).optional(), status: z.string().optional() }), async ({ mapId, deviceId, discoverySource, status }) => {
        const loaded = await loadMap(mapId);
        if ("error" in loaded)
            return loaded.error;
        const { devicesById, interfacesById } = indexMap(loaded.map);
        const links = asArray(loaded.map.links)
            .filter((l) => (!deviceId || l.sourceDeviceId === deviceId || l.targetDeviceId === deviceId) && (!discoverySource || l.discoverySource === discoverySource) && (!status || l.status === status))
            .map((l) => compactMapLink(l, devicesById, interfacesById));
        return json(links);
    });
    reg("list_lldp_neighbors", "List Stored LLDP Neighbors", "List the LLDP adjacencies already stored by previous discoveries (local port, remote hostname and port, confidence, observedAt), with the physical-inventory ports when mapped. Does NOT run a discovery (no SNMP/SSH). Rows are snapshots and can be old: check observedAt. For device/interface ids of adjacencies, prefer list_map_links (discoverySource LLDP_*). Optional q filters by hostname or port.", z.object({ q: z.string().optional() }), async ({ q }) => {
        const result = await get("/api/physical/lldp", 60_000);
        if (!result.ok)
            return apiError("/api/physical/lldp", result);
        const needle = q?.trim().toLowerCase();
        const rows = asArray(result.body?.suggestions).map((s) => ({
            adjacencyId: s.adjacencyId,
            localDevice: (s.local ?? null)?.assetName ?? null,
            localPort: s.localPortName,
            remoteHostname: s.remoteHostname,
            remotePort: s.remotePortName,
            remoteDevice: (s.remote ?? null)?.assetName ?? null,
            confidence: s.confidence,
            mappingState: s.state,
            observedAt: s.observedAt,
            reason: s.reason ?? null,
        })).filter((r) => !needle || [r.localDevice, r.localPort, r.remoteHostname, r.remotePort].some((v) => typeof v === "string" && v.toLowerCase().includes(needle)));
        return json(rows);
    });
    reg("search_interfaces", "Search Interfaces", "Global, read-only search for interfaces in EVERY device of this operator; it does not depend on maps or topology. q matches any substring (case-insensitive) of the interface name, ifAlias, ifDescr, hostname, display name or management IP; a numeric q also matches ifIndex. Results include UP, DOWN and administratively disabled interfaces, each returned exactly once. The response is ONE page plus totalMatches/limit/offset/hasMore/nextOffset, so the caller must walk nextOffset until hasMore is false to see everything. A textual match in the description is NOT proof that the interface belongs to the client named there.", z.object({
        q: z.string().min(2).max(160),
        limit: z.number().int().min(1).max(50).default(20),
        offset: z.number().int().min(0).max(100000).default(0),
    }), async ({ q, limit, offset }) => {
        const route = `/api/interfaces/search?q=${enc(q)}&limit=${limit}&offset=${offset}&withTotal=1`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        const page = (result.body ?? {});
        // A API e o MCP sao publicados de forma independente: se a API ainda for a
        // antiga ela devolve um array puro. Nesse caso nao inventamos total nem
        // hasMore — so dizemos que a paginacao nao esta disponivel.
        const legacyArray = Array.isArray(result.body);
        const rows = legacyArray ? result.body : asArray(page.items);
        const items = rows.map((row) => (OPERATOR ? { operator: OPERATOR, ...row } : row));
        const resolvedOffset = legacyArray ? offset : (typeof page.offset === "number" ? page.offset : offset);
        const hasMore = legacyArray ? null : page.hasMore === true;
        return json({
            ok: true,
            operator: OPERATOR,
            query: q,
            paginationSupported: !legacyArray,
            totalMatches: legacyArray ? null : (typeof page.total === "number" ? page.total : items.length),
            returned: items.length,
            limit: legacyArray ? limit : (typeof page.limit === "number" ? page.limit : limit),
            offset: resolvedOffset,
            hasMore,
            nextOffset: hasMore === true ? resolvedOffset + items.length : null,
            interfaces: items,
        });
    });
    /* BGP */
    reg("get_bgp_summary", "BGP Summary", "Return the stored BGP summary (peers, established, down, received prefixes, per family) and one line per device (peers, established, latest collection time, capabilities). Read-only. Uptime is establishedSince on each peer (approximate when the device does not report session uptime). Advertised/accepted prefixes, down reason and VRF are not stored.", z.object({ scope: z.enum(["MONITORED", "ALL"]).default("MONITORED"), family: z.enum(["ALL", "IPV4", "IPV6"]).default("ALL") }), async ({ scope, family }) => {
        const params = new URLSearchParams({ scope: scope === "ALL" ? "all" : "monitored" });
        if (family !== "ALL")
            params.set("family", family);
        const route = `/api/bgp?${params.toString()}`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        return json(bgpSummary(result.body));
    });
    /* MPLS */
    reg("get_host_mpls", "Host MPLS Overview", "Return the stored MPLS state of one host: discovery state and sources, LDP peers (snapshot), L2VC circuits, conflicts, summary of VSIs/PWs, compact VSI list, and collection times (lastPollingAt, lastSuccessAt, lastErrorSafe). Read-only; no SSH.", z.object({ hostId: z.string().min(1) }), async ({ hostId }) => {
        const route = `/api/hosts/${enc(hostId)}/mpls`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        const o = (result.body ?? {});
        return json({
            ...pick(o, ["supported", "discoveryState", "source", "sources", "lastPollingAt", "lastSuccessAt", "lastErrorSafe", "summary"]),
            ldpPeers: asArray(o.ldpPeers),
            l2vcCircuits: asArray(o.l2vcCircuits),
            conflictCount: asArray(o.conflicts).length,
            vsis: asArray(o.vsis).map((v) => compactVsi(v)),
        });
    });
    const loadVsis = async (hostId) => {
        const route = `/api/hosts/${enc(hostId)}/mpls/vsis`;
        const result = await get(route);
        return result.ok ? { vsis: asArray(result.body) } : { error: apiError(route, result) };
    };
    reg("list_host_vsis", "List Host VSIs", "List the VSIs stored for one host (name, status, VLAN, AC and PW counts, stale PW count, lastSeenAt). Optional status filter. Read-only; no SSH.", z.object({ hostId: z.string().min(1), status: z.string().optional() }), async ({ hostId, status }) => {
        const loaded = await loadVsis(hostId);
        if ("error" in loaded)
            return loaded.error;
        return json(loaded.vsis.filter((v) => !status || v.status === status).map((v) => compactVsi(v)));
    });
    reg("get_host_vsi", "Get Host VSI", "Return one stored VSI of a host with its ACs (interfaces) and PWs. vsi accepts the VSI name, its database id or its numeric vsiId. PWs older than the VSI by more than 15 min are marked stale (effectiveState=STALE). Read-only; no SSH.", z.object({ hostId: z.string().min(1), vsi: z.string().min(1) }), async ({ hostId, vsi }) => {
        const loaded = await loadVsis(hostId);
        if ("error" in loaded)
            return loaded.error;
        const found = findVsi(loaded.vsis, vsi);
        return found ? json(compactVsi(found, true)) : json({ ok: false, error: `VSI ${vsi} not found on host ${hostId}` });
    });
    reg("list_host_pseudowires", "List Host Pseudowires", "List the stored pseudowires of one host (all VSIs, or one VSI by name/id), with remote IP and host, labels, state, workingState and stale flag. Read-only; no SSH.", z.object({ hostId: z.string().min(1), vsi: z.string().optional(), onlyDown: z.boolean().default(false) }), async ({ hostId, vsi, onlyDown }) => {
        const loaded = await loadVsis(hostId);
        if ("error" in loaded)
            return loaded.error;
        const scope = vsi ? [findVsi(loaded.vsis, vsi)].filter((v) => Boolean(v)) : loaded.vsis;
        const pws = scope.flatMap((v) => asArray(v.pws).map((pw) => compactPw(pw, v)))
            .filter((pw) => !onlyDown || pw.effectiveState !== "UP");
        return json(pws);
    });
    reg("get_host_pseudowire", "Get Host Pseudowire", "Return one stored pseudowire of a host by pwId (numeric) or database id; optional vsi narrows the search. Includes the stale flag. Read-only; no SSH.", z.object({ hostId: z.string().min(1), pw: z.string().min(1), vsi: z.string().optional() }), async ({ hostId, pw, vsi }) => {
        const loaded = await loadVsis(hostId);
        if ("error" in loaded)
            return loaded.error;
        const scope = vsi ? [findVsi(loaded.vsis, vsi)].filter((v) => Boolean(v)) : loaded.vsis;
        const matches = scope.flatMap((v) => asArray(v.pws).filter((p) => p.id === pw || String(p.pwId) === pw).map((p) => compactPw(p, v)));
        return json(matches.length === 1 ? matches[0] : matches.length ? { ambiguous: true, matches } : { ok: false, error: `Pseudowire ${pw} not found on host ${hostId}` });
    });
    reg("list_host_mpls_events", "Host MPLS Events", "List stored VSI/PW status transitions of one host (previousStatus, currentStatus, occurredAt), newest first. Read-only.", z.object({ hostId: z.string().min(1), limit: z.number().int().min(1).max(200).default(50) }), async ({ hostId, limit }) => {
        const route = `/api/hosts/${enc(hostId)}/mpls/events?limit=${limit}`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        return json(result.body);
    });
    /* Alarmes */
    /**
     * Tipos de alarme do contrato de producao. `JUNIPER_DDOS_MITIGATION` existe
     * desde o release e0f19d19 (cliente em desvio no MX204) e NAO e metrico:
     * nao depende de AlarmRule e nao entra em metricCoverage.
     */
    const ALARM_TYPE_VALUES = ["INTERFACE_DOWN", "INTERFACE_ERRORS", "INTERFACE_CRC", "INTERFACE_DISCARDS", "OPTICAL_RX_DEGRADATION", "JUNIPER_DDOS_MITIGATION"];
    const ALARM_TYPE_ENUM = z.enum(ALARM_TYPE_VALUES);
    const alarmFilterShape = {
        deviceId: z.string().optional(),
        interfaceId: z.string().optional(),
        severity: z.union([z.enum(["CRITICAL", "MAJOR", "WARNING", "INFO"]), z.array(z.enum(["CRITICAL", "MAJOR", "WARNING", "INFO"]))]).optional(),
        type: z.union([ALARM_TYPE_ENUM, z.array(ALARM_TYPE_ENUM)]).optional(),
        from: z.string().optional(),
        to: z.string().optional(),
    };
    /** Query string so com o que foi pedido: filtro ausente nao vira parametro. */
    function alarmQuery(filter, extra) {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(filter)) {
            if (value === undefined || value === null)
                continue;
            for (const item of Array.isArray(value) ? value : [value])
                params.append(key, String(item));
        }
        for (const [key, value] of Object.entries(extra ?? {}))
            params.set(key, String(value));
        return params.toString();
    }
    const readCollection = collectionProbe(get, now, collectionCache);
    reg("list_active_alarms", "List Active Alarms", "List the currently open NetVision alarms (interface down, errors, CRC, discards, optical degradation), newest first. Server-side filters: deviceId, interfaceId, severity (single or list), type (single or list), from/to (ISO 8601, on startedAt). Each alarm carries ruleId and metadata (direction, optical detail, resolutionReason) so the detection source is explicit. The response also reports collection health and how old the newest event is: absence of alarms is NOT the same as a stopped collector. Read-only.", z.object({ ...alarmFilterShape, limit: z.number().int().min(1).max(500).default(100), offset: z.number().int().min(0).default(0) }), async ({ limit, offset, ...filter }) => {
        const query = alarmQuery(filter);
        const route = `/api/alarms${query ? `?${query}` : ""}`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        const all = asArray(result.body).map(compactAlarm);
        const page = all.slice(offset, offset + limit);
        const collection = await readCollection();
        const filtered = Object.keys(filter).length > 0;
        return json({
            ok: true,
            queriedAt: new Date().toISOString(),
            filters: filter,
            total: all.length,
            returned: page.length,
            hasMore: offset + page.length < all.length,
            offset,
            alarms: page,
            collection,
            freshness: freshnessOf(page, ["startedAt"], now),
            emptyReason: emptyReasonFor({ returned: all.length, filtered, collection }),
        });
    });
    reg("get_alarm", "Get Alarm", "Return one alarm by exact id, open or already resolved (GET /api/alarms/:id). Distinguishes a missing alarm (ALARM_NOT_FOUND) from an API that does not expose the by-id route, in which case it falls back to scanning open alarms and then the most recent 500 of the history and says which window it examined. Includes ruleId and metadata. Read-only.", z.object({ alarmId: z.string().min(1) }), async ({ alarmId }) => {
        const route = `/api/alarms/${enc(alarmId)}`;
        const direct = await get(route);
        if (direct.ok) {
            const alarm = (direct.body ?? {});
            return json({ ok: true, source: "by-id", alarm: compactAlarm(alarm) });
        }
        const body = direct.body && typeof direct.body === "object" ? direct.body : {};
        if (body.code === "ALARM_NOT_FOUND")
            return json({ ok: false, source: "by-id", code: "ALARM_NOT_FOUND", message: `Alarm ${alarmId} does not exist in this installation` });
        // API sem a rota de detalhe: varre a janela que ela oferece e declara o limite.
        for (const scan of ["/api/alarms", "/api/alarms/history?limit=500"]) {
            const result = await get(scan);
            if (!result.ok)
                return apiError(scan, result);
            const found = asArray(result.body).find((a) => a.id === alarmId);
            if (found)
                return json({ ok: true, source: scan === "/api/alarms" ? "open-list" : "history-window", windowExamined: asArray(result.body).length, alarm: compactAlarm(found) });
        }
        return json({ ok: false, source: "scan", code: "ALARM_NOT_FOUND", message: `Alarm ${alarmId} was not found among open alarms nor in the most recent 500 history entries; it may exist further back` });
    });
    reg("list_alarm_history", "Alarm History", "List alarms newest first with server-side filters: resolvedOnly (closed only), deviceId, interfaceId, severity (single or list), type (single or list), from/to (ISO 8601, applied on startedAt = first occurrence; an alarm that started before the window and is still open does not match) and offset for paging. Filters run in the API, so nothing is silently lost outside a local window. Read-only.", z.object({ ...alarmFilterShape, resolvedOnly: z.boolean().default(false), limit: z.number().int().min(1).max(500).default(100), offset: z.number().int().min(0).default(0) }), async ({ resolvedOnly, limit, offset, ...filter }) => {
        const query = alarmQuery(filter, { limit, resolved: resolvedOnly ? "true" : "false", offset });
        const route = `/api/alarms/history?${query}`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        const rows = asArray(result.body).map(compactAlarm);
        const collection = await readCollection();
        return json({
            ok: true,
            queriedAt: new Date().toISOString(),
            resolvedOnly,
            filters: filter,
            window: { from: filter.from ?? null, to: filter.to ?? null, appliedOn: "startedAt" },
            returned: rows.length,
            // A API nao devolve contador total no historico: hasMore e "veio a pagina inteira".
            hasMore: rows.length === limit,
            offset,
            alarms: rows,
            collection,
            freshness: freshnessOf(rows, ["startedAt", "endedAt"], now),
        });
    });
    /**
     * Central de Alertas (F9.3): UMA consulta que funde alarmes e ocorrencias
     * (episodios de CRC/dispcard derivados das amostras) com filtro de estado,
     * categoria, tipo, severidade, periodo e busca por equipamento/interface.
     * E a ferramenta para "o que aconteceu neste equipamento/interface".
     */
    reg("list_alert_events", "List Alert Center Events", "Unified operator view of ALARMS and OCCURRENCES (CRC/DISCARDS episodes derived from counter samples) in one page. Filters: state (ACTIVE|UNACKNOWLEDGED|ACKNOWLEDGED|RESOLVED|SUPPRESSED|ALL, default ACTIVE), category (ALARM|OCCURRENCE), type (list), severity (list, alarms only), period (1h|24h|7d|30d over the history), search (device/interface text, accent-insensitive), deviceId, interfaceId, limit (max 100) and offset. Resolved items are the only ones a period can hide: an active alarm never disappears because of the window. Use it to correlate an alarm with other events on the same device or interface. Read-only.", z.object({
        state: z.enum(["ACTIVE", "UNACKNOWLEDGED", "ACKNOWLEDGED", "RESOLVED", "SUPPRESSED", "ALL"]).optional(),
        category: z.enum(["ALARM", "OCCURRENCE"]).optional(),
        // A Central aceita tipos de ALARME e de OCORRENCIA (entidades distintas).
        types: z.array(z.enum([...ALARM_TYPE_VALUES, "CRC_FCS", "DISCARDS"])).optional(),
        severities: z.array(z.enum(["CRITICAL", "MAJOR", "WARNING", "INFO"])).optional(),
        period: z.enum(["1h", "24h", "7d", "30d"]).optional(),
        search: z.string().optional(),
        deviceId: z.string().optional(),
        interfaceId: z.string().optional(),
        limit: z.number().int().min(1).max(100).default(50),
        offset: z.number().int().min(0).default(0),
    }), async ({ types, severities, ...rest }) => {
        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(rest)) {
            if (value !== undefined && value !== null && value !== "")
                params.set(key, String(value));
        }
        for (const value of types ?? [])
            params.append("type", value);
        for (const value of severities ?? [])
            params.append("severity", value);
        const route = `/api/alert-center?${params.toString()}`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        const body = (result.body ?? {});
        const items = asArray(body.items);
        const collection = await readCollection();
        return json({
            ok: true,
            queriedAt: new Date().toISOString(),
            state: body.state ?? "ACTIVE",
            filters: { ...rest, types: types ?? [], severities: severities ?? [] },
            total: body.total ?? items.length,
            returned: items.length,
            hasMore: body.hasMore === true,
            offset: body.offset ?? 0,
            limit: body.limit ?? items.length,
            summary: body.summary ?? null,
            generatedAt: body.generatedAt ?? null,
            items,
            collection,
            freshness: freshnessOf(items, ["lastSeenAt", "startedAt"], now),
            emptyReason: emptyReasonFor({ returned: body.total ?? items.length, filtered: params.toString().length > 0, collection }),
        });
    });
    /** Contadores operacionais sem carregar itens (badge/cards). */
    reg("get_alert_summary", "Get Alert Summary", "Operational counters of the alert center without loading items: active alarms by severity (CRITICAL/MAJOR/WARNING/INFO), active acknowledged vs unacknowledged, and occurrence counters (UNACKNOWLEDGED vigente, ACKNOWLEDGED, QUIET_24H). Severity counts only exist for alarms; occurrences never get an invented severity. Read-only.", z.object({}), async () => {
        const route = "/api/alert-center/summary";
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        const collection = await readCollection();
        return json({ ok: true, queriedAt: new Date().toISOString(), summary: result.body?.summary ?? null, collection });
    });
    /**
     * Regras de alarme: explica por que um alarme metrico NAO existe. Sem regra
     * habilitada o motor nao gera CRC/errors/discards/optica, e isso nao e rede
     * saudavel. INTERFACE_DOWN nao depende de regra.
     */
    reg("list_alarm_rules", "List Alarm Rules", "List the configured alarm rules (type, severity, enabled, scope, thresholds, managedKey). Use it to tell 'no metric alarm because no rule is enabled' from 'no problem detected': only INTERFACE_DOWN is generated without a rule, every other type (INTERFACE_ERRORS, INTERFACE_CRC, INTERFACE_DISCARDS, OPTICAL_RX_DEGRADATION) requires an enabled rule. Read-only.", z.object({ type: z.enum(["INTERFACE_ERRORS", "INTERFACE_CRC", "INTERFACE_DISCARDS", "OPTICAL_RX_DEGRADATION"]).optional(), enabledOnly: z.boolean().default(false) }), async ({ type, enabledOnly }) => {
        const route = "/api/alarm-rules";
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        let rules = asArray(result.body).map((rule) => pick(rule, ["id", "name", "type", "severity", "enabled", "mapLinkedOnly", "mediaEnabled", "scope", "config", "managedKey", "updatedAt"]));
        if (type)
            rules = rules.filter((rule) => rule.type === type);
        if (enabledOnly)
            rules = rules.filter((rule) => rule.enabled === true);
        const byType = {};
        for (const rule of asArray(result.body)) {
            const entry = byType[rule.type] ?? { total: 0, enabled: 0 };
            entry.total += 1;
            if (rule.enabled === true)
                entry.enabled += 1;
            byType[rule.type] = entry;
        }
        return json({
            ok: true,
            queriedAt: new Date().toISOString(),
            returned: rules.length,
            rules,
            byType,
            // Sem regra habilitada nao existe alarme metrico — nunca confundir com "sem problema".
            metricCoverage: ["INTERFACE_ERRORS", "INTERFACE_CRC", "INTERFACE_DISCARDS", "OPTICAL_RX_DEGRADATION"].map((metricType) => ({ type: metricType, enabledRules: byType[metricType]?.enabled ?? 0 })),
        });
    });
    reg("list_interface_error_events", "Interface CRC/FCS and Discard Events", "List stored CRC/FCS and discard occurrences (episodes) per interface: first/last seen, occurrence count, CRC delta total (EtherLike-MIB dot3StatsFCSErrors), RX/TX discard delta totals, current and peak rate per minute. This is the only stored CRC/FCS view. Read-only.", z.object({ type: z.enum(["CRC_FCS", "DISCARDS"]).optional(), deviceId: z.string().optional(), interfaceId: z.string().optional(), active: z.boolean().optional(), limit: z.number().int().min(1).max(200).default(50) }), async ({ type, deviceId, interfaceId, active, limit }) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (type)
            params.set("type", type);
        if (deviceId)
            params.set("deviceId", deviceId);
        if (interfaceId)
            params.set("interfaceId", interfaceId);
        if (active !== undefined)
            params.set("active", String(active));
        const route = `/api/operational-occurrences?${params.toString()}`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        const body = (result.body ?? {});
        return json({
            total: body.total ?? null,
            hasMore: body.hasMore ?? null,
            items: asArray(body.items).map((o) => pick(o, ["id", "type", "severity", "deviceId", "deviceName", "interfaceId", "interfaceName", "interfaceLabel", "firstSeenAt", "lastSeenAt", "occurrenceCount", "crcDeltaTotal", "rxDiscardDeltaTotal", "txDiscardDeltaTotal", "currentRatePerMin", "peakRatePerMin", "acknowledgedAt", "closedAt", "closeReason"])),
            units: { crcDeltaTotal: "soma dos deltas de FCS no episodio", discardDeltaTotal: "soma dos deltas de descartes no episodio", ratePerMin: "eventos por minuto" },
        });
    });
    /* Interfaces */
    reg("get_interface_counters", "Interface Counters", "Return the current stored counters of one interface: traffic (bps, utilization), RX/TX errors and discards as per-interval deltas AND absolute totals, telemetry timestamp, and optics (RX/TX dBm, per-lane RX/TX/bias, thresholds). hostId is required to read the interface record (one host, not all). Units and what is NOT collected are listed in the answer. Read-only.", z.object({ hostId: z.string().min(1), interfaceId: z.string().min(1) }), async ({ hostId, interfaceId }) => {
        const ifRoute = `/api/hosts/${enc(hostId)}/interfaces`;
        const ifResult = await get(ifRoute);
        if (!ifResult.ok)
            return apiError(ifRoute, ifResult);
        const iface = asArray(ifResult.body).find((i) => i.id === interfaceId) ?? null;
        if (!iface)
            return json({ ok: false, error: `Interface ${interfaceId} not found on host ${hostId}` });
        const mRoute = `/api/interfaces/${enc(interfaceId)}/metrics`;
        const metrics = await get(mRoute);
        return json(interfaceCounters(iface, metrics.ok ? metrics.body : null));
    });
    reg("get_interface_optical_history", "Interface Optical History", "Return stored optical samples of one interface over a period: RX/TX average/min/max in dBm and per-lane statistics. Read-only.", z.object({ interfaceId: z.string().min(1), period: z.enum(["15m", "1h", "6h", "24h", "7d"]).default("24h") }), async ({ interfaceId, period }) => {
        const route = `/api/interfaces/${enc(interfaceId)}/optical-history?period=${period}`;
        const result = await get(route);
        if (!result.ok)
            return apiError(route, result);
        return json({ unit: UNITS.dbm, points: result.body });
    });
    reg("get_interface_metrics_range", "Interface Long History", "Return long-range interface history (30d, 90d, 180d, 365d): bps average/max/min and summed error/discard deltas per bucket, from raw samples (last 7 days) or hourly aggregates. May be disabled on the server (SNMP_LONG_HISTORY_ENABLED) or busy (503). Read-only.", z.object({ interfaceId: z.string().min(1), period: z.enum(["30d", "90d", "180d", "365d"]).default("30d") }), async ({ interfaceId, period }) => {
        const route = `/api/interfaces/${enc(interfaceId)}/history-range?period=${period}`;
        const result = await get(route, 60_000);
        if (!result.ok)
            return apiError(route, result);
        return json(result.body);
    });
    /* PPPoE
     * Publicacao ETAPA 1: somente get_pppoe_summary e registrado por padrao.
     * get_pppoe_history e search_pppoe_sessions existem no codigo, mas ficam
     * atras de flag explicita (NETVISION_MCP_PPPOE_HISTORY /
     * NETVISION_MCP_PPPOE_SESSIONS) para que a release publicada nao os exponha.
     */
    const pppoeHistoryEnabled = process.env.NETVISION_MCP_PPPOE_HISTORY === "1";
    const pppoeSessionsEnabled = process.env.NETVISION_MCP_PPPOE_SESSIONS === "1";
    reg("get_pppoe_summary", "PPPoE Online Summary", "Return the PPPoE/PPP online counter already collected by SNMP for the BNG/BRAS of THIS installation: online total, per-device pppOnline, vendor/model/site, pppSource, pppUpdatedAt, ageSeconds and freshnessWindowSeconds. THE ROLE IS NEVER INFERRED: it comes only from an operator confirmation stored per device; a router/edge/core is NOT automatically a BNG. role=UNKNOWN means not confirmed yet and is listed in classification.pending with a reason (NOT_CONFIRMED / ROLE_SCHEMA_PENDING) and auxiliary evidence (name, model, deviceType, pppSupported) — evidence never confirms anything. totals.onlineTotal sums ONLY confirmed CONCENTRATOR with a valid reading inside the freshness window (180 s Huawei/MikroTik, 660 s Juniper); onlineTotalIncludingStale, onlineUnknown and onlineOther are labelled and never merged into it. available=false with reason (NO_PPP_CAPABLE_DEVICE, ROLE_SCHEMA_PENDING, NO_CONFIRMED_CONCENTRATOR, NO_MATCH, NO_READING); current=false when no CONCENTRATOR reading is inside the window. Filters: q, vendor, site, source, onlySupported, role. limit<=200, offset capped by the API. Loads the host inventory (heavier than a single-host call). Read-only; never triggers SNMP or SSH.", z.object({
        q: z.string().min(1).max(120).optional(),
        vendor: z.string().min(1).max(80).optional(),
        site: z.string().min(1).max(120).optional(),
        source: z.enum(["SNMP_HUAWEI", "SNMP_MIKROTIK", "SNMP_JUNIPER"]).optional(),
        onlySupported: z.boolean().default(true),
        role: z.enum(["CONCENTRATOR", "UNKNOWN", "OTHER", "ALL"]).default("CONCENTRATOR"),
        limit: z.number().int().min(1).max(PPPOE_SUMMARY_MAX_LIMIT).default(50),
        offset: z.number().int().min(0).default(0),
        operator: z.string().min(1).max(40).optional(),
    }), async (args) => {
        const query = pppoeSummaryQuery(args);
        const route = `/api/pppoe/summary${query ? `?${query}` : ""}`;
        const result = await get(route, 60_000);
        if (!result.ok)
            return apiError(route, result);
        return json(result.body);
    });
    if (pppoeHistoryEnabled) {
        reg("get_pppoe_history", "PPPoE Online History", "Return the stored time series of PPPoE online counts per BNG (5-minute buckets aggregated to the period: 6h/24h -> 5 min, 7d -> 15 min, 30d -> 1 h). Each point carries onlineLast, onlineMin, onlineMax, validSamples, failedSamples, quality (OK, DEGRADED, NO_DATA) and devicesReporting, so a collective drop is distinguishable from a collection outage. Without deviceId the first series is the FLEET sum (hostId=null) followed by one series per BNG (identity, vendor, model, site, pppSource); with deviceId only that BNG is returned. available=false with reason HISTORY_DISABLED / HISTORY_MIGRATION_PENDING / NO_DATA / NO_MATCH; truncated=true means the row ceiling was reached and the series is incomplete — no point is invented or interpolated. role=CONCENTRATOR by default (only operator-confirmed BNG/BRAS; UNKNOWN is never summed). Read-only.", z.object({
            deviceId: z.string().min(1).max(64).optional(),
            period: z.enum(["6h", "24h", "7d", "30d"]).default("24h"),
            role: z.enum(["CONCENTRATOR", "UNKNOWN", "OTHER", "ALL"]).default("CONCENTRATOR"),
            limit: z.number().int().min(1).max(50).default(20),
            offset: z.number().int().min(0).default(0),
            operator: z.string().min(1).max(40).optional(),
        }), async (args) => {
            const query = pppoeHistoryQuery(args);
            const route = `/api/pppoe/history${query ? `?${query}` : ""}`;
            const result = await get(route, 60_000);
            if (!result.ok)
                return apiError(route, result);
            return json(result.body);
        });
    }
    if (pppoeSessionsEnabled) {
        reg("search_pppoe_sessions", "Search PPPoE Sessions", "Search the stored PPPoE session inventory (one row per session: sessionId, hostname, state, clientType, upSince, lastSeenAt, collection time and freshness). q matches EXACTLY subscriber login, IP or MAC (or prefixes sessionId); inputs are accepted in clear but subscriber/IP/MAC are ALWAYS returned masked (subscriberIdMasked, ipAddressMasked, macAddressMasked). When this installation has no session collector enabled the answer is available=false with a reason (SESSION_INVENTORY_DISABLED / SESSION_INVENTORY_MIGRATION_PENDING) and an empty list — it never means 'no sessions online'. Filters: q, hostId, state. limit<=100 and the offset is capped by the API. Read-only; no disconnect and no equipment change.", z.object({
            q: z.string().min(2).max(120).optional(),
            hostId: z.string().min(1).max(64).optional(),
            state: z.string().min(1).max(40).optional(),
            limit: z.number().int().min(1).max(PPPOE_SESSIONS_MAX_LIMIT).default(25),
            offset: z.number().int().min(0).default(0),
            operator: z.string().min(1).max(40).optional(),
        }), async (args) => {
            const query = pppoeSessionsQuery(args);
            const route = `/api/pppoe/sessions${query ? `?${query}` : ""}`;
            const result = await get(route, 60_000);
            if (!result.ok)
                return apiError(route, result);
            return json(result.body);
        });
}

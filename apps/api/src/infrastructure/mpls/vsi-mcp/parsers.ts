/**
 * Parsers puros de saidas VRP para o diagnostico VSI/MPLS.
 *
 * Contrato: nunca lancam. Saida truncada/paginada/inesperada resulta em
 * `complete=false` (e nunca em dados parciais apresentados como completos).
 */

const MORE = /----\s*More\s*----|--More--|\[y\/n\]|\(y\/n\)/i;
const clean = (value: string): string =>
  // eslint-disable-next-line no-control-regex
  value.replace(/\r/g, '').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');

const field = (block: string, key: string): string | null => {
  const m = new RegExp('^[ \\t*]*' + key + '[ \\t]*:[ \\t]*([^\\n]*?)[ \\t]*$', 'im').exec(block);
  const v = m?.[1]?.trim();
  return !v || v === '--' || v === '-' ? null : v;
};

const toInt = (v: string | null): number | null =>
  v !== null && /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : null;

const upDown = (v: string | null): 'UP' | 'DOWN' | null => {
  const t = v?.toLowerCase();
  return t === 'up' ? 'UP' : t === 'down' ? 'DOWN' : null;
};

/* ------------------------------------------------------------------ */
/* display vsi name <v> verbose                                        */
/* ------------------------------------------------------------------ */

export interface ParsedVsiAc {
  interfaceName: string;
  state: 'UP' | 'DOWN' | null;
  acBlockState: string | null;
  accessPort: boolean | null;
}

export interface ParsedVsiPw {
  peerAddress: string;
  vcId: number | null;
  state: 'UP' | 'DOWN' | null;
  localLabel: number | null;
  remoteLabel: number | null;
  pwType: string | null;
  tunnelId: string | null;
  tunnelType: string | null;
  outInterface: string | null;
}

export interface ParsedVsiVerbose {
  complete: boolean;
  name: string | null;
  state: 'UP' | 'DOWN' | null;
  signaling: string | null;
  encapsulationType: string | null;
  mtu: number | null;
  vsiIndex: number | null;
  rd: string | null;
  acs: ParsedVsiAc[];
  pws: ParsedVsiPw[];
}

export function parseVsiVerbose(raw: string, expectedName: string): ParsedVsiVerbose {
  const text = clean(raw);
  const empty: ParsedVsiVerbose = {
    complete: false, name: null, state: null, signaling: null, encapsulationType: null,
    mtu: null, vsiIndex: null, rd: null, acs: [], pws: [],
  };
  if (MORE.test(text)) return empty;
  const names = [...text.matchAll(/^[ \t*]*VSI Name[ \t]*:[ \t]*(\S+)[ \t]*$/gim)].map((m) => m[1]);
  if (names.length !== 1 || names[0] !== expectedName) return empty;

  const pwStart = text.search(/^[ \t]*\*{0,2}PW Information/im);
  const head = pwStart >= 0 ? text.slice(0, pwStart) : text;
  const tail = pwStart >= 0 ? text.slice(pwStart) : '';

  // Blocos de AC: cada `Interface Name :` abre um bloco ate o proximo.
  const acs: ParsedVsiAc[] = [];
  const acRe = /^[ \t]*Interface Name[ \t]*:[ \t]*(\S+)[ \t]*$/gim;
  const acMatches = [...head.matchAll(acRe)];
  acMatches.forEach((m, i) => {
    const end = acMatches[i + 1]?.index ?? head.length;
    const block = head.slice(m.index!, end);
    const access = field(block, 'Access Port')?.toLowerCase();
    acs.push({
      interfaceName: m[1]!,
      state: upDown(field(block, '(?:AC )?State')),
      acBlockState: field(block, 'Ac Block State'),
      accessPort: access === 'true' ? true : access === 'false' ? false : null,
    });
  });
  const globals = acMatches.length ? head.slice(0, acMatches[0]!.index) : head;

  const pws: ParsedVsiPw[] = [];
  const pwRe = /^[ \t]*\*?Peer Ip Address[ \t]*:[ \t]*(\d+\.\d+\.\d+\.\d+)[ \t]*$/gim;
  const pwMatches = [...tail.matchAll(pwRe)];
  pwMatches.forEach((m, i) => {
    const end = pwMatches[i + 1]?.index ?? tail.length;
    const block = tail.slice(m.index!, end);
    const label = (v: string | null): number | null => {
      const n = toInt(v);
      return n !== null && n <= 1048575 ? n : null;
    };
    pws.push({
      peerAddress: m[1]!,
      vcId: toInt(field(block, '(?:Peer Vc Id|VC ID|PW ID)')),
      state: upDown(field(block, 'PW State')),
      localLabel: label(field(block, '(?:Local VC Label|Local Label|In Label)')),
      remoteLabel: label(field(block, '(?:Remote VC Label|Remote Label|Out Label)')),
      pwType: field(block, 'PW Type'),
      tunnelId: field(block, 'Tunnel ID'),
      tunnelType: field(block, 'Tnl Type'),
      outInterface: field(block, 'OutInterface'),
    });
  });

  return {
    complete: true,
    name: names[0]!,
    state: upDown(field(globals, 'VSI State')),
    signaling: field(globals, 'PW Signaling'),
    encapsulationType: field(globals, 'Encapsulation Type')?.toLowerCase() ?? null,
    mtu: toInt(field(globals, 'MTU')),
    vsiIndex: toInt(field(globals, 'VSI Index')),
    rd: field(globals, 'BGP RD'),
    acs,
    pws,
  };
}

/* ------------------------------------------------------------------ */
/* display mac-address vsi <v>                                         */
/* ------------------------------------------------------------------ */

export interface ParsedMacEntry {
  mac: string;
  learnedFrom: string;
  /** AC quando o aprendizado e por interface; PW quando por peer/VC. */
  side: 'AC' | 'PW' | 'UNKNOWN';
  type: string;
}

export interface ParsedMacTable {
  complete: boolean;
  entries: ParsedMacEntry[];
  /** Total declarado pelo equipamento, se houver. */
  declaredTotal: number | null;
}

export function parseMacTable(raw: string): ParsedMacTable {
  const text = clean(raw);
  if (MORE.test(text)) return { complete: false, entries: [], declaredTotal: null };
  const entries: ParsedMacEntry[] = [];
  const row =
    /^[ \t]*([0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4})[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)(?:[ \t]+[^\n]*)?$/gim;
  for (const m of text.matchAll(row)) {
    const learnedFrom = m[3]!;
    entries.push({
      mac: m[1]!.toLowerCase(),
      learnedFrom,
      side: /^\d+\.\d+\.\d+\.\d+/.test(learnedFrom) || /^pw/i.test(learnedFrom)
        ? 'PW'
        : /^[A-Za-z][A-Za-z0-9-]*\d/.test(learnedFrom)
          ? 'AC'
          : 'UNKNOWN',
      type: m[4]!.toLowerCase(),
    });
  }
  // VRP V800: "Total items displayed = N"; YunShan V600: "Total items: N".
  const total = /Total items(?: displayed)?\s*[=:]\s*(\d+)/i.exec(text)?.[1];
  const declaredTotal = total === undefined ? null : Number(total);
  // Se o equipamento declara N e extraimos outro valor, a captura e tratada como incompleta.
  const complete = declaredTotal === null ? entries.length > 0 || /no mac|0 mac|not found/i.test(text) || /Total/i.test(text) : declaredTotal === entries.length;
  return { complete, entries, declaredTotal };
}

/* ------------------------------------------------------------------ */
/* display current-configuration interface <if>                        */
/* ------------------------------------------------------------------ */

export type EncapDirective =
  | { kind: 'DOT1Q_TERMINATION'; vid: string; raw: string }
  | { kind: 'QINQ_TERMINATION'; peVid: string; ceVid: string; raw: string }
  | { kind: 'UNTAG'; raw: string }
  | { kind: 'QINQ_STACKING'; vlan: string; stackVlan: string; raw: string }
  | { kind: 'VLAN_MAPPING'; vlan: string; mapVlan: string; raw: string }
  | { kind: 'REWRITE'; action: string; raw: string }
  | { kind: 'VLAN_TYPE'; vlan: string; raw: string }
  | { kind: 'TRUNK_ALLOW'; vlans: string; raw: string };

export interface ParsedInterfaceConfig {
  complete: boolean;
  interfaceName: string | null;
  /** Nome da VSI se houver `l2 binding vsi <nome>` NESTA interface. */
  l2BindingVsi: string | null;
  mode: 'L2_PORT' | 'L3' | 'UNKNOWN';
  shutdown: boolean;
  mtu: number | null;
  directives: EncapDirective[];
  parentInterface: string | null;
}

export function parseInterfaceConfig(raw: string, expectedInterface: string): ParsedInterfaceConfig {
  const text = clean(raw);
  const empty: ParsedInterfaceConfig = {
    complete: false, interfaceName: null, l2BindingVsi: null, mode: 'UNKNOWN',
    shutdown: false, mtu: null, directives: [], parentInterface: null,
  };
  if (MORE.test(text)) return empty;
  const header = new RegExp(
    '^interface\\s+(' + escapeRegExp(expectedInterface) + ')(?:[ \\t]+([^\\n]*?))?[ \\t]*$',
    'im',
  ).exec(text);
  if (!header) return empty;
  const headerTail = header[2] ?? '';
  const start = header.index + header[0].length;
  const rest = text.slice(start);
  const endMatch = /^#\s*$/m.exec(rest);
  const body = endMatch ? rest.slice(0, endMatch.index) : rest;
  // Bloco sem o `#` final e sem `return`/prompt nao e considerado completo.
  const complete = endMatch !== null;

  const directives: EncapDirective[] = [];
  let l2BindingVsi: string | null = null;
  let shutdown = false;
  let mtu: number | null = null;
  let mode: ParsedInterfaceConfig['mode'] = /\bmode l2\b/i.test(headerTail) ? 'L2_PORT' : 'UNKNOWN';

  for (const lineRaw of body.split('\n')) {
    const line = lineRaw.trim().replace(/\s+/g, ' ');
    if (!line) continue;
    let m: RegExpExecArray | null;
    if ((m = /^l2 binding vsi (\S+)/.exec(line))) l2BindingVsi = m[1]!;
    else if (line === 'shutdown') shutdown = true;
    else if ((m = /^mtu (\d+)$/.exec(line))) mtu = Number(m[1]);
    else if (/^portswitch$/.test(line) || /^port link-type /.test(line)) mode = 'L2_PORT';
    else if (/^undo portswitch$/.test(line) || /^ip address /.test(line)) mode = 'L3';
    else if (
      (m = /^(?:dot1q termination vid|encapsulation dot1q-termination vid|encapsulation dot1q vid)\s+(\S+)/.exec(line))
    )
      directives.push({ kind: 'DOT1Q_TERMINATION', vid: m[1]!, raw: line });
    else if (
      (m = /^(?:qinq termination (?:pe-vid|pe) (\S+) (?:ce-vid|ce) (\S+(?: to \S+)?)|encapsulation qinq vid (\S+) ce-vid (\S+(?: to \S+)?))/.exec(line))
    )
      directives.push({ kind: 'QINQ_TERMINATION', peVid: (m[1] ?? m[3])!, ceVid: (m[2] ?? m[4])!, raw: line });
    else if (/^encapsulation untag/.test(line)) directives.push({ kind: 'UNTAG', raw: line });
    else if ((m = /^(?:port )?(?:qinq|vlan)-stacking vlan (\S+) stack-vlan (\S+)/.exec(line)) ||
             (m = /^qinq stacking vlan (\S+) stack-vlan (\S+)/.exec(line)))
      directives.push({ kind: 'QINQ_STACKING', vlan: m[1]!, stackVlan: m[2]!, raw: line });
    else if ((m = /^(?:port )?vlan-mapping vlan (\S+) map-vlan (\S+)/.exec(line)))
      directives.push({ kind: 'VLAN_MAPPING', vlan: m[1]!, mapVlan: m[2]!, raw: line });
    else if ((m = /^rewrite (.+)$/.exec(line))) directives.push({ kind: 'REWRITE', action: m[1]!, raw: line });
    else if ((m = /^vlan-type dot1q (\S+)/.exec(line)))
      directives.push({ kind: 'VLAN_TYPE', vlan: m[1]!, raw: line });
    else if ((m = /^port trunk allow-pass vlan (.+)$/.exec(line)))
      directives.push({ kind: 'TRUNK_ALLOW', vlans: m[1]!, raw: line });
  }

  const dot = expectedInterface.lastIndexOf('.');
  return {
    complete,
    interfaceName: expectedInterface,
    l2BindingVsi,
    mode,
    shutdown,
    mtu,
    directives,
    parentInterface: dot > 0 ? expectedInterface.slice(0, dot) : null,
  };
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/* ------------------------------------------------------------------ */
/* display vsi  (lista)                                                */
/* ------------------------------------------------------------------ */

export interface ParsedVsiListEntry {
  name: string;
  state: 'UP' | 'DOWN' | null;
}

export interface ParsedVsiList {
  complete: boolean;
  vsis: ParsedVsiListEntry[];
}

/**
 * Homologado em NE8000 F1A-8H20Q (VRP 8.220 V800R022C00SPC600) APENAS para o caso vazio:
 * comando aceito, eco + prompt e nenhum outro conteudo => lista completa e vazia.
 * O formato COM VSIs ainda nao foi observado em hardware: qualquer corpo nao vazio
 * devolve `complete=false` (INCONCLUSIVE) em vez de adivinhar colunas.
 */
export function parseVsiList(raw: string): ParsedVsiList {
  const text = clean(raw);
  if (MORE.test(text)) return { complete: false, vsis: [] };
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // Descarta o eco do comando e o prompt final; exige o prompt como ultima linha.
  const prompt = lines.at(-1);
  if (!prompt || !/^<[A-Za-z0-9_.:-]{1,120}>$/.test(prompt)) return { complete: false, vsis: [] };
  const body = lines.slice(0, -1).filter((l) => !/^(?:<[^>]+>)?display vsi$/i.test(l));
  if (body.length === 0) return { complete: true, vsis: [] };
  return { complete: false, vsis: [] };
}

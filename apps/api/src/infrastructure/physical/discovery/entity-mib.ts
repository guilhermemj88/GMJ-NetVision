import type { SnmpVarBind } from '../../../domain/ports';
import { decodeSnmpText } from '../../snmp/snmp-text';

/**
 * ENTITY-MIB (RFC 6933) — tabela `entPhysicalTable`.
 *
 * Os números de coluna foram conferidos em `mibs/ietf/ENTITY-MIB.mib`
 * (versionado no repo): `entPhysicalEntry` 1..16 — index(1), descr(2),
 * vendorType(3), containedIn(4), class(5), parentRelPos(6), name(7),
 * hardwareRev(8), firmwareRev(9), softwareRev(10), serialNum(11),
 * mfgName(12), modelName(13), alias(14), assetId(15), isFru(16).
 * Nada aqui é inventado: os OIDs saem do MIB presente em `mibs/`.
 */
export const ENTITY_MIB_TABLE_OID = '1.3.6.1.2.1.47.1.1.1.1';

export type EntityMibField =
  | 'descr'
  | 'vendorType'
  | 'containedIn'
  | 'physicalClass'
  | 'parentRelPos'
  | 'name'
  | 'hardwareRev'
  | 'firmwareRev'
  | 'softwareRev'
  | 'serialNum'
  | 'mfgName'
  | 'modelName'
  | 'alias'
  | 'assetId'
  | 'isFru';

export interface EntityMibColumn {
  column: number;
  field: EntityMibField;
}

/** colunas capturadas (2..16); `entPhysicalIndex` (1) é a chave da própria linha */
export const ENTITY_MIB_COLUMNS: readonly EntityMibColumn[] = [
  { column: 2, field: 'descr' },
  { column: 3, field: 'vendorType' },
  { column: 4, field: 'containedIn' },
  { column: 5, field: 'physicalClass' },
  { column: 6, field: 'parentRelPos' },
  { column: 7, field: 'name' },
  { column: 8, field: 'hardwareRev' },
  { column: 9, field: 'firmwareRev' },
  { column: 10, field: 'softwareRev' },
  { column: 11, field: 'serialNum' },
  { column: 12, field: 'mfgName' },
  { column: 13, field: 'modelName' },
  { column: 14, field: 'alias' },
  { column: 15, field: 'assetId' },
  { column: 16, field: 'isFru' },
];

/**
 * `PhysicalClass` do MIB: other(1), unknown(2), chassis(3), backplane(4),
 * container(5), powerSupply(6), fan(7), sensor(8), module(9), port(10),
 * stack(11), cpu(12). Conferido em `mibs/ietf/ENTITY-MIB.mib`.
 */
export const ENTITY_PHYSICAL_CLASS_LABELS: Readonly<Record<number, string>> = {
  1: 'other',
  2: 'unknown',
  3: 'chassis',
  4: 'backplane',
  5: 'container',
  6: 'powerSupply',
  7: 'fan',
  8: 'sensor',
  9: 'module',
  10: 'port',
  11: 'stack',
  12: 'cpu',
};

export function entityPhysicalClassLabel(value: number | null): string | null {
  if (value === null) return null;
  return ENTITY_PHYSICAL_CLASS_LABELS[value] ?? `class-${value}`;
}

/**
 * Linha crua da entPhysicalTable. Todos os campos ficam como **string**
 * exatamente como o agente publicou: `entPhysicalIndex`/`containedIn` são
 * identificadores SNMP e podem exceder INT32 — nunca são convertidos para
 * número sem proteção (nem truncados).
 */
export interface EntityMibRow {
  index: string;
  descr: string;
  vendorType: string;
  containedIn: string;
  physicalClass: string;
  parentRelPos: string;
  name: string;
  hardwareRev: string;
  firmwareRev: string;
  softwareRev: string;
  serialNum: string;
  mfgName: string;
  modelName: string;
  alias: string;
  assetId: string;
  isFru: string;
}

export function emptyEntityMibRow(index: string): EntityMibRow {
  return {
    index,
    descr: '',
    vendorType: '',
    containedIn: '',
    physicalClass: '',
    parentRelPos: '',
    name: '',
    hardwareRev: '',
    firmwareRev: '',
    softwareRev: '',
    serialNum: '',
    mfgName: '',
    modelName: '',
    alias: '',
    assetId: '',
    isFru: '',
  };
}

export function entityText(value: SnmpVarBind['value']): string {
  const text =
    typeof value === 'string'
      ? value
      : value instanceof Uint8Array
        ? decodeSnmpText(value)
        : String(value ?? '');
  return text.replace(/\s+/g, ' ').trim();
}

/** Inteiro seguro para class/parentRelPos; `null` quando ausente/inválido. */
export function toEntityInteger(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  if (!trimmed || !/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

/** true quando o índice SNMP excede o alcance de INT32 assinado. */
export function isEntityIndexBeyondInt32(value: string): boolean {
  if (!/^\d+$/.test(value)) return false;
  try {
    return BigInt(value) > 2_147_483_647n;
  } catch {
    return false;
  }
}

/** Ordena índices SNMP numericamente sem depender da ordem do walk. */
export function compareEntityIndex(left: string, right: string): number {
  const a = /^\d+$/.test(left) ? BigInt(left) : null;
  const b = /^\d+$/.test(right) ? BigInt(right) : null;
  if (a !== null && b !== null) return a < b ? -1 : a > b ? 1 : 0;
  return left.localeCompare(right);
}

export interface EntityMibWalkStatus {
  column: number;
  field: EntityMibField;
  ok: boolean;
  count: number;
  error: string | null;
}

export interface EntityMibTableResult {
  rows: EntityMibRow[];
  walkStatus: EntityMibWalkStatus[];
  failedFields: EntityMibField[];
}

export interface EntityMibWalkClient {
  walk(
    host: string,
    oid: string,
    options?: { community?: string; version?: 'v2c' | 'v3'; port?: number },
  ): Promise<SnmpVarBind[]>;
}

/**
 * Lê a entPhysicalTable inteira (colunas 2..16), tolerante a colunas vazias ou
 * não implementadas: cada coluna tem status próprio e a montagem das linhas não
 * depende da ordem dos walk. Somente GET/WALK — nenhum SET é emitido aqui.
 */
export async function readEntityTable(
  client: EntityMibWalkClient,
  host: string,
  options: { community: string; port: number },
): Promise<EntityMibTableResult> {
  const rows = new Map<string, EntityMibRow>();
  const walkStatus: EntityMibWalkStatus[] = [];

  for (const { column, field } of ENTITY_MIB_COLUMNS) {
    try {
      const binds = await client.walk(host, `${ENTITY_MIB_TABLE_OID}.${column}`, {
        community: options.community,
        port: options.port,
        version: 'v2c',
      });
      let count = 0;
      for (const bind of binds) {
        const index = bind.oid.substring(`${ENTITY_MIB_TABLE_OID}.${column}.`.length);
        if (!/^\d+$/.test(index)) continue;
        const row = rows.get(index) ?? emptyEntityMibRow(index);
        row[field] = entityText(bind.value);
        rows.set(index, row);
        count += 1;
      }
      walkStatus.push({ column, field, ok: true, count, error: null });
    } catch (error) {
      walkStatus.push({
        column,
        field,
        ok: false,
        count: 0,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  const sorted = [...rows.values()].sort((a, b) => compareEntityIndex(a.index, b.index));
  return {
    rows: sorted,
    walkStatus,
    failedFields: walkStatus.filter((status) => !status.ok).map((status) => status.field),
  };
}

import { describe, expect, it } from 'vitest';
import {
  ENTITY_MIB_TABLE_OID,
  compareEntityIndex,
  entityPhysicalClassLabel,
  entityText,
  isEntityIndexBeyondInt32,
  readEntityTable,
  toEntityInteger,
} from './entity-mib';

/** Fake determinístico do walk: cada coluna responde com (index, valor). */
function fakeClient(
  source: Partial<Record<number, Array<[string, string | number | Uint8Array]>>>,
  failing: number[] = [],
  onWalk?: (oid: string) => void,
) {
  return {
    async walk(_host: string, oid: string) {
      onWalk?.(oid);
      const column = Number(oid.substring(`${ENTITY_MIB_TABLE_OID}.`.length));
      if (failing.includes(column)) throw new Error(`SNMP timeout na coluna ${column}`);
      return (source[column] ?? []).map(([index, value]) => ({
        oid: `${ENTITY_MIB_TABLE_OID}.${column}.${index}`,
        value,
      }));
    },
  };
}

describe('entPhysicalTable (leitor ENTITY-MIB)', () => {
  it('monta linhas fora de ordem e com colunas parciais, ordenando por índice', async () => {
    const client = fakeClient({
      5: [
        ['100', '9'],
        ['42', '5'],
      ],
      7: [['100', 'H907CGHF']],
      4: [
        ['42', '10'],
        ['100', '10'],
      ],
    });
    const table = await readEntityTable(client, '10.0.0.1', { community: 'fake', port: 161 });

    expect(table.rows.map((row) => row.index)).toEqual(['42', '100']);
    expect(table.rows[1]).toMatchObject({ physicalClass: '9', name: 'H907CGHF', containedIn: '10' });
    expect(table.rows[0]).toMatchObject({ physicalClass: '5', name: '' });
    expect(table.failedFields).toEqual([]);
    expect(table.walkStatus.every((status) => status.ok)).toBe(true);
  });

  it('tolera coluna que falha: status próprio, demais colunas intactas, sem lançar', async () => {
    const client = fakeClient({ 5: [['1', '3']], 7: [['1', 'H901BPIB']] }, [13]);
    const table = await readEntityTable(client, '10.0.0.1', { community: 'fake', port: 161 });

    expect(table.rows[0]).toMatchObject({ index: '1', physicalClass: '3', name: 'H901BPIB' });
    expect(table.failedFields).toEqual(['modelName']);
    const failed = table.walkStatus.find((status) => status.field === 'modelName');
    expect(failed?.ok).toBe(false);
    expect(failed?.error).toContain('coluna 13');
  });

  it('preserva índice acima de INT32 como string, sem truncar', async () => {
    const client = fakeClient({
      5: [
        ['4194312192', '9'],
        ['9', '5'],
      ],
      4: [['4194312192', '26512200']],
    });
    const table = await readEntityTable(client, '10.0.0.1', { community: 'fake', port: 161 });

    const big = table.rows.find((row) => row.index === '4194312192');
    expect(big).toBeDefined();
    expect(typeof big!.index).toBe('string');
    expect(big!.containedIn).toBe('26512200');
    expect(isEntityIndexBeyondInt32('4194312192')).toBe(true);
    expect(isEntityIndexBeyondInt32('2147483647')).toBe(false);
  });

  it('emite apenas walk (leitura) — nada por coluna fora do prefixo da tabela', async () => {
    const accessed: string[] = [];
    const client = fakeClient({}, [], (oid) => accessed.push(oid));
    await readEntityTable(client, '10.0.0.1', { community: 'fake', port: 161 });

    expect(accessed.length).toBe(15);
    expect(accessed.every((oid) => oid.startsWith(ENTITY_MIB_TABLE_OID))).toBe(true);
  });

  it('helpers: texto decodifica Buffer, inteiro seguro e label de classe', () => {
    expect(entityText(new Uint8Array([72, 57, 48, 55]))).toBe('H907');
    expect(entityText(42)).toBe('42');
    expect(toEntityInteger(' 2 ')).toBe(2);
    expect(toEntityInteger('x')).toBeNull();
    expect(toEntityInteger('')).toBeNull();
    expect(entityPhysicalClassLabel(9)).toBe('module');
    expect(entityPhysicalClassLabel(null)).toBeNull();
    expect(compareEntityIndex('9', '10')).toBeLessThan(0);
    expect(compareEntityIndex('26516100', '36')).toBeGreaterThan(0);
  });
});

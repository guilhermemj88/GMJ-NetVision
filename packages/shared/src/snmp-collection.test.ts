import { describe, expect, it } from 'vitest';
import {
  SNMP_COLLECTION_CADENCE_PROFILES,
  SNMP_COLLECTION_LIMITS,
  estimateSnmpSelectiveLoad,
  isSnmpCollectionCadenceAllowed,
  isSnmpCollectionProfileSeconds,
  normalizeSnmpCollectionCadence,
  resolveSnmpCollectionCadence,
  snmpCollectionWithinBudget,
  snmpInterfaceFamily,
} from './snmp-collection';

describe('coleta seletiva SNMP — cadências e perfis', () => {
  it('disponibiliza exatamente os perfis iniciais 60/120/180/300/600', () => {
    expect([...SNMP_COLLECTION_CADENCE_PROFILES]).toEqual([60, 120, 180, 300, 600]);
    for (const profile of SNMP_COLLECTION_CADENCE_PROFILES) expect(isSnmpCollectionProfileSeconds(profile)).toBe(true);
    expect(isSnmpCollectionProfileSeconds(90)).toBe(false);
  });

  it('aceita intervalos personalizados seguros (múltiplos de 60 s dentro dos limites)', () => {
    expect(normalizeSnmpCollectionCadence(60)).toBe(60);
    expect(normalizeSnmpCollectionCadence(240)).toBe(240);
    expect(normalizeSnmpCollectionCadence(3600)).toBe(3600);
    expect(normalizeSnmpCollectionCadence(59)).toBeNull();
    expect(normalizeSnmpCollectionCadence(61)).toBeNull();
    expect(normalizeSnmpCollectionCadence(3660)).toBeNull();
    expect(normalizeSnmpCollectionCadence(90)).toBeNull();
    expect(normalizeSnmpCollectionCadence('60')).toBeNull();
    expect(normalizeSnmpCollectionCadence(null)).toBeNull();
    expect(isSnmpCollectionCadenceAllowed(240)).toBe(true);
    expect(isSnmpCollectionCadenceAllowed(0)).toBe(false);
  });

  it('resolve a herança: interface → equipamento → global → normal do coletor', () => {
    expect(
      resolveSnmpCollectionCadence({ normalCadenceSeconds: 180 }),
    ).toMatchObject({ effectiveCadenceSeconds: 180, source: 'DEFAULT', selective: false });

    expect(
      resolveSnmpCollectionCadence({ normalCadenceSeconds: 180, globalCadenceSeconds: 120 }),
    ).toMatchObject({ effectiveCadenceSeconds: 120, source: 'GLOBAL', selective: true });

    expect(
      resolveSnmpCollectionCadence({
        normalCadenceSeconds: 180,
        globalCadenceSeconds: 120,
        deviceCadenceSeconds: 300,
      }),
    ).toMatchObject({ effectiveCadenceSeconds: 300, source: 'DEVICE', selective: true });

    expect(
      resolveSnmpCollectionCadence({
        normalCadenceSeconds: 180,
        globalCadenceSeconds: 120,
        deviceCadenceSeconds: 300,
        interfaceCadenceSeconds: 60,
      }),
    ).toMatchObject({ effectiveCadenceSeconds: 60, source: 'INTERFACE', selective: true });
  });

  it('override igual à cadência normal não cria faixa seletiva (volta a ser do POLL normal)', () => {
    expect(
      resolveSnmpCollectionCadence({ normalCadenceSeconds: 180, interfaceCadenceSeconds: 180 }),
    ).toMatchObject({ effectiveCadenceSeconds: 180, source: 'INTERFACE', selective: false });
  });

  it('ignora cadência inválida persistida e cai para a próxima camada válida', () => {
    expect(
      resolveSnmpCollectionCadence({ normalCadenceSeconds: 180, interfaceCadenceSeconds: 61, deviceCadenceSeconds: 120 }),
    ).toMatchObject({ effectiveCadenceSeconds: 120, source: 'DEVICE' });
  });
});

describe('coleta seletiva SNMP — famílias e estimativa de carga', () => {
  it('deriva a família/tipo do nome padronizado', () => {
    expect(snmpInterfaceFamily('Eth-Trunk23')).toBe('Eth-Trunk');
    expect(snmpInterfaceFamily('Eth-Trunk1.3023')).toBe('Eth-Trunk');
    expect(snmpInterfaceFamily('100GE1/0/1')).toBe('100GE');
    expect(snmpInterfaceFamily('GigabitEthernet0/3/5.250')).toBe('GigabitEthernet');
    expect(snmpInterfaceFamily('Vlanif3048')).toBe('Vlanif');
    expect(snmpInterfaceFamily('')).toBe('');
  });

  it('estima requisições/min agrupando interfaces por GET (host, cadência)', () => {
    const load = estimateSnmpSelectiveLoad(
      [
        { groups: [{ cadenceSeconds: 60, interfaceIds: ['a', 'b', 'c'] }] },
        { groups: [{ cadenceSeconds: 60, interfaceIds: ['d', 'e', 'f', 'g', 'h'] }, { cadenceSeconds: 120, interfaceIds: ['i'] }] },
      ],
      { interfacesPerRequest: 4 },
    );
    // host1: 3 alvos → 1 GET/60 s; host2: 5 alvos → 2 GET/60 s + 1 alvo → 1 GET/120 s
    expect(load.interfaces).toBe(9);
    expect(load.hosts).toBe(2);
    expect(load.groups).toBe(3);
    expect(load.perCadence['60']).toEqual({ interfaces: 8, requestsPerMinute: 3 });
    expect(load.perCadence['120']).toEqual({ interfaces: 1, requestsPerMinute: 0.5 });
    expect(load.requestsPerMinute).toBe(3.5);
    expect(load.requestsPerSecond).toBe(0.058);
  });

  it('respeita o orçamento de requisições por segundo', () => {
    const load = estimateSnmpSelectiveLoad([{ groups: [{ cadenceSeconds: 60, interfaceIds: Array.from({ length: 16 }, (_, i) => `i${i}`) }] }], {
      interfacesPerRequest: 4,
    });
    expect(load.requestsPerSecond).toBe(0.067);
    expect(snmpCollectionWithinBudget(load, { maxRequestsPerSecond: 2 })).toBe(true);
    expect(snmpCollectionWithinBudget(load, { maxRequestsPerSecond: 0.05 })).toBe(false);
  });

  it('explica os tetos absolutos partilhados', () => {
    expect(SNMP_COLLECTION_LIMITS.minCadenceSeconds).toBe(60);
    expect(SNMP_COLLECTION_LIMITS.maxInterfacesPerRequest).toBe(8);
    expect(SNMP_COLLECTION_LIMITS.maxBatchSize).toBeGreaterThanOrEqual(200);
  });
});

import { describe, expect, it } from 'vitest';
import {
  capacityFromInterfaceName,
  devicePhysicalCapacitySum,
  isVlanLogicalName,
  parentInterfaceName,
  resolveInterfaceCapacityEvidence,
} from './interface-capacity';

describe('evidências de capacidade para interfaces com speedBps=0', () => {
  it('reconhece portas físicas de 10G a 800G sem teto arbitrário', () => {
    expect(capacityFromInterfaceName('10GE1/0/1')?.bps).toBe(10_000_000_000n);
    expect(capacityFromInterfaceName('40GE1/0/1')?.bps).toBe(40_000_000_000n);
    expect(capacityFromInterfaceName('100GE1/0/4')?.bps).toBe(100_000_000_000n);
    expect(capacityFromInterfaceName('200GE1/0/1')?.bps).toBe(200_000_000_000n);
    expect(capacityFromInterfaceName('400GE1/0/1')?.bps).toBe(400_000_000_000n);
    expect(capacityFromInterfaceName('800GE1/0/1')?.bps).toBe(800_000_000_000n);
    expect(capacityFromInterfaceName('GigabitEthernet0/3/5.250')?.bps).toBe(1_000_000_000n);
    expect(capacityFromInterfaceName('HundredGigE0/0/1')?.bps).toBe(100_000_000_000n);
  });

  it('não inventa taxa para nomes lógicos sem evidência', () => {
    expect(capacityFromInterfaceName('Eth-Trunk1')).toBeNull();
    expect(capacityFromInterfaceName('Eth-Trunk3.3935')).toBeNull();
    expect(capacityFromInterfaceName('Vlanif162')).toBeNull();
    expect(capacityFromInterfaceName('LoopBack0')).toBeNull();
  });

  it('usa speedBps explícito, depois pai, depois nome, depois soma física do equipamento', () => {
    expect(
      resolveInterfaceCapacityEvidence({ name: 'Eth-Trunk1', speedBps: 300_000_000_000n }),
    ).toMatchObject({ kind: 'SPEED_BPS', capacityBps: 300_000_000_000n });

    expect(parentInterfaceName('Eth-Trunk3.3935')).toBe('Eth-Trunk3');
    expect(
      resolveInterfaceCapacityEvidence(
        { name: 'Eth-Trunk3.3935', speedBps: 0n },
        { interfaces: [{ name: 'Eth-Trunk3', speedBps: 160_000_000_000n }] },
      ),
    ).toMatchObject({ kind: 'PARENT_SPEED_BPS', capacityBps: 160_000_000_000n });

    expect(
      resolveInterfaceCapacityEvidence(
        { name: 'GigabitEthernet0/3/5.250', speedBps: 0n },
        { interfaces: [{ name: 'GigabitEthernet0/3/5', speedBps: 0n }] },
      ),
    ).toMatchObject({ kind: 'PARENT_NAME_TOKEN', capacityBps: 1_000_000_000n });

    // Agregado lógico sem speed nem pai: teto superior = soma das portas físicas.
    const sum = resolveInterfaceCapacityEvidence(
      { name: 'Eth-Trunk1', speedBps: 0n },
      {
        interfaces: [
          { name: 'Eth-Trunk1', speedBps: 0n },
          { name: '100GE1/0/1', speedBps: 100_000_000_000n },
          { name: '100GE1/0/2', speedBps: 100_000_000_000n },
          { name: 'Eth-Trunk2', speedBps: 100_000_000_000n }, // lógico não entra na soma
        ],
      },
    );
    expect(sum).toMatchObject({ kind: 'DEVICE_PHYSICAL_SUM', capacityBps: 200_000_000_000n });
    expect(sum.limitBps).toBe(200_000_000_000); // sem tolerância no teto derivado

    expect(resolveInterfaceCapacityEvidence({ name: 'Vlanif162', speedBps: 0n })).toMatchObject({
      kind: 'NONE',
      limitBps: null,
    });
  });
});

describe('evidência de capacidade em Vlanif/Vlan (speedBps nominal)', () => {
  const switchInterfaces = [
    { name: 'Vlanif3048', speedBps: 1_000_000_000n },
    { name: 'Vlanif4005', speedBps: 1_000_000_000n },
    { name: 'GigabitEthernet0/0/1', speedBps: 1_000_000_000n },
    { name: '10GE1/0/1', speedBps: 10_000_000_000n },
    { name: '10GE1/0/2', speedBps: 10_000_000_000n },
    { name: 'Eth-Trunk1', speedBps: 20_000_000_000n }, // lógico não entra na soma física
  ];

  it('reconhece nomes Vlanif/Vlan como VLAN lógica', () => {
    expect(isVlanLogicalName('Vlanif3048')).toBe(true);
    expect(isVlanLogicalName('Vlan4005')).toBe(true);
    expect(isVlanLogicalName('vlanif10')).toBe(true);
    expect(isVlanLogicalName('GigabitEthernet0/3/5')).toBe(false);
    expect(isVlanLogicalName('Eth-Trunk1')).toBe(false);
  });

  it('usa a soma física do equipamento como teto quando o speedBps nominal da Vlanif é menor', () => {
    const evidence = resolveInterfaceCapacityEvidence(
      { name: 'Vlanif3048', speedBps: 1_000_000_000n },
      { interfaces: switchInterfaces },
    );
    expect(evidence.kind).toBe('VLAN_DEVICE_PHYSICAL_SUM');
    expect(evidence.capacityBps).toBe(21_000_000_000n); // 1G + 10G + 10G (sem lógicos)
    expect(evidence.limitBps).toBe(21_000_000_000); // teto conservador, sem tolerância
    expect(evidence.toleranceRatio).toBe(0);
    // Tráfego real observado (~5 Gbps) passa a ser aceito.
    expect(evidence.limitBps!).toBeGreaterThan(5_000_000_000);
  });

  it('mantém a proteção: valor acima da capacidade física do equipamento continua rejeitado', () => {
    const evidence = resolveInterfaceCapacityEvidence(
      { name: 'Vlanif3048', speedBps: 1_000_000_000n },
      { interfaces: switchInterfaces },
    );
    expect(49_000_000_000_000).toBeGreaterThan(evidence.limitBps!); // 49 Tbps impossível
  });

  it('sem inventário físico (ou soma menor) mantém o speedBps explícito', () => {
    expect(resolveInterfaceCapacityEvidence({ name: 'Vlanif3048', speedBps: 1_000_000_000n })).toMatchObject({
      kind: 'SPEED_BPS',
      capacityBps: 1_000_000_000n,
    });
    expect(
      resolveInterfaceCapacityEvidence(
        { name: 'Vlanif3048', speedBps: 1_000_000_000n },
        { interfaces: [{ name: 'GigabitEthernet0/0/1', speedBps: 1_000_000_000n }] },
      ),
    ).toMatchObject({ kind: 'SPEED_BPS' });
    expect(
      resolveInterfaceCapacityEvidence(
        { name: 'Vlanif3048', speedBps: 40_000_000_000n },
        { interfaces: switchInterfaces },
      ),
    ).toMatchObject({ kind: 'SPEED_BPS', capacityBps: 40_000_000_000n }); // explícito maior que a soma
  });

  it('não relaxa interface física nem Eth-Trunk com speedBps explícito', () => {
    expect(
      resolveInterfaceCapacityEvidence(
        { name: '100GE1/0/1', speedBps: 100_000_000_000n },
        { interfaces: switchInterfaces },
      ),
    ).toMatchObject({ kind: 'SPEED_BPS', capacityBps: 100_000_000_000n });
    const trunk = resolveInterfaceCapacityEvidence(
      { name: 'Eth-Trunk23', speedBps: 200_000_000_000n },
      { interfaces: switchInterfaces },
    );
    expect(trunk).toMatchObject({ kind: 'SPEED_BPS', capacityBps: 200_000_000_000n });
    expect(trunk.limitBps).toBeCloseTo(220_000_000_000, -2); // tolerância de 10% preservada
  });

  it('soma apenas portas físicas com speedBps positivo', () => {
    expect(
      devicePhysicalCapacitySum([
        { name: '100GE1/0/1', speedBps: 100_000_000_000n },
        { name: '100GE1/0/2', speedBps: 0n },
        { name: 'Vlanif10', speedBps: 1_000_000_000n },
        { name: 'Eth-Trunk1', speedBps: 100_000_000_000n },
      ]),
    ).toBe(100_000_000_000n);
  });
});

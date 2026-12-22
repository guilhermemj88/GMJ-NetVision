import { describe, expect, it } from 'vitest';
import { buildIdentityProposal, resolveDeviceIdentity, type DeviceIdentityInput } from './device-identity-resolver';

const S6730_H24_V200R022 = `S6730-H24X6C
Huawei Versatile Routing Platform Software
 VRP (R) software,Version 5.170 (S6730 V200R022C00SPC500)
 Copyright (C) 2007 Huawei Technologies Co., Ltd.`;
const S6730_H48_V200R020 = `S6730-H48X6C
Huawei Versatile Routing Platform Software
 VRP (R) software,Version 5.170 (S6730 V200R020C10SPC500)
 Copyright (C) 2007 Huawei Technologies Co., Ltd.`;
const S6720_V200R019 = `S6720S-26Q-EI-24S-AC
Huawei Versatile Routing Platform Software
 VRP (R) software,Version 5.170 (S6720 V200R019C10SPC500)
 Copyright (C) 2007 Huawei Technologies Co., Ltd.`;
const S6750_YUNSHAN_V600 = `Huawei YunShan OS
Version 1.24.0.1 (S6700 V600R024C00SPC500)
Copyright (C) 2021-2024 Huawei Technologies Co., Ltd.
HUAWEI CloudEngine S6750-H`;
const NE8000_V800 = `Huawei Versatile Routing Platform Software
VRP (R) software, Version 8.220 (NetEngine 8000 V800R022C00SPC600)
Copyright (C) 2012-2022 Huawei Technologies Co., Ltd.
HUAWEI NetEngine 8000 F1A-8H20Q`;
const MA5800_OLT = 'Huawei Integrated Access Software';
const MX204_JUNOS = 'Juniper Networks, Inc. JNP204 [MX204] internet router, kernel JUNOS 23.4R2-S7.4, Build date: 2026-01-08 19:32:24 UTC Copyright (c) 1996-2026 Juniper Networks, Inc.';
const CCR1036_ROUTEROS = 'RouterOS CCR1036-8G-2S+';

function input(overrides: Partial<DeviceIdentityInput>): DeviceIdentityInput {
  return { deviceId: 'd1', hostname: 'host-1', vendor: null, model: null, deviceType: 'switch', ...overrides };
}

describe('resolveDeviceIdentity — evidencia SNMP real da IMPLANTAR (2026-12-21)', () => {
  it.each([
    ['S6730-H24X6C V200R022', S6730_H24_V200R022, '1.3.6.1.4.1.2011.2.23.667', 'S6730-H24X6C', 'S6730 V200', 'V200R022C00SPC500', 'HUAWEI_S_V200'],
    ['S6730-H48X6C V200R020', S6730_H48_V200R020, '1.3.6.1.4.1.2011.2.23.665', 'S6730-H48X6C', 'S6730 V200', 'V200R020C10SPC500', 'HUAWEI_S_V200'],
    ['S6720S V200R019', S6720_V200R019, '1.3.6.1.4.1.2011.2.23.354', 'S6720S-26Q-EI-24S-AC', 'S6720 V200', 'V200R019C10SPC500', 'HUAWEI_S_V200'],
    ['S6750-H YunShan V600', S6750_YUNSHAN_V600, '1.3.6.1.4.1.2011.2.23.1247', 'S6750-H', 'S6700 V600', 'V600R024C00SPC500', 'HUAWEI_S6750_V600'],
    ['NE8000 F1A V800', NE8000_V800, '1.3.6.1.4.1.2011.2.360.1.5', 'NE8000 F1A-8H20Q', 'NE8000 V800', 'V800R022C00SPC600', 'HUAWEI_NE8000_V800'],
  ])('%s', (_label, sysDescr, sysObjectId, model, family, firmware, platform) => {
    const resolved = resolveDeviceIdentity(input({ sysDescr, sysObjectId }));
    expect(resolved.vendor).toBe('Huawei');
    expect(resolved.vendorConfirmed).toBe(true);
    expect(resolved.model).toBe(model);
    expect(resolved.family).toBe(family);
    expect(resolved.firmware).toBe(firmware);
    expect(resolved.platform).toBe(platform);
    expect(resolved.source).toBe('SYS_OBJECT_ID');
    expect(resolved.ambiguous).toEqual([]);
  });

  it('Juniper MX204: modelo/firmware extraidos do sysDescr', () => {
    const resolved = resolveDeviceIdentity(input({ deviceType: 'router', sysDescr: MX204_JUNOS, sysObjectId: '1.3.6.1.4.1.2636.1.1.1.2.144' }));
    expect(resolved.vendor).toBe('Juniper');
    expect(resolved.model).toBe('MX204');
    expect(resolved.family).toBe('MX204 JUNOS');
    expect(resolved.firmware).toBe('23.4R2-S7.4');
    expect(resolved.platform).toBe('JUNIPER_MX_JUNOS');
    expect(resolved.profileId).toBe('juniper');
  });

  it('MikroTik CCR1036: modelo do sysDescr; versao RouterOS nao existe no sysDescr (nao inventa)', () => {
    const resolved = resolveDeviceIdentity(input({ deviceType: 'router', sysDescr: CCR1036_ROUTEROS, sysObjectId: '1.3.6.1.4.1.14988.1' }));
    expect(resolved.vendor).toBe('MikroTik');
    expect(resolved.model).toBe('CCR1036-8G-2S+');
    expect(resolved.family).toBe('RouterOS');
    expect(resolved.firmware).toBeNull();
    expect(resolved.platform).toBe('MIKROTIK_ROUTEROS');
    expect(resolved.profileId).toBe('mikrotik');
  });

  it('OLT MA5800 permanece sem plataforma SSH VRP (fail-closed)', () => {
    const resolved = resolveDeviceIdentity(input({ deviceType: 'olt', sysDescr: MA5800_OLT, sysObjectId: '1.3.6.1.4.1.2011.2.316', model: 'MA5800-X15' }));
    expect(resolved.vendor).toBe('Huawei');
    expect(resolved.model).toBe('MA5800-X15');
    expect(resolved.family).toBe('MA5800');
    expect(resolved.sshVendor).toBeNull();
    expect(resolved.platform).toBeNull();
  });

  it('sem sysDescr/sysObjectId: nao inventa fabricante nem modelo', () => {
    const resolved = resolveDeviceIdentity(input({ deviceType: 'switch' }));
    expect(resolved.vendor).toBeNull();
    expect(resolved.model).toBeNull();
    expect(resolved.vendorConfirmed).toBe(false);
    expect(resolved.source).toBe('NONE');
    expect(resolved.platform).toBeNull();
    expect(resolved.ambiguous.join(' ')).toMatch(/sem evidencia SNMP/);
  });

  it('conflito entre OID e sysDescr falha fechado', () => {
    const resolved = resolveDeviceIdentity(input({ sysDescr: MX204_JUNOS, sysObjectId: '1.3.6.1.4.1.2011.2.23.667' }));
    expect(resolved.vendor).toBeNull();
    expect(resolved.vendorConfirmed).toBe(false);
    expect(resolved.ambiguous.join(' ')).toMatch(/conflito fabricante/);
  });

  it('fabricante cadastrado divergente do SNMP vira ambiguidade (nao sobrescreve)', () => {
    const resolved = resolveDeviceIdentity(input({ vendor: 'Huawei', sysDescr: MX204_JUNOS, sysObjectId: '1.3.6.1.4.1.2636.1.1.1.2.144' }));
    expect(resolved.vendor).toBe('Juniper');
    expect(resolved.ambiguous.join(' ')).toMatch(/fabricante cadastrado \(Huawei\) difere/);
  });
});

describe('buildIdentityProposal — somente preenche campos vazios', () => {
  it('host sem vendor/model: propoe vendor e model do SNMP', () => {
    const resolved = resolveDeviceIdentity(input({ deviceId: 'h1', hostname: 'BHE-LIKEE-6730-MPLS-01', sysDescr: S6730_H24_V200R022, sysObjectId: '1.3.6.1.4.1.2011.2.23.667' }));
    const proposal = buildIdentityProposal({ deviceId: 'h1', hostname: 'BHE-LIKEE-6730-MPLS-01', vendor: null, model: null }, resolved);
    expect(proposal.action).toBe('UPDATE');
    expect(proposal.changes).toEqual([
      { field: 'vendor', from: null, to: 'Huawei' },
      { field: 'model', from: null, to: 'S6730-H24X6C' },
    ]);
    expect(proposal.informational).toEqual({ family: 'S6730 V200', firmware: 'V200R022C00SPC500' });
  });

  it('host sem evidencia SNMP: UNRESOLVED, sem alteracoes', () => {
    const resolved = resolveDeviceIdentity(input({ deviceId: 'h2', hostname: 'BHE-VTA-6730-MPLS-02' }));
    const proposal = buildIdentityProposal({ deviceId: 'h2', hostname: 'BHE-VTA-6730-MPLS-02', vendor: null, model: null }, resolved);
    expect(proposal.action).toBe('UNRESOLVED');
    expect(proposal.changes).toEqual([]);
  });

  it('host ja preenchido: NO_CHANGE (case-insensitive) e notas para divergencia', () => {
    const resolved = resolveDeviceIdentity(input({ deviceId: 'h3', hostname: 'CCR 1036 - SERVIDOR', deviceType: 'router', sysDescr: CCR1036_ROUTEROS, sysObjectId: '1.3.6.1.4.1.14988.1' }));
    const proposal = buildIdentityProposal({ deviceId: 'h3', hostname: 'CCR 1036 - SERVIDOR', vendor: 'Mikrotik', model: 'CCR 1036' }, resolved);
    expect(proposal.action).toBe('NO_CHANGE');
    expect(proposal.changes).toEqual([]);
    expect(proposal.notes.join(' ')).toMatch(/difere do SNMP/);
  });

  it('model atual e prefixo do modelo SNMP: nao altera e registra revisao opcional', () => {
    const resolved = resolveDeviceIdentity(input({ deviceId: 'h4', hostname: 'BHE-VTA-S6750-MPLS-01', sysDescr: S6750_YUNSHAN_V600, sysObjectId: '1.3.6.1.4.1.2011.2.23.1247' }));
    const proposal = buildIdentityProposal({ deviceId: 'h4', hostname: 'BHE-VTA-S6750-MPLS-01', vendor: 'Huawei', model: 'S6750' }, resolved);
    expect(proposal.action).toBe('NO_CHANGE');
    expect(proposal.notes.join(' ')).toMatch(/prefixo/);
    expect(resolved.platform).toBe('HUAWEI_S6750_V600');
  });
});

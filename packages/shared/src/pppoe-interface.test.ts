import { describe, expect, it } from 'vitest';
import { isDynamicPppoeSessionInterface } from './pppoe-interface';

describe('isDynamicPppoeSessionInterface', () => {
  it('reconhece sessões dinâmicas do RouterOS (<pppoe-login>)', () => {
    expect(isDynamicPppoeSessionInterface({ name: '<pppoe-luizalmeida>' })).toBe(true);
    expect(isDynamicPppoeSessionInterface({ name: '<PPPOE-User>' })).toBe(true);
    expect(isDynamicPppoeSessionInterface({ name: 'if12', description: '<pppoe-user>' })).toBe(true);
    expect(isDynamicPppoeSessionInterface({ name: ' <pppoe-user> ' })).toBe(true);
  });

  it('preserva transporte PPPoE e interfaces estáticas do RouterOS', () => {
    expect(isDynamicPppoeSessionInterface({ name: 'pppoe-out1' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'VLAN901-PPPoE-SERVIODOR-DE-TESTE-OUT' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'BRIDGE-VLAN901' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: '<pptp-josenoc>' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: '<l2tp-zippin>' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'sfp-sfpplus1' })).toBe(false);
  });

  it('preserva Huawei Virtual-Ethernet/Virtual-Template e subinterfaces de serviço', () => {
    expect(isDynamicPppoeSessionInterface({ name: 'Virtual-Ethernet0/2/100' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'Virtual-Ethernet0/2/100.100' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'Virtual-Template0' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'Eth-Trunk1.2193' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: '100GE0/3/0' })).toBe(false);
  });

  it('reconhece unidades de assinante Junos pp0.<unit> e preserva a base pp0', () => {
    expect(isDynamicPppoeSessionInterface({ name: 'pp0.12345' })).toBe(true);
    expect(isDynamicPppoeSessionInterface({ name: 'pp0' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'ge-0/0/0.100' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'ae0.0' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'pppd0.10' })).toBe(false);
  });

  it('não classifica vazio ou texto genérico', () => {
    expect(isDynamicPppoeSessionInterface({})).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: '' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: 'pp0.' })).toBe(false);
    expect(isDynamicPppoeSessionInterface({ name: '<pppoe->' })).toBe(false);
  });
});
